import { join } from "node:path";
import { createLogger } from "./core/logger.mjs";
import { compose } from "./core/pipeline.mjs";
import { PermissionResolver } from "./core/permission.mjs";
import { QueueLanes } from "./core/queue-lanes.mjs";
import { SessionManager } from "./core/session-manager.mjs";
import { PromptComposer } from "./context/prompt-composer.mjs";
import { resolveAdaptiveTurnMode } from "./context/effort-router.mjs";
import { createRunner } from "./engines/registry.mjs";
import { createCommandsMiddleware } from "./features/commands-plugin.mjs";
import { createGroupFloorMiddleware } from "./features/group-floor-plugin.mjs";
import { deliverModelReply, prepareIncomingTurnMedia } from "./features/media-delivery-plugin.mjs";
import { startProgressHeartbeat } from "./features/progress-and-council.mjs";
import { createSelfTestMiddleware } from "./features/selftest-plugin.mjs";
import { createShieldMiddleware } from "./features/shield-plugin.mjs";
import { createDigest } from "./shared/digest.mjs";
import { ExpressGate } from "./shared/expressive.mjs";
import { GroupFloor } from "./shared/group-floor.mjs";
import { ToolGrants } from "./shared/grants.mjs";
import { ImageCaptioner } from "./shared/image-caption.mjs";
import { openMemoryDb } from "./shared/memdb.mjs";
import { Mood } from "./shared/mood.mjs";
import { matchesIgnoreTrigger, parseMessage } from "./transport/message-parser.mjs";
import { MessageSender } from "./transport/message-sender.mjs";
import { OneBotHttp } from "./transport/onebot-http.mjs";
import { OneBotWs } from "./transport/onebot-ws.mjs";

/**
 * Single QQ bot instance managed inside the multi-bot Hub.
 * Wires transport -> pipeline (core + plugins) -> runner -> multimodal delivery.
 */
export class BotInstance {
  constructor({
    config,
    configFile = "",
    hub = null,
    hubBots = [],
    bus = null,
    pluginManager = null,
    familyMemory = null,
    groupHistory = null,
    groupDirector = null,
    groupControl = null,
    shield = null,
    visionInbox = null,
    log = null,
  } = {}) {
    this.config = config;
    this.configFile = configFile;
    this.id = String(config.botId || "bot1");
    this.displayName = String(config.displayName || this.id);
    this.selfId = String(config.policy?.selfId ?? "");
    this.hub = hub;
    this.hubBots = hubBots;
    this.bus = bus;
    this.pluginManager = pluginManager;
    this.familyMemory = familyMemory;
    this.groupHistory = groupHistory;
    this.groupDirector = groupDirector;
    this.groupControl = groupControl;
    this.shield = shield;
    this.visionInbox = visionInbox;
    this.log = log ?? createLogger(config.paths?.logDir, `${this.id}.log`, `[${this.id}]`);

    this.store = new SessionManager(config.paths.dataDir, this.log);
    this.lanes = new QueueLanes(this.log);
    this.perm = new PermissionResolver({ config, dataDir: config.paths.dataDir, botId: this.id, hub, log: this.log });
    this.grants = new ToolGrants({ cfg: config, dataDir: config.paths.dataDir, log: this.log });
    this.mood = new Mood({ dataDir: config.paths.dataDir, decayHours: config.behavior?.mood?.decayHours }, this.log);
    this.digest = createDigest({ dir: join(config.paths.dataDir, "digest"), log: this.log });
    this.memDb = openMemoryDb(join(config.paths.dataDir, "memory.db"));
    this.expressGate = new ExpressGate();
    this.floor = new GroupFloor({
      config,
      log: this.log,
      familyFile: config.paths.familyFile,
      dir: join(config.paths.hubDataDir || config.paths.dataDir, "floor"),
    });
    this.captioner = config.vision?.enabled ? new ImageCaptioner(config.vision, this.log) : null;

    const obCfg = config.onebot ?? {};
    this.transport = (obCfg.mode === "http" || obCfg.transport === "http")
      ? new OneBotHttp(obCfg, this.log)
      : new OneBotWs(obCfg, this.log);
    this.floor.transport = this.transport;

    this.sender = new MessageSender({
      config,
      transport: this.transport,
      store: this.store,
      shield: this.shield,
      floor: this.floor,
      bus: this.bus,
      groupHistory: this.groupHistory,
      log: this.log,
    });

    this.runner = createRunner(config, this.log, { pluginManager: this.pluginManager });
    this.composer = new PromptComposer({
      config,
      floor: this.floor,
      mood: this.mood,
      grants: this.grants,
      pluginManager: this.pluginManager,
      botId: this.id,
      botDisplayName: this.displayName,
      familyBots: hubBots,
      log: this.log,
    });

    this.pipeline = null;
    this._onEventBound = (evt) => this.#onEvent(evt);
    this._onReadyBound = (info) => {
      if (info?.user_id) {
        this.selfId = String(info.user_id);
        this.sender.selfId = this.selfId;
      }
      this.groupHistory?.warmUpForBot?.(this, parseMessage).catch(() => {});
    };
  }

