import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import path, { dirname, join } from "node:path";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openMemoryDb } from "./memdb.mjs";
import { GroupHistory } from "./group-history.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.DSH_QQ_HOME ? path.resolve(process.env.DSH_QQ_HOME) : path.resolve(__dirname, "..");
const db = openMemoryDb(path.join(ROOT, "data", "memory.db"));

const SCOPE = String(process.env.DSH_QQ_SCOPE ?? "").trim();
const IS_OWNER = String(process.env.DSH_QQ_OWNER ?? "0") === "1";
const BOT_ID = String(process.env.DSH_QQ_BOT_ID ?? "").trim();
const GROUP_LOG_DB = String(process.env.DSH_GROUP_LOG_DB ?? "").trim();
const PRESENCE_FILE = String(process.env.DSH_OWNER_PRESENCE_FILE ?? "").trim();
const RELAY_URL = String(process.env.DSH_HUB_RELAY_URL ?? "").trim();
const HUB_TOKEN = String(process.env.DSH_HUB_INTERNAL_TOKEN ?? "").trim();

const STATUS_LABELS = {
  sleeping: "在睡觉", busy: "在忙", dnd: "有事暂不方便被打扰",
  eating: "在吃饭", shower: "在洗澡", out: "出门了",
  gaming: "在打游戏", away: "暂时不在",
};

let ghDb = null;
function getGroupHistory() {
  if (ghDb) return ghDb;
  if (!GROUP_LOG_DB || !existsSync(GROUP_LOG_DB)) return null;
  ghDb = new GroupHistory(GROUP_LOG_DB);
  return ghDb;
}
process.on("exit", () => { try { ghDb?.close?.(); } catch {} });

function deny(msg) { return { content: [{ type: "text", text: msg }], isError: false }; }

