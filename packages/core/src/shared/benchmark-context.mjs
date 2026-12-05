import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DAY_MS = 86_400_000;
const RECENT_MESSAGES = 12;
const MAX_RECENT_DAYS = 7;
const MEMORY_LIMITS = { user: 8, session: 6, agent: 4 };
const workspaceTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function readText(file, limit, tail = false) {
  let fd;
  try {
    fd = openSync(file, "r");
    const { size } = fstatSync(fd);
    if (!tail && size > limit) return "";
    const start = Math.max(0, size - limit);
    const buf = Buffer.alloc(Math.min(size, limit));
    const text = buf.subarray(0, readSync(fd, buf, 0, buf.length, start)).toString("utf8").replace(/^\uFEFF/u, "");
    return start === 0 ? text : text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
  } catch { return ""; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function parseJson(text) { try { return JSON.parse(text); } catch { return null; } }
function shortText(value, limit) { return typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, limit) : ""; }
function noteLines(text, limit) { return text.split(/\r?\n/u).filter((line) => line.startsWith("- ")).slice(-limit).map((line) => shortText(line.slice(2), 220)).filter(Boolean); }
function digestDate(date) { const two = (n) => String(n).padStart(2, "0"); return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate()); }

function privateTurns(dailyDir, stem, now, ownerLabel) {
  const messages = [];
  for (let days = 0; days < MAX_RECENT_DAYS && messages.length < RECENT_MESSAGES; days++) {
    const date = new Date(now);
    date.setDate(date.getDate() - days);
    const transcript = readText(join(dailyDir, stem + "-" + digestDate(date) + ".jsonl"), 64 * 1024, true);
    const available = transcript.split(/\r?\n/u).flatMap((line) => {
      const row = parseJson(line);
      if ((row?.role !== "u" && row?.role !== "a") || !Number.isFinite(row.t) || row.t > now.getTime()) return [];
      const text = shortText(row.text, 220);
      return text ? [(row.role === "u" ? ownerLabel : "你") + "：" + text] : [];
    });
    messages.unshift(...available.slice(-(RECENT_MESSAGES - messages.length)));
  }
  return messages;
}

function readMemory(file, scope, now) {
  let db;
  const notes = {};
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const select = db.prepare("SELECT text FROM memory WHERE scope = ? AND layer = ? AND created_at <= ? ORDER BY created_at DESC, id DESC LIMIT ?");
    for (const [layer, max] of Object.entries(MEMORY_LIMITS)) {
      notes[layer] = select.all(scope, layer, now.getTime(), max).map(({ text }) => shortText(text, 220)).filter(Boolean);
    }
  } catch {}
  finally { db?.close(); }
  return notes;
}

function ownerMood(dataDir, stem, config, now) {
  const mood = config.behavior?.mood;
  if (mood?.enabled === false || mood?.tell?.owner === "off") return "";
  const saved = parseJson(readText(join(dataDir, "mood", stem.replace("-", "_") + ".json"), 16 * 1024));
  if (!Number.isFinite(saved?.value) || !Number.isFinite(saved?.at)) return "";
  const hours = Math.max(0, (now.getTime() - saved.at) / 3_600_000);
  const decayHours = Number(mood?.decayHours) > 0 ? Number(mood.decayHours) : 4;
  const value = 50 + (saved.value - 50) * Math.pow(0.5, hours / decayHours);
  const moodLabel = value <= 20 ? "很难受" : value <= 40 ? "有点低落" : value <= 60 ? "" : value <= 80 ? "挺高兴" : "特别好";
  const reason = shortText(saved.reason, 60);
  return moodLabel + (moodLabel && reason ? "（因为" + reason + "）" : "");
}

