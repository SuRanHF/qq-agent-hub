import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Daily conversation transcript logger & summarization helper. */
export function createDigest({ dir, log, onLayerWritten, workSessionId }) {
  const workFile = join(dir, "..", "memory", "work-session.json");
  const readWorkMap = () => {
    try { return JSON.parse(readFileSync(workFile, "utf8")) ?? {}; } catch { return {}; }
  };
  const savedWork = (profileName) => {
    if (workSessionId) return workSessionId;
    const w = readWorkMap();
    if (profileName && w.byProfile?.[profileName]) return w.byProfile[profileName];
    const legacy = w.sessionId;
    if (!legacy) return undefined;
    const isGroupSid = /^(?:codex|gemini)-group:/i.test(legacy);
    const isGroupProfile = /(?:media|guest)/i.test(String(profileName ?? ""));
    if (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(legacy) && isGroupProfile) return undefined;
    if (isGroupSid && !isGroupProfile) return undefined;
    return legacy;
  };
  const rememberWork = (id, profileName) => {
    if (!id) return;
    try {
      mkdirSync(dirname(workFile), { recursive: true });
      const w = readWorkMap();
      const next = { ...w };
      if (profileName) {
        next.byProfile = { ...(w.byProfile ?? {}), [profileName]: id };
        if (!next.sessionId) next.sessionId = id;
      } else {
        next.sessionId = id;
      }
      writeFileSync(workFile, JSON.stringify(next), "utf8");
    } catch {}
  };
  mkdirSync(dir, { recursive: true });
  const safe = (key) => key.replace(/[^a-zA-Z0-9]+/g, "-");
  const dateStr = (d = new Date()) => {
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  const logFile = (key, date) => join(dir, `${safe(key)}-${date}.jsonl`);
  const sumFile = (key, date) => join(dir, `${safe(key)}-${date}.md`);

  function append(key, role, text) {
    const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 400);
    if (!t) return;
    try { appendFileSync(logFile(key, dateStr()), JSON.stringify({ t: Date.now(), role, text: t }) + "\n", "utf8"); } catch {}
  }

  function entries(key, date) {
    const f = logFile(key, date);
    if (!existsSync(f)) return [];
    try {
      return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  }

  function summary(key, date) {
    const f = sumFile(key, date);
    if (!existsSync(f)) return null;
    try { return readFileSync(f, "utf8").trim() || null; } catch { return null; }
  }

  const profileFile = (key) => join(dir, safe(key) + "-profile.md");
  const NO_MEMORY = /我(只能|不会|不能|没法|发不了|打不开|看不到|换不了|撑不下|做不到|不懂|不清楚)|超时|报错|failed|打不开|连不上|加载不出/;

  function keepable(lines) {
    return lines.filter((l) => l && !NO_MEMORY.test(l));
  }

  function nearDup(a, b) {
    const A = a.replace(/\s+/g, ""), B = b.replace(/\s+/g, "");
    if (A === B) return true;
    let best = 0;
    let prev = new Array(B.length + 1).fill(0);
    for (let i = 1; i <= A.length; i++) {
      const cur = new Array(B.length + 1).fill(0);
      for (let j = 1; j <= B.length; j++) {
        if (A[i - 1] === B[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
      }
      prev = cur;
    }
    return best >= 8;
  }

  function mergeProfile(key, block) {
    const f = profileFile(key);
    const old = existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith("- ")) : [];
    const add = String(block).split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- "));
    const merged = [...old];
    for (const line of keepable(add)) {
      const hit = merged.findIndex((x) => nearDup(x, line));
      if (hit >= 0) {
        if ([...line].length > [...merged[hit]].length) merged[hit] = line;
        continue;
      }
      merged.push(line);
    }
    try { writeFileSync(f, merged.slice(-30).join("\n") + "\n", "utf8"); } catch {}
  }

  const agentFile = (key) => join(dir, safe(key) + "-agent.md");

  function mergeAgentNotes(key, lines, date) {
    const f = agentFile(key);
    const old = existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith("- ")) : [];
    const merged = [...old];
    const bare = (s) => String(s).replace(/（\d{4}-\d{2}-\d{2}）/g, "").replace(/\s+/g, "");
    for (const raw of lines) {
      const line = String(raw).trim();
      if (!line) continue;
      if (NO_MEMORY.test(line)) continue;
      if (merged.some((x) => bare(x) === bare(line))) continue;
      merged.push(line + "（" + date + "）");
    }
    try { writeFileSync(f, merged.slice(-20).join("\n") + "\n", "utf8"); } catch {}
  }

  function agentNotes(key) {
    const f = agentFile(key);
    if (!existsSync(f)) return null;
    try {
      const lines = readFileSync(f, "utf8").split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- "));
      return lines.length ? lines.slice(-8).join("\n") : null;
    } catch { return null; }
  }

  function profile(key) {
    const f = profileFile(key);
    if (!existsSync(f)) return null;
    try {
      const lines = readFileSync(f, "utf8").split("\n").filter((l) => l.startsWith("- "));
      return lines.length ? lines.slice(-16).join("\n") : null;
    } catch { return null; }
  }

  async function compress(runner, key, profileName, keep = 80) {
    const rows = [];
    const now = new Date();
    for (let i = 0; i < 3; i++) rows.push(...entries(key, dateStr(new Date(now.getTime() - i * 86400_000))));
    if (rows.length < 6) return null;
    const transcript = rows.slice(-keep).map((r) => (r.role === "u" ? "对方: " : "我: ") + r.text).join("\n");
    const prompt = [
      "把下面这段聊天压缩成一段话（不超过 150 字），只保留：在做什么事、彼此的情绪、还没结束的事、约定。",
      "写成陈述句，供我以后回忆用，不要列表，不要客套。",
      "",
      transcript,
    ].join("\n");
    const res = await runner.run({ sessionId: savedWork(profileName), prompt, profile: profileName });
    rememberWork(res?.sessionId, profileName);
    const text = String(res?.finalText ?? "").trim();
    return text || null;
  }

  function writeContext(key, text) {
    try { writeFileSync(join(dir, safe(key) + "-context.md"), String(text).trim() + "\n", "utf8"); } catch {}
  }
  function context(key) {
    const f = join(dir, safe(key) + "-context.md");
    if (!existsSync(f)) return null;
    try { return readFileSync(f, "utf8").trim() || null; } catch { return null; }
  }
  function writeSummary(key, date, text) {
    try { writeFileSync(sumFile(key, date), String(text).trim() + "\n", "utf8"); } catch (e) { log?.warn?.("digest write failed", String(e.message ?? e)); }
  }

  async function summarize(runner, key, date, profileName) {
    const rows = entries(key, date);
    if (rows.length < 4) return null;
    const transcript = rows.slice(-120).map((r) => (r.role === "u" ? "对方: " : "我: ") + r.text).join("\n");
    const prompt = [
      "下面是我和对方今天的聊天记录。请输出三段，严格用这三个标题：",
      "【今天】 最多 3 条，每条一行「- 」开头，只写今天发生的事/情绪/约定，不写寒暄。",
      "【约定】 0~2 条，每条一行「- 」开头，只写我答应过的事、还没做完的事。没有就空着。",
      "【画像】 0~3 条，每条一行「- 」开头，只写长期有效的偏好、习惯、身份、长期事件。",
      "不要写「我做不到什么」「那次打不开」这类一次性的能力限制或故障。",
      "",
      transcript,
    ].join("\n");
    const res = await runner.run({ sessionId: savedWork(profileName), prompt, profile: profileName });
    rememberWork(res?.sessionId, profileName);
    const text = String(res?.finalText ?? "").trim();
    if (!text) return null;
    const mPromise = text.match(/【约定】([\s\S]*?)(?=【画像】|$)/);
    const mToday = text.match(/【今天】([\s\S]*?)(?=【约定】|【画像】|$)/);
    const mProfile = text.match(/【画像】([\s\S]*)$/);
    const todayPart = (mToday ? mToday[1] : text).trim();
    const profilePart = mProfile ? mProfile[1].trim() : "";
    const cleanedToday = String(todayPart).replace(/\n*【约定】\s*$/m, "").trimEnd();
    writeSummary(key, date, cleanedToday);
    onLayerWritten?.("session", key, todayPart.split("\n").filter((l) => l.trim().startsWith("- ")), date);
    if (mPromise) {
      const lines = keepable(mPromise[1].split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- ")));
      if (lines.length) { mergeAgentNotes(key, lines, date); onLayerWritten?.("agent", key, lines, date); }
    }
    if (profilePart) { mergeProfile(key, profilePart); onLayerWritten?.("user", key, profilePart.split("\n").filter((l) => l.trim().startsWith("- ")), date); }
    log?.info?.("digest done", key, date, todayPart.slice(0, 60));
    return todayPart;
  }

  return { append, entries, summary, writeSummary, summarize, dateStr, safe, profile, mergeProfile, compress, writeContext, context, mergeAgentNotes, agentNotes };
}