async function callHubRelay(payload) {
  if (!RELAY_URL || !HUB_TOKEN) return { ok: false, error: "当前不在中枢在线环境，暂时无法跨群传话。" };
  try {
    const r = await fetch(RELAY_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-hub-token": HUB_TOKEN },
      body: JSON.stringify(payload),
    });
    return await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

function updatePresenceFile(file, botId, status) {
  let data = { byBot: {} };
  try {
    if (existsSync(file)) data = JSON.parse(readFileSync(file, "utf8")) || { byBot: {} };
  } catch {}
  data.byBot = data.byBot ?? {};
  const cleared = status === "clear";
  if (cleared) delete data.byBot[botId];
  else {
    data.byBot[botId] = {
      status,
      label: STATUS_LABELS[status] || status,
      source: "private",
      updatedAt: Date.now(),
      expiresAt: Date.now() + 8 * 3600_000,
    };
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  try { renameSync(tmp, file); } catch { writeFileSync(file, JSON.stringify(data, null, 2) + "\n", "utf8"); try { rmSync(tmp, { force: true }); } catch {} }
  return cleared ? { ok: true, cleared: true } : { ok: true, cleared: false, entry: data.byBot[botId] };
}

const server = new McpServer({ name: "memory", version: "0.3.0" });

server.tool(
  "memory_search",
  "查自己在这个会话里的记忆。只能查当前会话，查不到别处。",
  { query: z.string().describe("关键词，一两个词就够") },
  async ({ query }) => {
    if (!SCOPE) return deny("现在没有可查的记忆范围，别编，直接说想不起来。");
    const q = String(query ?? "").trim();
    if (!q) return deny("要给个关键词才能查。");
    const rows = db.search(SCOPE, q, 6);
    if (!rows.length) return { content: [{ type: "text", text: "没查到相关的。" }] };
    const tag = (r) => (r.scope === SCOPE ? "" : `（别的会话：${r.scope}）`);
    return { content: [{ type: "text", text: rows.map((r) => `- [${r.layer}] ${r.text}${tag(r)}`).join("\n") }] };
  },
);

server.tool(
  "memory_write",
  "记一条长期事实到当前会话（默认 private 仅当前伙伴可见；仅主人明确要求共享时可设 shared）。",
  {
    text: z.string(),
    evidence: z.string().optional().describe("原话摘录，必须是对方或自己说过的句子"),
    type: z.enum(["rule", "preference", "fact", "episode"]).optional(),
    layer: z.enum(["user", "session", "agent"]).optional(),
    visibility: z.enum(["private", "shared"]).optional(),
  },
  async ({ text, evidence, type, layer, visibility }) => {
    if (!SCOPE) return deny("现在没有可写的记忆范围。");
    const vis = IS_OWNER && visibility === "shared" ? "shared" : "private";
    const body = String(text ?? "").trim();
    if (!body) return deny("内容是空的，没记。");
    const ev = String(evidence ?? "").trim();
    if (!ev) return deny("缺 evidence（原话）。要记就把对方当时的原话一起带上，没有原话就别记。");
    if (!/^(他|我|她|对方|主人)[:：]/.test(ev) && !/[说：:]/.test(ev)) {
      return deny("evidence 要能看出是谁说的（带「他：」「我：」这种前缀）。");
    }
    const dup = db.search(SCOPE, body.slice(0, 12), 6).some((r) => String(r.text).trim() === body);
    try {
      const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const dailyDir = join(ROOT, "data", "daily");
      const base = String(SCOPE).replace(/[:]/g, "-");
      const readDay = (dt) => {
        const f = join(dailyDir, base + "-" + dt + ".jsonl");
        return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean) : [];
      };
      let rows = readDay(localDate()).slice(-50);
      if (rows.length < 50) rows = [...readDay(localDate(new Date(Date.now() - 86400_000))).slice(-(50 - rows.length)), ...rows];
      if (rows.length) {
        const pool = rows.map((l2) => { try { return String(JSON.parse(l2).text ?? ""); } catch { return ""; } }).join("\n");
        const evCore = ev.replace(/^[^:：]+[:：]/, "").trim();
        if (evCore.length >= 4 && pool) {
          let hit = 0, total = 0;
          for (let i2 = 0; i2 + 4 <= evCore.length; i2 += 4) { total++; if (pool.includes(evCore.slice(i2, i2 + 4))) hit++; }
          if (total > 0 && hit / total < 0.8) {
            return deny("evidence 在最近的聊天记录里找不到（原话对不上）。别编原话；先用 memory_search 确认。");
          }
        }
      }
    } catch {}
    if (dup) return deny("这条已经记过了，不用重复记。");
    const added = db.add(SCOPE, layer ?? "user", body, new Date().toISOString().slice(0, 10), vis, { type: type ?? "fact", evidence: ev });
    const where = vis === "shared" ? "（跨会话可见）" : "（只在这个会话可见）";
    return { content: [{ type: "text", text: (added ? "记下了" : "这条已经有了") + where }] };
  },
);

server.tool(
  "memory_list",
  "列出这个会话里存的所有记忆。只有主人能用。",
  {},
  async () => {
    if (!IS_OWNER) return deny("这个不能对别人列举。");
    if (!SCOPE) return deny("没有记忆范围。");
    const rows = db.listAll(SCOPE, 60);
    if (!rows.length) return { content: [{ type: "text", text: "这个会话还没有记忆。" }] };
    return { content: [{ type: "text", text: rows.map((r) => "- " + r.text).join("\n") }] };
  },
);

server.tool(
  "group_history_recent",
  "查看当前 QQ 群最近一段本地聊天记录（只能查当前这个群）。",
  { limit: z.number().int().min(1).max(50).optional().describe("要看最近多少条，默认 25") },
  async ({ limit }) => {
    if (!SCOPE.startsWith("g:")) return deny("只有群聊会话才能翻群聊记录。");
    const gh = getGroupHistory();
    if (!gh) return deny("本地群聊记录库暂时还没有数据。");
    const rows = gh.recent(SCOPE.slice(2), limit ?? 25);
    if (!rows.length) return { content: [{ type: "text", text: "这个群暂时还没记到更早的聊天记录。" }] };
    return { content: [{ type: "text", text: rows.map((r) => r.line).join("\n") }] };
  },
);

server.tool(
  "group_history_search",
  "按关键词或说话人名字搜索当前 QQ 群里更早的聊天记录（只能搜当前这个群）。",
  {
    query: z.string().optional().describe("要搜的关键词"),
    speaker: z.string().optional().describe("可选，说话人的群昵称或成员名称"),
    limit: z.number().int().min(1).max(30).optional().describe("最多返回几条，默认 15"),
  },
  async ({ query, speaker, limit }) => {
    if (!SCOPE.startsWith("g:")) return deny("只有群聊会话才能搜群聊记录。");
    const gh = getGroupHistory();
    if (!gh) return deny("本地群聊记录库暂时还没有数据。");
    const rows = gh.search(SCOPE.slice(2), { query: query ?? "", speaker: speaker ?? "", limit: limit ?? 15 });
    if (!rows.length) return { content: [{ type: "text", text: "本群历史记录里没搜到匹配的内容。" }] };
    return { content: [{ type: "text", text: rows.map((r) => r.line).join("\n") }] };
  },
);

if (PRESENCE_FILE) {
  server.tool(
    "owner_status_set",
    "仅在和主人私聊时，记下主人提到的中性去向（仅当前伙伴知情，方便群里有人询问时顺嘴代答；严禁记录私密细节）。",
    { status: z.enum(["sleeping", "busy", "dnd", "eating", "shower", "out", "gaming", "away", "clear"]).describe("中性去向标签，clear=已回来") },
    async ({ status }) => {
      if (!IS_OWNER || !SCOPE.startsWith("p:")) return deny("只有和主人私聊时才能更新近况。");
      if (!BOT_ID || !PRESENCE_FILE) return deny("当前环境未挂载近况板。");
      const res = updatePresenceFile(PRESENCE_FILE, BOT_ID, status);
      return { content: [{ type: "text", text: res.cleared ? "记好了，主人已经回来/醒了。" : `记好了，只有你自己知道主人目前「${res.entry.label}」。` }] };
    },
  );
}

server.tool(
  "list_my_groups",
  "仅在和主人私聊时，查看当前机器人所在的 QQ 群清单。",
  {},
  async () => {
    if (!IS_OWNER || !SCOPE.startsWith("p:")) return deny("只有和主人私聊时才能查看群列表。");
    if (!BOT_ID) return deny("无法识别当前机器人身份。");
    const res = await callHubRelay({ action: "list_groups", botId: BOT_ID });
    if (!res?.ok) return deny(res?.error || "获取群列表失败。");
    const list = res.groups || [];
    if (!list.length) return { content: [{ type: "text", text: "目前没有检测到所在的 QQ 群。" }] };
    const lines = list.map((g) => `- ${g.groupName}（${g.groupId}） · ${g.mode === "free" ? "自由聊天" : "仅@"}${g.defaultRelay ? " · 默认传话群" : ""}${g.aiFriendly ? " · AI共聊" : ""}`);
    return { content: [{ type: "text", text: lines.join("\n") }] };
  },
);

server.tool(
  "relay_to_group",
  "仅在和主人私聊时，替主人去 QQ 群里转达一条消息。",
  {
    text: z.string().describe("要替主人在群里自然转达的口语消息"),
    group_names_or_ids: z.array(z.string()).optional().describe("指定群名关键词或群号；未指定时发默认传话群"),
    all_free_groups: z.boolean().optional().describe("仅当主人明确要求发到全部自由群时传 true"),
    owner_status: z.enum(["", "sleeping", "busy", "dnd", "out", "eating", "shower", "gaming", "away"]).optional().describe("可选，顺便记下的主人去向"),
  },
  async ({ text, group_names_or_ids, all_free_groups, owner_status }) => {
    if (!IS_OWNER || !SCOPE.startsWith("p:")) return deny("只有和主人私聊时才能跨群传话。");
    if (!BOT_ID) return deny("无法识别当前机器人身份。");
    const res = await callHubRelay({
      action: "send", botId: BOT_ID, text,
      targetGroups: group_names_or_ids ?? [], allFreeGroups: Boolean(all_free_groups), ownerStatus: owner_status ?? "",
    });
    if (!res?.ok) {
      const avail = (res?.availableGroups || []).map((g) => `${g.groupName}(${g.groupId})`).join("、");
      return deny(`${res?.error || "跨群传话失败。"}${avail ? `\n当前可选群：${avail}` : ""}`);
    }
    const where = (res.sent || []).map((x) => `${x.groupName}(${x.groupId})`).join("、");
    return { content: [{ type: "text", text: `已经帮你发到【${where}】转达好了。` }] };
  },
);

await server.connect(new StdioServerTransport());
