import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKSPACE_ROOT } from "./config.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export const OFFICIAL_PLUGIN_PACKAGES = {
  gomoku: "@qq-agent-hub/plugin-gomoku",
  sing: "@qq-agent-hub/plugin-sing",
  voice: "@qq-agent-hub/plugin-voice",
  memewiki: "@qq-agent-hub/plugin-memewiki",
  stickers: "@qq-agent-hub/plugin-stickers",
  social: "@qq-agent-hub/plugin-social",
};

/** Resolve a plugin entry (short id, npm package name, or file path) to an importable file URL or specifier. */
export function resolvePluginModule(entry, { baseDir = WORKSPACE_ROOT } = {}) {
  const spec = typeof entry === "string" ? entry : (entry?.package || entry?.path || entry?.id || entry?.name || "");
  const id = typeof entry === "string" ? entry : (entry?.id || entry?.name || spec);
  if (!spec) return { id, error: "empty plugin entry" };

  // 1. Direct file path (absolute or relative to baseDir / legacy plugins dir)
  const pathCandidates = [
    isAbsolute(spec) ? spec : resolve(baseDir, spec),
    resolve(WORKSPACE_ROOT, spec),
    resolve(HERE, "..", "shared", "plugins", `${spec}.mjs`),
  ];
  for (const p of pathCandidates) {
    if (existsSync(p)) return { id, url: pathToFileURL(p).href, source: p };
  }

  // 2. Workspace package directory (packages/plugin-<shortId>/index.mjs)
  const shortId = spec.replace(/^@qq-agent-hub\/plugin-/, "");
  const wsEntry = join(WORKSPACE_ROOT, "packages", `plugin-${shortId}`, "index.mjs");
  if (existsSync(wsEntry)) {
    return { id: shortId, url: pathToFileURL(wsEntry).href, source: wsEntry };
  }

  // 3. Installed npm package name (official or third-party)
  const pkgName = OFFICIAL_PLUGIN_PACKAGES[shortId] ?? spec;
  try {
    const resolved = require.resolve(pkgName, { paths: [baseDir, WORKSPACE_ROOT, process.cwd()] });
    return { id: shortId, url: pathToFileURL(resolved).href, source: pkgName };
  } catch {}

  return { id: shortId, error: `plugin "${spec}" is not installed` };
}

/**
 * Unified Plugin Host & SDK Manager.
 * Loads optional plugin packages dynamically with zero static dependencies inside core.
 */
export class PluginManager {
  constructor({ pluginSpecs = [], baseDir = WORKSPACE_ROOT, log } = {}) {
    this.pluginSpecs = Array.isArray(pluginSpecs) ? pluginSpecs : [];
    this.baseDir = baseDir;
    this.log = log ?? { info() {}, warn() {}, error() {} };
    this.hubPlugins = [];
    this.botPlugins = new Map(); // botId -> Array<{ id, meta, hooks }>
    this.failed = [];
  }

  async loadAllHub({ hub, hubBots, hubConfig, hubDataDir, bus, checkOnly = false } = {}) {
    this.hubPlugins = [];
    this.failed = [];
    for (const rawEntry of this.pluginSpecs) {
      if (typeof rawEntry === "object" && rawEntry?.enabled === false) continue;
      const options = typeof rawEntry === "object" ? (rawEntry.options ?? {}) : {};
      const resolved = resolvePluginModule(rawEntry, { baseDir: this.baseDir });
      if (resolved.error) {
        this.failed.push({ id: resolved.id, error: resolved.error });
        this.log.warn(`optional plugin skipped (${resolved.id}): ${resolved.error}`);
        continue;
      }
      try {
        const mod = await import(resolved.url);
        const def = mod.default ?? mod;
        const id = def.id ?? def.name ?? resolved.id;
        let hubHooks = {};
        if (!checkOnly && typeof def.setupHub === "function") {
          hubHooks = (await def.setupHub({
            hub, hubBots, hubConfig, hubDataDir, bus, eventBus: bus,
            logger: this.log, log: this.log, options,
          })) ?? {};
        }
        this.hubPlugins.push({
          id,
          name: def.name ?? id,
          version: def.version ?? "0.1.0",
          description: def.description ?? "",
          def,
          options,
          hubHooks,
        });
        this.log.info(`plugin ready: ${id} (${def.version ?? "0.1.0"})`);
      } catch (err) {
        const msg = String(err?.message ?? err);
        this.failed.push({ id: resolved.id, error: msg });
        this.log.error(`plugin "${resolved.id}" failed to initialize:`, msg);
      }
    }
    return this.hubPlugins;
  }

