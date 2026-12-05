import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { listRecentStickers, normalizeTag, StickerLibrary } from "./src/sticker-library.mjs";
import { HubStickerStealer } from "./src/sticker-stealer.mjs";

const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/**
 * Optional Stickers Library & Smart Stealer plugin for QQ Agent Hub.
 */
export default {
  id: "stickers",
  name: "Stickers & Stealer",
  version: "0.1.0",
  description: "14 类情绪表情包本地图库与基于视觉模型的群聊自动偷图入库",

  async setupHub({ hubBots = [], hubDataDir, hubConfig, options = {}, log } = {}) {
    const firstBotCfg = hubBots[0]?.config ?? {};
    const stickersRoot = resolve(options.root || firstBotCfg.behavior?.stickers?.root || join(hubDataDir, "stickers"));
    mkdirSync(stickersRoot, { recursive: true });
    const libraries = new Map();

    const getLibrary = (bot) => {
      const id = String(bot?.id || "default");
      if (!libraries.has(id)) {
        const dir = resolve(bot?.config?.behavior?.stickers?.root || stickersRoot, id);
        mkdirSync(dir, { recursive: true });
        libraries.set(id, new StickerLibrary({ dir, log }));
      }
      return libraries.get(id);
    };

    const stealer = new HubStickerStealer({
      vision: options.vision ?? hubConfig?.vision ?? {},
      bots: hubBots,
      getLibrary,
      log,
    });

    return {
      stealer,
      libraries,
      getLibrary,
      stickersRoot,
      dashboardNavs: [
        { id: "wiki", icon: "📖", label: "梗百科与图库", title: "梗百科与表情包图库", subtitle: "查看图库近期偷图与本地库存" },
      ],
      async handleDashboardRoute(req, res, url, { json }) {
        if (req.method === "GET" && url.pathname === "/api/stickers") {
          return json(200, { items: listRecentStickers(stickersRoot, 24) }), true;
        }
        if (req.method === "GET" && url.pathname === "/api/stickers/file") {
          const target = resolve(url.searchParams.get("path") || "");
          if (!target.startsWith(stickersRoot) || !existsSync(target)) {
            res.writeHead(404);
            res.end();
            return true;
          }
          res.writeHead(200, { "content-type": MIME[extname(target).toLowerCase()] || "application/octet-stream" });
          res.end(readFileSync(target));
          return true;
        }
        return false;
      },
    };
  },

  async setupBot({ bot, hubPlugin = null, config = {}, log } = {}) {
    const root = resolve(config.behavior?.stickers?.root || hubPlugin?.stickersRoot || join(config.paths?.hubDataDir || config.paths?.dataDir || ".", "stickers"));
    const lib = hubPlugin?.getLibrary?.(bot) ?? new StickerLibrary({ dir: join(root, bot.id), log });
    bot.stickerLibrary = lib;
    const stealer = hubPlugin?.stealer ?? new HubStickerStealer({
      vision: config.vision ?? {},
      bots: [bot],
      getLibrary: () => lib,
      log,
    });

    const handleStickerCmd = async (arg, { target, kind, reply }) => {
      const a = String(arg ?? "").trim();
      if (!a || a === "stats") {
        const items = listRecentStickers(root, 100);
        return reply(`当前表情包图库共 ${items.length} 张可用图片；用法：/sticker <情绪词>`);
      }
      const picked = lib.pick({ tag: normalizeTag(a) || a, q: a });
      if (!picked?.file) return reply(`图库里暂时没有匹配「${a}」的表情包。`);
      await bot.sender.sendImage(target, kind, picked.file, {});
      return true;
    };

    return {
      provideStickerPicker() {
        return {
          pick: ({ tag, mood, q } = {}) => lib.pick({ tag, mood, q }),
          listRecent: (limit = 24) => listRecentStickers(lib.dir, limit),
          ban: (hash) => lib.ban(hash),
        };
      },

      async onIncomingMessage(ctx) {
        if (!ctx?.parsed?.images?.length) return;
        stealer.observeIncoming({ bot, evt: ctx.evt, parsed: ctx.parsed, kind: ctx.kind, target: ctx.target }).catch(() => {});
      },

      async onStealSticker(buf, meta = {}) {
        return stealer.stealForBot(bot, buf, meta);
      },

      commands: {
        sticker: handleStickerCmd,
        表情: handleStickerCmd,
        收藏: handleStickerCmd,
      },

      helpLines() {
        const p = config.policy?.commandPrefix || "/";
        return [`${p}sticker <情绪词> — 从本地表情包库发一张图`];
      },
    };
  },
};
