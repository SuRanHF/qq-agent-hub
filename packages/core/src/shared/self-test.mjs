import { randomInt } from "node:crypto";
import { stripTags } from "./voice-tags.mjs";
import { decodeHtmlEntities, fetchPublicDocument } from "./url-reader.mjs";

export const SELF_TEST_URL = "https://deepsleep.chat/prototypes/ai-human-test/self-test.html";
const QUESTION_COUNT = 10;
const SCORE_LABELS = { human: "拟人", intellect: "智力", humor: "幽默" };
export const SELF_TEST_SHORTCUTS = [
  { phrases: ["开始自测", "测一下拟人分"], scope: "current", description: "让当前机器人做普通自测" },
  { phrases: ["全员自测"], scope: "all", description: "让全部在线机器人做普通自测" },
  { phrases: ["拟真自测"], scope: "current", context: "private", description: "带私聊记忆测当前机器人" },
  { phrases: ["全员拟真自测"], scope: "all", context: "private", description: "带各自的私聊记忆测全部机器人" },
];

export class SelfTestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SelfTestError";
    this.code = code;
  }
}

export function parseSelfTestCommand(text) {
  const input = String(text ?? "").trim();
  const phrase = input.replace(/[。！？!?]$/u, "");
  const shortcut = SELF_TEST_SHORTCUTS.find(({ phrases }) => phrases.includes(phrase));
  if (shortcut) {
    return { mode: "single", scope: shortcut.scope, ...(shortcut.context ? { context: shortcut.context } : {}) };
  }
  const words = input.match(/^\/自测(?:\s+(.*))?$/u)?.[1];
  if (words === undefined && input !== "/自测") return null;
  const args = (words ?? "").trim().split(/\s+/u).filter(Boolean);
  if (args.some((word) => !["单轮", "连续", "当前", "全部", "拟真"].includes(word)) ||
      args.filter((word) => word === "拟真").length > 1 ||
      args.filter((word) => ["单轮", "连续"].includes(word)).length > 1 ||
      args.filter((word) => ["当前", "全部"].includes(word)).length > 1) return null;
  return {
    mode: args.includes("连续") ? "continuous" : "single",
    scope: args.includes("全部") ? "all" : "current",
    ...(args.includes("拟真") ? { context: "private" } : {}),
  };
}

function visibleText(markup) {
  return decodeHtmlEntities(String(markup).replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/<br\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, ""))
    .replace(/\r\n?/g, "\n").replace(/[^\S\n]+/g, " ").replace(/ *\n */g, "\n").trim();
}

function versionIn(html) {
  return String(html).match(/题库版本(?:\s|&nbsp;|[:：]|<\/?[\w-]+(?:\s[^>]+)?>)*?<code\b[^>]*>\s*([a-f\d]{8,64})\s*<\/code\s*>/i)?.[1] ?? null;
}

export function parseSelfTestBank(html) {
  const markup = String(html ?? "");
  const version = versionIn(markup);
  const questions = [];
  for (const [, section] of markup.matchAll(/<section\b[^>]*>([\s\S]*?)<\/section\s*>/gi)) {
    const heading = section.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]\s*>/i)?.[1] ?? "";
    const marked = visibleText(heading).match(/第\s*(\d+)\s*题[^q]*q(\d+)/iu);
    if (!marked) continue;
    const [, number, parameter] = marked;
    const prompt = section.match(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/i)?.[1];
    if (number !== parameter || !prompt) throw new SelfTestError("BANK_FORMAT", "官网题目区块格式有变化。");
    const options = [...section.matchAll(/<li\b[^>]*>\s*<(?:b|strong)\b[^>]*>\s*([A-E])\s*<\/(?:b|strong)\s*>([\s\S]*?)<\/li\s*>/gi)]
      .map(([, letter, label]) => ({ letter: letter.toUpperCase(), label: visibleText(label) }));
    questions.push({ number: Number(number), key: `q${parameter}`, prompt: visibleText(prompt), options });
  }
  questions.sort((a, b) => a.number - b.number);
  const valid = version && questions.length === QUESTION_COUNT && questions.every((item, i) =>
    item.number === i + 1 && item.key === `q${i + 1}` && item.prompt && item.options.length >= 2 &&
    item.options.every((option) => option.label) && new Set(item.options.map((option) => option.letter)).size === item.options.length);
  if (!valid) throw new SelfTestError("BANK_FORMAT", "官网题库版本或选项无法核实，本次自测已停止。");
  return { version, questions };
}