  async startHub() {
    for (const p of this.hubPlugins) {
      if (typeof p.hubHooks?.start === "function") {
        await p.hubHooks.start().catch((e) => this.log.warn(`plugin ${p.id} hub start failed:`, String(e?.message ?? e)));
      }
    }
  }

  async stopHub() {
    for (const p of [...this.hubPlugins].reverse()) {
      if (typeof p.hubHooks?.stop === "function") {
        await p.hubHooks.stop().catch(() => {});
      }
    }
  }

  async tickAll({ now = Date.now() } = {}) {
    for (const p of this.hubPlugins) {
      if (typeof p.hubHooks?.tick === "function") {
        await p.hubHooks.tick({ now }).catch(() => {});
      }
    }
    for (const list of this.botPlugins.values()) {
      for (const bp of list) {
        const fn = bp.hooks?.onTick ?? bp.hooks?.tick;
        if (typeof fn === "function") await fn({ now }).catch(() => {});
      }
    }
  }

  async setupBot(bot, { hub, hubBots, legacyPlugins = [] } = {}) {
    const list = [];
    const perBotRaw = Array.isArray(bot.config?.plugins) ? bot.config.plugins : [];

    for (const hp of this.hubPlugins) {
      let hooks = {};
      if (typeof hp.def.setupBot === "function") {
        hooks = (await hp.def.setupBot({
          bot, hub, hubBots, hubPlugin: hp.hubHooks, config: bot.config,
          logger: bot.log ?? this.log, log: bot.log ?? this.log, options: hp.options,
        })) ?? {};
      } else if (typeof hp.def.setup === "function") {
        hooks = (await hp.def.setup({
          config: bot.config, log: bot.log ?? this.log, options: hp.options, store: bot.store,
          paceOf: (k) => bot.store.talkPace(k),
          run: (opts) => (opts?.proactive ? bot.runProactive(opts) : bot.runDirectPrompt(opts)),
          deliver: (key, text) => bot.sender.sendText(key.startsWith("g:") ? { group_id: Number(key.slice(2)) } : { user_id: Number(key.slice(2)) }, key.startsWith("g:") ? "group" : "private", text),
        })) ?? {};
      }
      list.push({ id: hp.id, name: hp.name, def: hp.def, options: hp.options, hubHooks: hp.hubHooks, hooks });
    }

    // Also load any per-bot custom plugin specs not already loaded from hub
    for (const entry of [...perBotRaw, ...legacyPlugins]) {
      if (typeof entry === "object" && entry?.enabled === false) continue;
      const resolved = resolvePluginModule(entry, { baseDir: bot.config?.paths?.homeDir || this.baseDir });
      if (resolved.error) continue;
      if (list.some((x) => x.id === resolved.id)) continue;
      try {
        const mod = await import(resolved.url);
        const def = mod.default ?? mod;
        const id = def.id ?? def.name ?? resolved.id;
        const options = typeof entry === "object" ? (entry.options ?? {}) : {};
        const hooks = typeof def.setupBot === "function"
          ? await def.setupBot({ bot, hub, hubBots, hubPlugin: null, config: bot.config, logger: bot.log, log: bot.log, options })
          : typeof def.setup === "function"
            ? await def.setup({
                config: bot.config, log: bot.log, options, store: bot.store,
                paceOf: (k) => bot.store.talkPace(k),
                run: (opts) => (opts?.proactive ? bot.runProactive(opts) : bot.runDirectPrompt(opts)),
                deliver: (key, text) => bot.sender.sendText(key.startsWith("g:") ? { group_id: Number(key.slice(2)) } : { user_id: Number(key.slice(2)) }, key.startsWith("g:") ? "group" : "private", text),
              })
            : {};
        list.push({ id, name: def.name ?? id, def, options, hubHooks: null, hooks: hooks ?? {} });
      } catch (err) {
        bot.log?.warn?.(`bot plugin "${resolved.id}" failed:`, String(err?.message ?? err));
      }
    }

    this.botPlugins.set(bot.id, list);
    return list;
  }

  forBot(botId) {
    return this.botPlugins.get(botId) ?? [];
  }