function speakingStyle(config, entry, now) {
  const details = ["用你平时和主人私聊时的口吻，自然接住刚发来的消息。"];
  if (!(Number(entry.talkPaceUntil) > 0 && now.getTime() >= Number(entry.talkPaceUntil))) {
    if (entry.talkPace === "active") details.push("主人希望聊得更热情自然，可以稍微多展开一两句。");
    if (entry.talkPace === "quiet") details.push("主人希望答得简短克制，一两句就好。");
  }
  if (config.voice?.mode === "off") return details.join("");
  const voiceMode = Number(entry.voiceModeUntil) > 0 && now.getTime() >= Number(entry.voiceModeUntil) ? undefined : entry.voiceMode;
  if (voiceMode === "text") details.push("主人目前偏好文字回复。");
  if (voiceMode === "voice" || voiceMode === "both" || ((!voiceMode || voiceMode === "auto") && (config.voice?.preferVoice || config.voice?.alwaysVoice))) {
    details.push("主人平常喜欢听你的语气，说话可以带一点自然的口语。");
  }
  return details.join("");
}

export function capturePrivateBenchmarkContext({ config, configDir, ownerUin, now = new Date() }) {
  const owner = String(ownerUin ?? "");
  if (!/^\d{1,20}$/u.test(owner) || owner !== String(config?.policy?.owner ?? "")) {
    throw new Error("Private self-test owner does not match this bot");
  }
  const dataDir = resolve(configDir, config.paths?.dataDir ?? "data");
  const dailyDir = join(dataDir, "daily");
  const scope = "p:" + owner;
  const stem = "p-" + owner;
  const sessions = parseJson(readText(join(dataDir, "sessions.json"), 8 * 1024 * 1024));
  const entry = sessions?.conversations?.[scope] ?? {};
  const familyFile = config.paths?.familyFile ? resolve(configDir, config.paths.familyFile) : "";
  const family = familyFile ? parseJson(readText(familyFile, 128 * 1024)) : null;
  const member = Array.isArray(family?.members) ? family.members.find((item) => String(item?.uin) === owner) : null;
  const ownerLabel = shortText(member?.name, 32).replace(/[^\p{L} ·]/gu, "").trim() || config?.persona?.ownerTitle || "主人";
  const readNote = (suffix) => readText(join(dailyDir, stem + suffix), 64 * 1024);
  const profile = noteLines(readNote("-profile.md"), 12);
  const notes = readMemory(join(dataDir, "memory.db"), scope, now);
  const memories = [...new Set([...(notes.user ?? []), ...(notes.session ?? []), ...(notes.agent?.length ? notes.agent : noteLines(readNote("-agent.md"), 4))])].filter((text) => !profile.includes(text));
  const recent = privateTurns(dailyDir, stem, now, ownerLabel);
  const mood = ownerMood(dataDir, stem, config, now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const summary = readNote("-" + digestDate(yesterday) + ".md").trim().slice(0, 1200);
  const context = readNote("-context.md").trim().slice(0, 900);
  const previousTime = Date.parse(entry.lastAt ?? "");
  const blocks = ["【现在】" + workspaceTime.format(now), "【已核实发送者】" + ownerLabel + "，正在私聊你。"];
  if (Number.isFinite(previousTime) && previousTime <= now.getTime()) blocks.push("【上次说话】" + workspaceTime.format(previousTime));
  if (mood) blocks.push("【你此刻的心情】" + mood);
  if (profile.length) blocks.push("【关于对方】\n- " + profile.join("\n- "));
  if (memories.length) blocks.push("【长期记忆】\n- " + memories.join("\n- "));
  if (summary) blocks.push("【昨天的私聊小结】\n" + summary);
  if (context && Number(entry.compressedAt) <= now.getTime() && now.getTime() - Number(entry.compressedAt) < 3 * DAY_MS) blocks.push("【之前聊过】\n" + context);
  if (recent.length) blocks.push("【最近私聊】\n" + recent.join("\n"));
  blocks.push("【说话习惯】" + speakingStyle(config, entry, now));
  return { text: blocks.join("\n\n"), recentCount: recent.length, memoryCount: profile.length + memories.length };
}
