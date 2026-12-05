import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MemeWikiHub } from "./src/memewiki-hub.mjs";
import { createSlangCrawler } from "./src/slang-crawler.mjs";
import { SlangDb, slangDbPath } from "./src/slang-db.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Optional MemeWiki & Slang Tracker plugin for QQ Agent Hub.
 */
export default {
  id: "memewiki",
  name: "MemeWiki & Slang",
  version: "0.1.0",
  description: "离线梗百科检索、网络热梗词库管理与 MCP 查询工具",

  async setupHub({ hubDataDir, options = {}, log } = {}) {
    const slangDb = new SlangDb({
      file: slangDbPath(hubDataDir, options.slangDbFile),
      log,
    });
    const memeWiki = new MemeWikiHub({
      hubDataDir,
      slangDb,
      dbFile: options.memeDbFile,
      log,
    });

    return {
      slangDb,
      memeWiki,
      dashboardNavs: [
        { id: "wiki", icon: "📖", label: "梗百科与图库", title: "离线梗百科与图库", subtitle: "离线查询网络梗词条与增量同步" },
      ],
      async handleDashboardRoute(req, res, url, { json }) {
        if (req.method === "GET" && url.pathname === "/api/memewiki") {
          const q = url.searchParams.get("q") || "";
          return json(200, {
            count: memeWiki.count(),
            items: memeWiki.searchList(q, 20),
            slang: slangDb.stats(),
          }), true;
        }
        if (req.method === "POST" && url.pathname === "/api/memewiki/sync") {
          return json(200, memeWiki.syncFromCnMeme(HERE)), true;
        }
        return false;
      },
      async tick() {
        slangDb.purge();
      },
      async stop() {
        memeWiki.close();
        slangDb.close();
      },
    };
  },

  async setupBot({ bot, hubPlugin = null, config = {}, options = {}, log } = {}) {
    const memeWiki = hubPlugin?.memeWiki ?? null;
    const slangDb = hubPlugin?.slangDb ?? null;
    const crawler = config.vision?.apiKey ? createSlangCrawler({ vision: config.vision, log }) : null;
    const mcpScript = join(HERE, "src", "mcp-memewiki.js");

    const lookupCmd = async (arg, { reply }) => {
      const q = String(arg ?? "").trim();
      if (!memeWiki) return reply("梗百科尚未初始化。");
      if (!q) return reply(`当前离线梗百科共收录 ${memeWiki.count()} 条；用法：/查梗 <关键词>`);
      const exact = memeWiki.lookup(q);
      if (exact) return reply(memeWiki.formatEntry(exact));
      const list = memeWiki.searchList(q, 5);
      if (!list.length) {
        if (crawler) {
          const online = await crawler.searchOne(q);
          if (online?.ok) {
            slangDb?.learn?.({ word: online.word, meaning: online.meaning, example: online.example, vibe: online.vibe, source: "crawler", confidence: 0.7 });
            return reply(`[在线释义]「${online.word}」：${online.meaning}${online.example ? `\n例句：${online.example}` : ""}`);
          }
        }
        return reply(`暂未查到「${q}」的相关词条。`);
      }
      return reply(list.map((x) => `· ${x.title}：${(x.usage || x.summary || "").slice(0, 80)}`).join("\n"));
    };

    const slangCmd = async (arg, { reply, isOwner }) => {
      if (!slangDb) return reply("梗库尚未初始化。");
      const raw = String(arg ?? "").trim();
      const [sub = "", ...rest] = raw.split(/\s+/);
      const low = sub.toLowerCase();
      if (!raw || low === "stats" || low === "list" || low === "状态") {
        const st = slangDb.stats();
        const items = slangDb.list().slice(0, 12);
        return reply([
          `当前梗库：${st.total} 条（热事 ${st.topics}，拉黑 ${st.blocked}）`,
          ...items.map((x) => `· [${x.kind}] ${x.word}${x.meaning ? `：${x.meaning}` : ""}`),
        ].join("\n"));
      }
      if (!isOwner) return reply("仅管理员可修改共享梗库。");
      if (low === "block" || low === "拉黑") {
        const w = rest.join(" ").trim();
        if (!w) return reply("用法：/slang block <词条>");
        slangDb.block(w, "owner");
        return reply(`已拉黑词条：${w}`);
      }
      if (low === "clear" || low === "清空") {
        slangDb.clear();
        return reply("已清空自定义梗条目（黑名单保留）。");
      }
      if (low === "learn" || low === "学") {
        const word = rest[0] || "";
        const meaning = rest.slice(1).join(" ").trim();
        if (!word) return reply("用法：/slang learn <词> [释义]");
        const ok = slangDb.learn({ word, meaning, source: "owner", confidence: 1 });
        return reply(ok ? `已学会新梗「${word}」` : `无法收录「${word}」（可能违规或已拉黑）`);
      }
      // `/学梗 词 释义` shorthand
      const ok = slangDb.learn({ word: sub, meaning: rest.join(" ").trim(), source: "owner", confidence: 1 });
      return reply(ok ? `已学会新梗「${sub}」` : `无法收录「${sub}」`);
    };

    return {
      getMcpServers() {
        return {
          memewiki: {
            command: process.execPath,
            args: [mcpScript],
            env: {
              ...(memeWiki?.dbFile ? { DSH_MEMEWIKI_DB: resolve(memeWiki.dbFile) } : {}),
            },
            safeInRestricted: true,
          },
        };
      },

      async collectPromptContributions(composeCtx) {
        const txt = String(composeCtx.userText ?? "");
        const blocks = [];
        if (memeWiki) {
          const hit = memeWiki.precheckPrompt(txt, bot.displayName, {
            banterScore: options.banterScore ?? 45,
            banterHint: options.banterHint ?? "适度自然接梗",
          });
          if (hit) blocks.push(hit);
        }
        if (slangDb && txt) {
          const sl = slangDb.matchIn(txt, 3);
          if (sl.length) {
            blocks.push("【群内常见热梗补充】\n" + sl.map((s) => `- ${s.word}${s.meaning ? `：${s.meaning}` : ""}`).join("\n"));
          }
        }
        return blocks.length ? { sections: blocks } : null;
      },

      commands: {
        memewiki: lookupCmd,
        查梗: lookupCmd,
        梗百科: lookupCmd,
        slang: slangCmd,
        学梗: slangCmd,
      },

      helpLines(isOwner) {
        const p = config.policy?.commandPrefix || "/";
        const out = [`${p}查梗 <词> / ${p}memewiki <词> — 查询离线梗百科`];
        if (isOwner) out.push(`${p}slang <list|learn|block|clear> — 管理热梗词库`);
        return out;
      },
    };
  },
};