  async initPlugins() {
    if (this.pluginManager) {
      await this.pluginManager.setupBot(this, {
        hub: this.hub,
        hubBots: this.hubBots,
        legacyPlugins: ["memory"],
      });
    }
    this.#rebuildPipeline();
  }

  #rebuildPipeline() {
    const coreMiddlewares = [
      createShieldMiddleware({ bot: this }),
      createSelfTestMiddleware({ bot: this }),
      createGroupFloorMiddleware({ bot: this }),
      createCommandsMiddleware({ bot: this }),
    ];
    const pluginMiddlewares = this.pluginManager?.getMiddlewares?.(this.id) ?? [];
    const all = [...coreMiddlewares, ...pluginMiddlewares].sort((a, b) => a.order - b.order);
    this.pipeline = compose([
      ...all.map((m) => m.fn),
      (ctx) => this.#runModelTurn(ctx),
    ]);
  }

  async start({ connect = true } = {}) {
    if (!this.pipeline) await this.initPlugins();
    await this.pluginManager?.startBot?.(this.id);
    this.transport.on("event", this._onEventBound);
    this.transport.on("ready", this._onReadyBound);
    if (connect) this.transport.connect?.();
  }

  async stop() {
    this.transport.off?.("event", this._onEventBound);
    this.transport.off?.("ready", this._onReadyBound);
    this.lanes.abortAll();
    await this.lanes.waitIdle(2_000);
    try { this.transport.close?.(); } catch {}
    try { await this.runner?.stop?.(); } catch {}
    try { this.memDb?.close?.(); } catch {}
    await this.pluginManager?.stopBot?.(this.id);
  }

  async handleEvent(evt) {
    return this.#onEvent(evt);
  }

  async #onEvent(evt) {
    if (!evt || typeof evt !== "object") return;
    if (evt.self_id && !this.selfId) {
      this.selfId = String(evt.self_id);
      this.sender.selfId = this.selfId;
    }

    if (evt.post_type === "request") {
      await this.pluginManager?.handleRequestEvent?.(this.id, evt);
      return;
    }

    if (evt.post_type !== "message") return;
    if (this.selfId && String(evt.user_id) === this.selfId) return;

    const kind = evt.message_type === "group" ? "group" : "private";
    const target = kind === "group" ? { group_id: evt.group_id } : { user_id: evt.user_id };
    const key = kind === "group" ? `g:${evt.group_id}` : `p:${evt.user_id}`;
    const parsed = parseMessage(evt, this.selfId);

    if (matchesIgnoreTrigger(evt, parsed, this.config.policy?.ignoreTriggers)) return;

    // Sibling bot private message (for cross-bot salon / friend-pairing handshake via OneBot)
    if (kind === "private") {
      const sibling = this.hubBots.find((b) => b.id !== this.id && b.selfId && String(b.selfId) === String(evt.user_id));
      if (sibling) {
        await this.pluginManager?.handlePrivateSiblingMessage?.(this.id, evt, parsed);
        return;
      }
    }

    if (kind === "group" && !this.perm.isGroupAllowed(evt)) return;
    if (kind === "private" && !this.perm.isUserAllowed(evt)) return;

    const perm = this.perm.resolve({
      evt,
      kind,
      target: kind === "group" ? evt.group_id : evt.user_id,
    });

    const ctx = {
      bot: this,
      evt,
      parsed,
      target,
      kind,
      key,
      perm,
      scope: perm.scope,
      receivedAt: Date.now(),
    };

    if (!this.pipeline) this.#rebuildPipeline();
    return this.lanes.enqueue(key, () => this.pipeline(ctx));
  }

  async #runModelTurn(ctx) {
    const { evt, parsed, target, kind, key, perm, scope } = ctx;
    const ctrl = new AbortController();
    const release = this.lanes.registerRun(key, ctrl);
    const stopProgress = startProgressHeartbeat({ bot: this, target, kind, delayMs: 0 });

    try {
      const grant = this.grants.resolve(scope);
      const media = await prepareIncomingTurnMedia({ bot: this, evt, parsed, perm });
      if (kind === "group" && evt.group_id && (media.voiceTranscripts.length || media.imageDescs.length)) {
        this.groupHistory?.enrichEvent?.(evt.group_id, evt.message_id, media.voiceTranscripts, media.imageDescs);
      }

      const muteInbox = kind === "group" ? this.store.snapshotMuteInbox(key) : null;
      const entry = this.store.syncModes(key);
      const existingSid = this.store.getEngineSessionId(key);
      const pluginTurnMode = this.pluginManager?.resolveTurnMode?.(this.id, ctx) ?? null;
      const turnMode = resolveAdaptiveTurnMode({
        text: parsed.text,
        hasImage: media.nativeImages.length > 0,
        pluginTurnMode,
        isGroup: kind === "group",
        mentioned: Boolean(ctx.mentionedMe || parsed.mentioned),
      });

      const familyMemoryText = this.familyMemory?.formatForPrompt?.({ scope, botId: this.id, limit: 8 }) || "";
      const composed = await this.composer.compose({
        evt,
        parsed,
        kind,
        key,
        perm,
        grant,
        groupHistory: this.groupHistory,
        digest: this.digest,
        muteInbox,
        familyMemoryText,
        directorNote: ctx.directorNote,
        bystanderNote: ctx.bystanderNote,
        voiceTranscripts: media.voiceTranscripts,
        imageDescs: media.imageDescs,
        hasEngineSession: Boolean(existingSid),
        turnMode: turnMode.mode,
      });

      const modelOverride = turnMode.modelOverride || this.store.currentOverride(key)?.model || undefined;
      const res = await this.runner.run({
        prompt: composed.prompt,
        sessionId: existingSid,
        scope,
        tier: perm.tier,
        grant,
        visionFiles: media.nativeImages,
        signal: ctrl.signal,
        modelOverride,
        effortOverride: turnMode.effort,
      });

      if (res?.sessionId) this.store.set(key, { sessionId: res.sessionId });
      if (modelOverride) this.store.consumeOverrideTurn(key);
      if (composed.historyLatestSeq > 0 && kind === "group") {
        this.groupHistory?.markCursor?.(this.id, evt.group_id, composed.historyLatestSeq);
      }

      await this.pluginManager?.notifyUserMessage?.(this.id, { key, text: composed.userText, evt, kind });
      if (kind === "group" && this.groupHistory?.enabled !== false && muteInbox?.consumeMeta) {
        this.store.consumeMuteInbox(key, muteInbox.consumeMeta);
      }

      if (res?.finalText) {
        await deliverModelReply({
          bot: this,
          ctx: { ...ctx, muteInbox },
          rawReply: res.finalText,
          turnMode: turnMode.mode,
          inActivity: composed.inActivity,
        });
      }
    } catch (err) {
      this.log?.warn?.("turn failed:", String(err?.message ?? err).slice(0, 180));
    } finally {
      stopProgress();
      release();
    }
  }

  async runDirectPrompt({ key, prompt, timeoutMs } = {}) {
    const scope = String(key || "direct").startsWith("g:")
      ? `group:${String(key).slice(2)}`
      : `private:${String(key).replace(/^p:/, "")}`;
    const res = await this.runner.run({
      prompt,
      scope,
      sessionId: this.store.getEngineSessionId(key),
      tier: "chat_only",
      timeoutMs,
    });
    if (res?.sessionId) this.store.set(key, { sessionId: res.sessionId });
    return res?.finalText || "";
  }

  async runProactive({ key, prompt } = {}) {
    if (!key || !prompt) return false;
    if (String(key).startsWith("p:") && this.hub?.privateControl?.isProactiveAllowed?.(this.id, String(key).slice(2)) === false) return false;
    if (this.store?.isMuted?.(key)) return false;
    if (this.pluginManager && !this.pluginManager.canProactiveSpeak(this.id, { key })) return false;
    const isGroup = key.startsWith("g:");
    const target = isGroup ? { group_id: key.slice(2) } : { user_id: key.slice(2) };
    const reply = await this.runDirectPrompt({ key, prompt });
    if (!reply || /^\s*\[PASS\]\s*$/i.test(reply)) return false;
    await this.sender.sendExpressive(target, isGroup ? "group" : "private", reply, {});
    return true;
  }
}