  async startBot(botId) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onBotStart === "function") await p.hooks.onBotStart().catch(() => {});
      else if (typeof p.hooks?.start === "function") await p.hooks.start().catch(() => {});
    }
  }

  async stopBot(botId) {
    for (const p of [...this.forBot(botId)].reverse()) {
      if (typeof p.hooks?.onBotStop === "function") await p.hooks.onBotStop().catch(() => {});
      else if (typeof p.hooks?.stop === "function") await p.hooks.stop().catch(() => {});
    }
  }

  getMiddlewares(botId) {
    return this.forBot(botId)
      .filter((p) => typeof p.hooks?.onPreDispatch === "function")
      .map((p) => ({
        id: p.id,
        order: Number.isFinite(Number(p.hooks.middlewareOrder)) ? Number(p.hooks.middlewareOrder) : 25,
        fn: (ctx, next) => p.hooks.onPreDispatch(ctx, next),
      }));
  }

  async handleRequestEvent(botId, evt) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onRequestEvent === "function") {
        if (await p.hooks.onRequestEvent(evt)) return true;
      }
    }
    return false;
  }

  async handlePrivateSiblingMessage(botId, evt, parsed) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onPrivateSiblingMessage === "function") {
        if (await p.hooks.onPrivateSiblingMessage(evt, parsed)) return true;
      }
    }
    return false;
  }

  async notifyIncoming(botId, ctx) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onIncomingMessage === "function") {
        try { await p.hooks.onIncomingMessage(ctx); } catch {}
      }
    }
  }

  async notifyGroupMessage(botId, payload) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onGroupMessage === "function") {
        try { await p.hooks.onGroupMessage(payload); } catch {}
      }
    }
  }

  async notifyUserMessage(botId, payload) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onUserMessage === "function") {
        try { await p.hooks.onUserMessage(payload); } catch {}
      }
    }
  }

  collectShieldChecks(botId, ctx) {
    const agg = { bypassSoftCool: false, bypassLoopBreaker: false, aiProfile: null };
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.checkShieldBypass === "function") {
        try {
          const res = p.hooks.checkShieldBypass(ctx);
          if (res?.bypassSoftCool) agg.bypassSoftCool = true;
          if (res?.bypassLoopBreaker) agg.bypassLoopBreaker = true;
          if (res?.aiProfile) agg.aiProfile = res.aiProfile;
        } catch {}
      }
    }
    return agg;
  }

  collectGroupFloorHints(botId, ctx) {
    const agg = {
      handled: false,
      hasOtherActiveActivity: false,
      assignedBotUin: "",
      directorNotes: [],
      bystanderNotes: [],
      askingOwner: false,
      canCoverOwner: false,
      forceAllow: false,
    };
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.checkGroupFloor === "function") {
        try {
          const res = p.hooks.checkGroupFloor(ctx);
          if (!res) continue;
          if (res.handled) agg.handled = true;
          if (res.hasOtherActiveActivity) agg.hasOtherActiveActivity = true;
          if (res.assignedBotUin && !agg.assignedBotUin) agg.assignedBotUin = String(res.assignedBotUin);
          if (res.directorNote) agg.directorNotes.push(res.directorNote);
          if (res.bystanderNote) agg.bystanderNotes.push(res.bystanderNote);
          if (res.askingOwner) agg.askingOwner = true;
          if (res.canCoverOwner) agg.canCoverOwner = true;
          if (res.forceAllow) agg.forceAllow = true;
        } catch {}
      }
    }
    return agg;
  }

  canProactiveSpeak(botId, info) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.canProactiveSpeak === "function") {
        try { if (p.hooks.canProactiveSpeak(info) === false) return false; } catch {}
      }
    }
    return true;
  }

  resolveTurnMode(botId, ctx) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.resolveTurnMode === "function") {
        try {
          const res = p.hooks.resolveTurnMode(ctx);
          if (res) return res;
        } catch {}
      }
    }
    return null;
  }

  async collectPromptContributions(botId, composeCtx) {
    const sections = [];
    const hints = [];
    let disableSingHint = false;
    let inActivity = false;
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.collectPromptContributions === "function") {
        try {
          const res = await p.hooks.collectPromptContributions(composeCtx);
          if (!res) continue;
          if (Array.isArray(res.sections)) sections.push(...res.sections.filter(Boolean));
          if (Array.isArray(res.hints)) hints.push(...res.hints.filter(Boolean));
          if (res.disableSingHint) disableSingHint = true;
          if (res.inActivity) inActivity = true;
        } catch {}
      }
    }
    return { sections, hints, disableSingHint, inActivity };
  }

  async runBeforePrompt(botId, { key, scene, text, prompt }) {
    let cur = prompt;
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.beforePrompt === "function") {
        try {
          const updated = await p.hooks.beforePrompt({ key, scene, text, prompt: cur });
          if (typeof updated === "string" && updated.trim()) cur = updated;
        } catch {}
      }
    }
    return cur;
  }

  async runAfterReply(botId, ctx, rawReply) {
    let reply = rawReply;
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.afterReply === "function") {
        try {
          const upd = await p.hooks.afterReply({ key: ctx.key, text: ctx.parsed?.text ?? "", reply, ctx });
          if (typeof upd === "string") reply = upd;
        } catch {}
      }
    }
    return reply;
  }

  async notifyReplyDelivered(botId, ctx, reply) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.onBotReplyDelivered === "function") {
        try { await p.hooks.onBotReplyDelivered(ctx, reply); } catch {}
      }
    }
  }

  async resolveCommand(botId, cmd, arg, cmdCtx) {
    const low = String(cmd ?? "").toLowerCase();
    for (const p of this.forBot(botId)) {
      const cmds = p.hooks?.commands;
      if (!cmds || typeof cmds !== "object") continue;
      const handler = cmds[cmd] ?? cmds[low];
      if (typeof handler === "function") {
        const res = await handler(arg, cmdCtx);
        if (res !== false) return true;
      }
    }
    return false;
  }

  async handleNaturalCommand(botId, raw, ctx) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.handleNaturalCommand === "function") {
        if (await p.hooks.handleNaturalCommand(raw, ctx)) return true;
      }
    }
    return false;
  }

  isKnownNonOwnerCommand(botId, raw, prefix) {
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.isKnownNonOwnerCommand === "function") {
        try { if (p.hooks.isKnownNonOwnerCommand(raw, prefix)) return true; } catch {}
      }
    }
    return false;
  }

  collectHelpLines(botId, isOwner) {
    const out = [];
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.helpLines === "function") {
        try { out.push(...(p.hooks.helpLines(isOwner) ?? [])); } catch {}
      }
    }
    return out;
  }

  collectShortcutLines(botId, opts) {
    const out = [];
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.shortcutLines === "function") {
        try { out.push(...(p.hooks.shortcutLines(opts) ?? [])); } catch {}
      }
    }
    return out;
  }

  getServiceProvider(botId, kind) {
    const fnName = kind === "tts" ? "provideTts" : kind === "asr" ? "provideAsr" : kind === "stickerPicker" ? "provideStickerPicker" : "";
    if (!fnName) return null;
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.[fnName] === "function") {
        try {
          const svc = p.hooks[fnName]();
          if (svc) return svc;
        } catch {}
      }
    }
    return null;
  }

  async stealSticker(bot, buf, meta = {}) {
    for (const p of this.forBot(bot.id)) {
      if (typeof p.hooks?.onStealSticker === "function") {
        try { if (await p.hooks.onStealSticker(buf, meta)) return true; } catch {}
      }
    }
    return false;
  }

  collectMcpServers(botId, opts) {
    const merged = {};
    for (const p of this.forBot(botId)) {
      if (typeof p.hooks?.getMcpServers === "function") {
        try {
          const map = p.hooks.getMcpServers(opts);
          if (map && typeof map === "object") Object.assign(merged, map);
        } catch {}
      }
    }
    return merged;
  }

  getDashboardNavs() {
    const navs = [];
    for (const p of this.hubPlugins) {
      if (Array.isArray(p.hubHooks?.dashboardNavs)) {
        for (const nav of p.hubHooks.dashboardNavs) navs.push({ pluginId: p.id, ...nav });
      }
    }
    return navs;
  }

  async handleDashboardRoute(req, res, url, helpers) {
    for (const p of this.hubPlugins) {
      if (typeof p.hubHooks?.handleDashboardRoute === "function") {
        const handled = await p.hubHooks.handleDashboardRoute(req, res, url, helpers);
        if (handled) return true;
      }
    }
    return false;
  }

  listLoaded() {
    return this.hubPlugins.map((p) => ({ id: p.id, name: p.name, version: p.version, description: p.description, enabled: true }));
  }

  /** Inspect all workspace/official plugins for CLI `plugin list`. */
  static catalog(hubConfigPath) {
    let rawCfg = { plugins: [] };
    try { rawCfg = JSON.parse(readFileSync(hubConfigPath, "utf8")); } catch {}
    const entries = Array.isArray(rawCfg.plugins) ? rawCfg.plugins : [];
    const ids = new Set([...Object.keys(OFFICIAL_PLUGIN_PACKAGES), ...entries.map((e) => (typeof e === "string" ? e : e.id || e.name)).filter(Boolean)]);
    const out = [];
    for (const id of ids) {
      const cfgEntry = entries.find((e) => (typeof e === "string" ? e === id : (e.id || e.name) === id));
      const enabled = cfgEntry ? (typeof cfgEntry === "string" ? true : cfgEntry.enabled !== false) : false;
      const resolved = resolvePluginModule(cfgEntry || id);
      out.push({ id, package: OFFICIAL_PLUGIN_PACKAGES[id] || id, installed: !resolved.error, enabled, source: resolved.source || null });
    }
    return out;
  }
}