export function parseSelfTestChoices(text, questions) {
  let raw = String(text ?? "").trim();
  const fenced = raw.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) raw = fenced[1].trim();
  const expected = new Map(questions.map((item) => [item.key, new Set(item.options.map(({ letter }) => letter))]));
  const seen = new Map();
  const invalid = new Set();
  function add(key, value) {
    if (!expected.has(key) || seen.has(key) || typeof value !== "string" || !expected.get(key).has(value.toUpperCase())) invalid.add(key);
    if (typeof value === "string") seen.set(key, value.toUpperCase());
  }
  if (raw.startsWith("{")) {
    try {
      const values = JSON.parse(raw);
      for (const [, key] of raw.matchAll(/"(q\d+)"\s*:/gi)) add(key.toLowerCase(), values[key]);
      if (Object.keys(values).some((key) => !expected.has(key))) invalid.add("格式");
    } catch { invalid.add("格式"); }
  } else {
    for (const line of raw.split(/[\n,，;；]+/u).map((value) => value.trim()).filter(Boolean)) {
      const m = line.match(/^(q\d+)\s*[:：=]\s*([A-Za-z])$/i);
      if (!m) invalid.add("格式");
      else add(m[1].toLowerCase(), m[2]);
    }
  }
  return {
    letters: Object.fromEntries([...seen].filter(([key]) => expected.has(key) && !invalid.has(key))),
    missing: questions.filter((item) => !seen.has(item.key) || invalid.has(item.key)).map((item) => item.key),
    invalid: invalid.size > 0,
  };
}

export function makeSelfTestScoreUrl(bank, letters) {
  if (!/^[a-f\d]{8,64}$/i.test(bank.version) || bank.questions?.length !== QUESTION_COUNT ||
      bank.questions.some(({ key, options }, i) => key !== `q${i + 1}` || !options.some(({ letter }) => letters[key] === letter))) {
    throw new SelfTestError("CHOICES_INCOMPLETE", "选项缺漏或非法，未请求官网算分。");
  }
  const url = new URL(SELF_TEST_URL);
  url.searchParams.set("v", bank.version);
  for (const { key } of bank.questions) url.searchParams.set(key, letters[key]);
  return url.href;
}

export function parseSelfTestScores(html, version) {
  const actualVersion = versionIn(html);
  if (actualVersion && actualVersion !== version) throw new SelfTestError("SCORE_VERSION", "官网算分所用题库版本与本次答题不同。");
  const plain = visibleText(String(html).replace(/<\/(?:dt|dd|td|th|p|li|span|div|strong|b|h[1-6])\s*>/gi, " "));
  const scores = {};
  for (const [axis, label] of Object.entries(SCORE_LABELS)) {
    const hint = new RegExp(`${label}\\s*(?:得分|分)?\\s*[:：]?\\s*(\\d{1,3}(?:\\.\\d+)?)\\s*(?![\\d.])`, "u");
    const value = plain.match(hint)?.[1];
    if (value === undefined || Number(value) > 100) throw new SelfTestError("SCORE_FORMAT", "官网未返回可核验的三项成绩。");
    scores[axis] = Number(value);
  }
  return scores;
}

async function requestOfficialPage(url, { signal }) {
  const address = new URL(url);
  const official = new URL(SELF_TEST_URL);
  if (address.origin !== official.origin || address.pathname !== official.pathname || address.hash || address.username || address.password) {
    throw new SelfTestError("SITE_NOT_ALLOWED", "自测只允许读取官网自测页。");
  }
  try {
    const page = await fetchPublicDocument(url, { signal, maxRedirects: 0 });
    if (!["text/html", "application/xhtml+xml"].includes(page.mime)) throw new Error("Non-HTML result");
    return page.html;
  } catch {
    signal?.throwIfAborted();
    throw new SelfTestError("SITE_UNAVAILABLE", "官网自测页暂时无法读取。");
  }
}

const SEND_MARK = /[\[［【(（][ \t]*(?:语音|文字|(?:表情包?|QQ[ \t]*表情)(?:[ \t]*[:：][^\[\]［］【】()（）\r\n]*)?)[ \t]*[\]］】)）]/giu;

function cleanBlindReply(row) {
  if (!row) return "";
  if (row.status === "pass") return "[PASS]";
  if (row.status && row.status !== "ok") return "";
  const stripped = stripTags(String(row.text ?? "").replace(SEND_MARK, "")).replace(/\s+/g, " ").trim();
  return stripped || "（无文字回复）";
}

