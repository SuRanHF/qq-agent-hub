import { join } from "node:path";
import { GomokuController } from "./src/gomoku.mjs";
import {
  configureGomokuModelSpec,
  configureGomokuPersonaPools,
  formatActiveMatchPrompt,
  resolveMatchTurnSpec,
  thinkGomokuMove,
} from "./src/gomoku-ai.mjs";
import { GomokuStore } from "./src/gomoku-store.mjs";
import { GomokuWeb } from "./src/gomoku-web.mjs";
import { configureRapfiDir, shutdownRapfi } from "./src/rapfi-engine.mjs";

const STOP_DARK_TAG_RE = /\[(?:终止五子棋|停止五子棋|结束五子棋)\]/g;

/**
 * Optional Gomoku plugin for QQ Agent Hub.
 * Emits `gomoku:match_end` via the shared `EventBus` instead of coupling directly to any social plugin.
 */
export default {
  id: "gomoku",
  name: "Gomoku",
  version: "0.1.0",
  description: "15×15 五子棋对战（内置纯 JS 搜索引擎与 PNG 棋盘渲染，可选 Rapfi）",

  async setupHub({ hubDataDir, options = {} } = {}) {
    if (options.rapfiDir) configureRapfiDir(options.rapfiDir);
    if (options.modelSpec) configureGomokuModelSpec(options.modelSpec);
    if (options.personaPools) configureGomokuPersonaPools(options.personaPools);

    const store = new GomokuStore(hubDataDir ? join(hubDataDir, "gomoku.db") : ":memory:");
    return {
      store,
      async stop() {
        shutdownRapfi();
        try { store.close(); } catch {}
      },
    };
  },

  async setupBot({ bot, hubBots = [], hubPlugin = null, config = {}, log, options = {} } = {}) {
    const store = hubPlugin?.store ?? new GomokuStore(":memory:");
    const ownsStore = !hubPlugin?.store;
    const offlineWeb = {
      create: async () => { throw new Error("offline"); },
      join: async () => { throw new Error("offline"); },
      state: async () => { throw new Error("offline"); },
      mode: async () => ({}),
      signature: async () => ({}),
      move: async () => { throw new Error("offline"); },
      message: async () => ({}),
      invite: async () => ({}),
      invitation: async () => { throw new Error("offline"); },
      end: async () => ({}),
      events: async function* () {},
    };
    const web = options.offlineOnly ? offlineWeb : new GomokuWeb();

    const controller = new GomokuController({
      store,
      selfId: () => String(bot.selfId || config.policy?.selfId || ""),
      botMembers: () => hubBots
        .filter((b) => b.selfId || b.config?.policy?.selfId)
        .map((b) => ({
          id: b.id,
          uin: String(b.selfId || b.config?.policy?.selfId),
          name: b.displayName || b.id,
          aliases: Array.isArray(b.config?.persona?.aliases) ? b.config.persona.aliases : [],
        })),
      isLeader: () => (hubBots[0]?.id ?? bot.id) === bot.id,
      sendText: (gCtx, text, mentionUin) => {
        const prefix = mentionUin && gCtx.scope === "group" ? `@${mentionUin} ` : "";
        return bot.sender.sendText(gCtx.target, gCtx.kind, `${prefix}${text}`.trim(), { __ignoreShield: true });
      },
      sendBoardBuffer: (gCtx, pngBuf) => bot.sender.sendImageBuffer(gCtx.target, gCtx.kind, pngBuf, { silentError: true }),
      thinkMove: options.useModelThink === false
        ? null
        : (snap) => thinkGomokuMove({
            runner: bot.runner,
            engineKind: config.engine?.kind || config.dsh?.kind || "openai-api",
            botName: bot.displayName || bot.id,
            match: snap,
            board: snap.board,
            side: snap.turn,
            signal: snap.signal,
            timeoutMs: options.moveTimeoutMs,
          }),
      onMatchEnd: (info) => {
        bot.bus?.emit?.("gomoku:match_end", { ...info, botId: bot.id });
      },
      web,
      cadenceMs: options.cadenceMs ?? null,
    });

    const toGomokuCtx = (ctx) => ({
      scope: ctx.kind === "group" ? "group" : "private",
      gid: ctx.evt?.group_id ? String(ctx.evt.group_id) : "",
      kind: ctx.kind,
      target: ctx.target,
      evt: ctx.evt,
      text: ctx.parsed?.text ?? "",
      isOwner: Boolean(ctx.perm?.isOwner),
    });

    return {
      middlewareOrder: 20,
      controller,

      async onBotStart() {
        controller.start();
      },

      async onBotStop() {
        await controller.stop();
        if (ownsStore) {
          try { store.close(); } catch {}
        }
      },

      async onPreDispatch(ctx, next) {
        const gCtx = toGomokuCtx(ctx);
        if (controller.claims(gCtx)) {
          const handled = await controller.handle(gCtx);
          if (handled) return;
        }
        return next();
      },

      checkShieldBypass(ctx) {
        const gCtx = toGomokuCtx(ctx);
        if (ctx.kind !== "group") return null;
        const uin = String(ctx.evt?.user_id ?? "");
        const m = controller.matchByPlayer(gCtx.gid, uin);
        if (m || controller.isSeatedMove(gCtx)) {
          return { bypassSoftCool: true, bypassLoopBreaker: true };
        }
        return null;
      },

      checkGroupFloor(ctx) {
        if (ctx.kind !== "group") return null;
        const gid = String(ctx.evt?.group_id ?? "");
        const uin = String(ctx.evt?.user_id ?? "");
        const gCtx = toGomokuCtx(ctx);
        const oppBotUin = controller.seatedOpponentBot?.(gCtx);
        if (oppBotUin && String(oppBotUin) !== String(bot.selfId)) {
          return { hasOtherActiveActivity: true, assignedBotUin: oppBotUin };
        }
        const m = controller.matchByPlayer(gid, uin);
        if (m && String(m.referee) === String(bot.selfId)) {
          return { hasOtherActiveActivity: true, forceAllow: true, assignedBotUin: bot.selfId };
        }
        const matches = controller.matchesInGroup(gid);
        if (matches.length > 0) {
          return { hasOtherActiveActivity: true };
        }
        return null;
      },

      canProactiveSpeak({ key } = {}) {
        if (!String(key || "").startsWith("g:")) return true;
        return controller.matchesInGroup(key.slice(2)).length === 0;
      },

      resolveTurnMode(ctx) {
        if (ctx.kind !== "group") return null;
        const m = controller.matchByBot(String(ctx.evt?.group_id ?? ""), String(bot.selfId || ""));
        if (!m || m.ended) return null;
        return resolveMatchTurnSpec(config.engine?.kind || "openai-api", m);
      },

      async collectPromptContributions(composeCtx) {
        if (!composeCtx.isGroup) return null;
        const gid = String(composeCtx.groupId ?? "");
        const active = controller.matchByBot(gid, String(bot.selfId || ""));
        const others = controller.matchesInGroup(gid).filter((m) => active ? m.matchId !== active.matchId : true);
        if (!active && !others.length) return null;
        const sec = formatActiveMatchPrompt(active, {
          selfId: bot.selfId,
          botName: bot.displayName,
          speakerUin: composeCtx.evt?.user_id,
          speakerName: composeCtx.parsed?.senderName,
          otherMatches: others,
        });
        return {
          sections: sec ? [sec] : [],
          inActivity: Boolean(active),
        };
      },

      async afterReply({ reply, ctx }) {
        if (!STOP_DARK_TAG_RE.test(reply)) return reply;
        STOP_DARK_TAG_RE.lastIndex = 0;
        const gid = ctx?.evt?.group_id ? String(ctx.evt.group_id) : "";
        await controller.forceStopByBot(gid, bot.selfId, {
          byOwner: Boolean(ctx?.perm?.isOwner),
          requesterUin: String(ctx?.evt?.user_id ?? ""),
        }).catch((err) => log?.warn?.("gomoku dark-tag stop failed:", String(err?.message ?? err)));
        return reply.replace(STOP_DARK_TAG_RE, "").trim();
      },

      commands: (() => {
        const runGomokuCmd = (arg, cmdCtx) => controller.handle({
          scope: cmdCtx.kind === "group" ? "group" : "private",
          gid: cmdCtx.evt?.group_id ? String(cmdCtx.evt.group_id) : "",
          kind: cmdCtx.kind,
          target: cmdCtx.target,
          evt: cmdCtx.evt,
          text: `/gomoku ${arg}`.trim(),
          isOwner: Boolean(cmdCtx.isOwner),
        });
        return {
          gomoku: runGomokuCmd,
          五子棋: runGomokuCmd,
        };
      })(),

      helpLines() {
        const p = config.policy?.commandPrefix || "/";
        return [`${p}gomoku <开局|落子|棋盘|难度|认输|终止> — 15×15 五子棋对战`];
      },

      shortcutLines() {
        return ["五子棋：开一局五子棋 / 陪我下五子棋 / H8 / 终止五子棋"];
      },
    };
  },
};
