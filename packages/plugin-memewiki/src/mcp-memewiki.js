import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { existsSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DSH_MEMEWIKI_DB
  ? path.resolve(process.env.DSH_MEMEWIKI_DB)
  : path.resolve(__dirname, "..", "..", "data", "hub", "memes.db");

let db = null;
function openDb() {
  if (db) return db;
  if (!existsSync(DB_PATH)) return null;
  try { db = new DatabaseSync(DB_PATH, { readOnly: true }); } catch {}
  return db;
}

const server = new McpServer({ name: "memewiki", version: "0.1.20" });

server.tool(
  "search_meme_wiki",
  "检索离线梗百科词库（网络黑话、热梗出处与接法）。遇上看不懂的梗主动查，查不到直说不知道。",
  { query: z.string().describe("要查询的梗名称、缩写或短语") },
  async ({ query }) => {
    const q = String(query ?? "").trim();
    const conn = openDb();
    if (!q || !conn) return { content: [{ type: "text", text: "本地梗百科暂不可用，请直说不知道，不要硬编。" }] };
    try {
      const row = conn.prepare("SELECT * FROM memes WHERE title = ?").get(q)
        || conn.prepare("SELECT * FROM memes WHERE aliases IS NOT NULL AND instr(',' || lower(aliases) || ',', ',' || lower(?) || ',') > 0 LIMIT 1").get(q)
        || conn.prepare("SELECT * FROM memes WHERE lower(title) LIKE lower(?) || '%' ORDER BY length(title) ASC LIMIT 1").get(q)
        || conn.prepare("SELECT * FROM memes WHERE length(title) >= 2 AND instr(?, title) > 0 ORDER BY length(title) DESC LIMIT 1").get(q)
        || (q.length >= 3 ? conn.prepare("SELECT * FROM memes WHERE instr(title, ?) > 0 ORDER BY length(title) ASC LIMIT 1").get(q) : null);
      if (!row) return { content: [{ type: "text", text: `梗百科未收录「${q}」，不知道就实说。` }] };
      const lines = [`[梗百科]「${row.title}」`];
      if (row.usage) lines.push(`怎么接：${String(row.usage).slice(0, 500)}`);
      if (row.summary || row.origin) lines.push(`含义与出处：${String(row.summary || row.origin).slice(0, 400)}`);
      return { content: [{ type: "text", text: lines.join("\n") }] };
    } catch (e) {
      return { content: [{ type: "text", text: `查询失败：${String(e?.message ?? e)}` }] };
    }
  },
);

await server.connect(new StdioServerTransport());
