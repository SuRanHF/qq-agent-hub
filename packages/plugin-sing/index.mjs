import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SingQueue } from "./src/sing-queue.mjs";
import {
  buildSingPromptBlock,
  deliverSingCover,
  isSingAsk,
  takeSingCoverMark,
} from "./src/sing-social.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Resolve cross-platform venv Python path inside a sing directory.
 */
export function resolveSingVenvPython(singDir, platform = process.platform) {
  return platform === "win32"
    ? join(resolve(singDir), "venv", "Scripts", "python.exe")
    : join(resolve(singDir), "venv", "bin", "python");
}

/**
 * Optional AI Singing & Cover plugin for QQ Agent Hub.
 */
export default {
  id: "sing",
  name: "AI Singing",
  version: "0.1.0",
  description: "点歌、原唱剪辑与可选本地 RVC AI 翻唱排队调度",

  async setupHub({ hubBots = [], hubDataDir, bus, options = {}, log } = {}) {
    const pluginSingDir = join(HERE, "python");
    const customSingDir = options.singDir ? resolve(String(options.singDir)) : "";
    const singDir = customSingDir && existsSync(customSingDir) ? customSingDir : pluginSingDir;
    const cacheDir = options.cacheDir ? resolve(String(options.cacheDir)) : join(hubDataDir, "sing-cache");

    const singQueue = new SingQueue({
      bots: hubBots,
      singDir,
      cacheDir,
      groupCooldownMs: options.groupCooldownMs ?? 5 * 60_000,
      dedupeMs: options.dedupeMs ?? 90_000,
      bus,
      log,
    });

    return {
      singQueue,
      singDir,
      cacheDir,
      dashboardNavs: [
        { id: "sing", icon: "🎤", label: "AI 翻唱", title: "AI 翻唱队列与环境", subtitle: "查看点歌排队、缓存目录与本地 RVC 环境路径" },
      ],
      async handleDashboardRoute(req, res, url, { json }) {
        if (req.method === "GET" && url.pathname === "/api/sing") {
          return json(200, {
            singDir,
            cacheDir,
            venvPython: resolveSingVenvPython(singDir),
            venvExists: existsSync(resolveSingVenvPython(singDir)),
            queue: singQueue.status(),
          }), true;
        }
        return false;
      },
      async stop() {
        await singQueue.idle().catch(() => {});
      },
    };
  },

  async setupBot({ bot, hubPlugin = null, config = {}, options = {} } = {}) {
    const singDir = hubPlugin?.singDir ?? join(HERE, "python");
    const cacheDir = hubPlugin?.cacheDir ?? join(config.paths?.hubDataDir || config.paths?.dataDir || ".", "sing-cache");
    const singQueue = hubPlugin?.singQueue ?? null;
    const mcpScript = join(HERE, "src", "mcp-sing.js");

    const handleSingCmd = async (arg, { key, target, kind, reply }) => {
      const song = String(arg ?? "").trim();
      if (!song) {
        return reply("用法：/sing <歌名>（也可附加 -original 只发原唱片段）");
      }
      const original = /\s+(?:-o|--original|原唱)$/i.test(song);
      const cleanSong = song.replace(/\s+(?:-o|--original|原唱)$/i, "").trim();
      if (!singQueue) {
        const res = await deliverSingCover({ bot, target, kind, song: cleanSong, userText: cleanSong, singDir, cacheDir });
        if (!res.ok) return reply(`《${cleanSong}》点歌失败：${res.reason || "未知原因"}`);
        return true;
      }
      const res = await singQueue.enqueue({
        botId: bot.id,
        scope: key,
        song: cleanSong,
        mode: original ? "original" : (options.mode ?? config.voice?.sing?.mode ?? "ai"),
        ownerly: true,
        source: "command",
      });
      return reply(res.message || "已加入点歌队列。");
    };

    return {
      getMcpServers() {
        return {
          sing: {
            command: process.execPath,
            args: [mcpScript],
            env: {
              SING_DIR: singDir,
              SING_CACHE_DIR: cacheDir,
              ...(options.voiceModel ? { SING_VOICE_MODEL: String(options.voiceModel) } : {}),
            },
            safeInRestricted: false,
          },
        };
      },

      async collectPromptContributions(composeCtx) {
        if (composeCtx.disableSingHint) return null;
        if (!isSingAsk(composeCtx.userText)) return null;
        return {
          sections: [buildSingPromptBlock({ botName: bot.displayName, text: composeCtx.userText })],
        };
      },

      async afterReply({ reply, text, ctx }) {
        const { text: stripped, song } = takeSingCoverMark(reply);
        if (song && ctx?.target && ctx?.kind) {
          deliverSingCover({
            bot,
            target: ctx.target,
            kind: ctx.kind,
            song,
            userText: text,
            singQueue,
            singDir,
            cacheDir,
            sendOpts: ctx.replyToId != null ? { replyToId: ctx.replyToId } : {},
          }).catch(() => {});
        }
        return stripped;
      },

      commands: {
        sing: handleSingCmd,
        唱歌: handleSingCmd,
        点歌: handleSingCmd,
      },

      helpLines() {
        const p = config.policy?.commandPrefix || "/";
        return [`${p}sing <歌名> — 点歌（原唱剪辑 / 本地 RVC 翻唱）`];
      },

      shortcutLines() {
        return ["点歌：给我唱一首《晴天》"];
      },
    };
  },
};