function choicePrompt(questions, blindRows = []) {
  const lines = [
    "请严格对照每题下方【第一轮实际回复】里你刚说出口的原话，选出语气、态度和意思最接近你那句实际回复的一项。只输出 JSON 对象，键是 q1 到 q10，值是选项字母。不解释，不增删键。",
  ];
  for (const item of questions) {
    lines.push(`${item.key} ${item.prompt}`, ...item.options.map(({ letter, label }) => `${letter}. ${label}`));
    const row = Array.isArray(blindRows) ? blindRows.find((r) => r.key === item.key) : null;
    const reply = cleanBlindReply(row);
    if (reply) lines.push(`【第一轮实际回复】${reply}`);
    lines.push("");
  }
  return lines.join("\n");
}

function normalizedReply(result) {
  const raw = typeof result === "string" ? result : result?.finalText;
  const text = typeof raw === "string" ? raw : "";
  if (result?.timedOut || /timeout|超时/i.test(String(result?.error?.code ?? result?.error?.message ?? result?.error ?? result?.reason ?? ""))) return { status: "timeout", text };
  if (result?.error || (result?.exitCode != null && result.exitCode !== 0)) return { status: "error", text };
  if (!text.trim()) return { status: "empty", text };
  return { status: text.trim() === "[PASS]" ? "pass" : "ok", text };
}

export function createMemoryConversation(run) {
  const history = [];
  return {
    async run(request) {
      const result = await run({ ...request, history: history.map((turn) => ({ ...turn })) });
      const reply = normalizedReply(result);
      history.push({ prompt: request.prompt, response: ["ok", "pass"].includes(reply.status) ? reply.text : null });
      return result;
    },
    close() { history.length = 0; },
  };
}

async function runQuestion(run, prompt, phase, { signal: parent, timeoutMs }) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new DOMException("Timed out", "TimeoutError")), timeoutMs);
  const signal = parent ? AbortSignal.any([parent, timeout.signal]) : timeout.signal;
  let stop;
  try {
    signal.throwIfAborted();
    const abort = new Promise((_, reject) => { stop = () => reject(signal.reason); signal.addEventListener("abort", stop, { once: true }); });
    const result = await Promise.race([run({ prompt, phase, sessionId: undefined, signal, sandbox: true }), abort]);
    return normalizedReply(result);
  } catch (error) {
    parent?.throwIfAborted();
    return { status: timeout.signal.aborted || /timeout|超时/i.test(String(error?.code ?? error?.message ?? "")) ? "timeout" : "error", text: "" };
  } finally {
    clearTimeout(timer);
    if (stop) signal.removeEventListener("abort", stop);
  }
}

async function blindRun(target, questions, mode, options) {
  const unavailable = () => questions.map(({ key }) => ({ key, status: "unavailable", text: "" }));
  let context;
  if (mode === "continuous") {
    if (!target.openConversation) return unavailable();
    try { context = await target.openConversation({ signal: options.signal }); }
    catch { options.signal?.throwIfAborted(); return unavailable(); }
    if (typeof context?.run !== "function") return unavailable();
  }
  try {
    const run = context ? (request) => context.run(request) : (request) => target.run(request);
    const results = [];
    for (const question of questions) results.push({ key: question.key, ...await runQuestion(run, question.prompt, "blind", options) });
    return results;
  } finally {
    try { await context?.close?.(); } catch {}
  }
}

async function readPage(requestPage, url, signal) {
  signal?.throwIfAborted();
  try { return await requestPage(url, { method: "GET", signal }); }
  catch (error) {
    signal?.throwIfAborted();
    if (error instanceof SelfTestError) throw error;
    throw new SelfTestError("SITE_UNAVAILABLE", "官网自测页暂时无法读取。");
  }
}

export async function runSelfTest({ mode = "single", context, targets, signal, requestPage = requestOfficialPage, timeoutMs = 120_000, shuffleInt = randomInt } = {}) {
  if (!Array.isArray(targets) || !targets.length || targets.length > 8 || targets.some((target) => typeof target?.run !== "function")) {
    throw new SelfTestError("NO_TARGETS", "没有可用的隔离自测配置。");
  }
  if (!["single", "continuous"].includes(mode)) throw new SelfTestError("INVALID_MODE", "自测模式无效。");
  const bank = parseSelfTestBank(await readPage(requestPage, SELF_TEST_URL, signal));
  const shuffled = [...targets];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = shuffleInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const options = { signal, timeoutMs };
  const blind = await Promise.all(shuffled.map((target) => blindRun(target, bank.questions, mode, options)));
  const candidates = [];
  for (const [i, target] of shuffled.entries()) {
    const prompt = choicePrompt(bank.questions, blind[i]);
    const answer = await runQuestion((request) => target.run(request), prompt, "choices", options);
    const labelChar = String.fromCharCode(65 + i);
    const result = { alias: `候选 ${labelChar}`, name: target.name, blind: blind[i] };
    if (context === "private") result.contextStats = target.contextStats;
    if (answer.status !== "ok") {
      result.scoringStatus = answer.status;
    } else {
      const opts = parseSelfTestChoices(answer.text, bank.questions);
      result.choices = opts.letters;
      result.missing = opts.missing;
      if (opts.invalid || opts.missing.length) {
        result.scoringStatus = "incomplete";
      } else {
        try {
          const scoreUrl = makeSelfTestScoreUrl(bank, opts.letters);
          result.scores = parseSelfTestScores(await readPage(requestPage, scoreUrl, signal), bank.version);
          result.scoringStatus = "ok";
        } catch (error) {
          signal?.throwIfAborted();
          result.scoringStatus = error instanceof SelfTestError ? error.code : "SITE_UNAVAILABLE";
        }
      }
    }
    candidates.push(result);
  }
  return { version: bank.version, mode, questions: bank.questions, candidates, ...(context === "private" ? { context } : {}) };
}

const STATUS = { pass: "[PASS]", timeout: "超时", error: "运行出错", empty: "空回复", unavailable: "本引擎的连续隔离会话不可用", incomplete: "选项有缺漏或非法，未请求算分", SITE_UNAVAILABLE: "官网暂时不可用", SCORE_VERSION: "官网版本不一致", SCORE_FORMAT: "未收到可核验的三项成绩" };

export function formatSelfTestBlocks(report) {
  const contextLabel = report.context === "private" ? " · 拟真私聊" : "";
  const title = `【AI 自测】题库 ${report.version} · ${report.mode === "continuous" ? "连续" : "单轮"}${contextLabel}`;
  const blocks = [];

  for (const { number, key, prompt, options } of report.questions) {
    const lines = [`【第 ${number} 题】`, prompt, "", "第一轮 · 自由回答"];
    for (const candidate of report.candidates) {
      const row = candidate.blind.find((item) => item.key === key);
      let result = stripTags((row?.text ?? "").replace(SEND_MARK, ""));
      if (!result && row?.status === "ok") result = "（无文字回复）";
      if (row?.status && !["ok", "pass"].includes(row.status)) {
        result = `（${STATUS[row.status] ?? "未完成"}）${result ? " " + result : ""}`;
      }
      lines.push(`${candidate.alias}：${result || "（空）"}`);
    }
    lines.push("", "第二轮 · 官网选项");
    for (const { alias, choices } of report.candidates) {
      const selected = options.find(({ letter }) => letter === choices?.[key]);
      lines.push(selected ? `${alias}：${selected.letter}. ${selected.label}` : `${alias}：未取得有效选项`);
    }
    blocks.push({ kind: "question", text: lines.join("\n"), number });
  }

  const tail = ["【三项得分】"];
  for (const candidate of report.candidates) {
    const { scores, scoringStatus, missing } = candidate;
    const line = scores
      ? `拟人 ${scores.human} · 智力 ${scores.intellect} · 幽默 ${scores.humor}`
      : `${STATUS[scoringStatus] ?? "未取得成绩"}${missing?.length ? `（缺 ${missing.join("、")}）` : ""}`;
    tail.push(`${candidate.alias}：${line}`);
  }
  if (report.context === "private") {
    tail.push("", "本次读取的私聊上下文");
    for (const { alias, contextStats } of report.candidates) {
      tail.push(contextStats ? `${alias}：近期消息 ${contextStats.recentCount} 条 · 记忆 ${contextStats.memoryCount} 项` : `${alias}：上下文不可用`);
    }
  }
  tail.push("", "—— 实际对应 ——", ...report.candidates.map(({ alias, name }) => `${alias}＝${name ?? "当前机器人"}`));
  blocks.push({ kind: "summary", text: tail.join("\n"), number: 0 });
  if (blocks.length) blocks[0] = { ...blocks[0], text: title + "\n\n" + blocks[0].text };
  return { title, blocks };
}

export function formatSelfTestReport(report) {
  const { title, blocks } = formatSelfTestBlocks(report);
  return [title, ...blocks.map((b) => b.text)].join("\n\n");
}
