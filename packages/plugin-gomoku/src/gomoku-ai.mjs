import {
  analyzePosition,
  assessMove,
  difficultyMeta,
  DIFFICULTY_PROFILES as GOMOKU_DIFFICULTIES,
  normalizeDifficulty,
  point,
  sideCode,
  solveVcf,
  textBoard,
} from "./gomoku-engine.mjs";
import { isRapfiAvailable, queryRapfiMove } from "./rapfi-engine.mjs";

export { GOMOKU_DIFFICULTIES, normalizeDifficulty, difficultyMeta };

const escapeRe = (s) => String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TIER_TOKEN_SRC = "(?:菜鸟|新手|宝宝|放海|青铜|最弱|入门|简单|初级|白银|放水|手下留情|普通|中等|中级|一般|标准|黄金|大师|困难|高级|高手|高难|钻石|地狱|炼狱|噩梦|修罗|无双|棋圣|全力|拉满|最强|绝杀|无敌|神级|绝世|冠军|默认难度|默认|lv\\.?\\s*[1-5]|[1-5五四三二一]档)";
const DIFF_CLAUSES = [
  new RegExp(`(?:这[局盘把]|本[局盘]|当前|下一?[局盘]|这把)?(?:你|你的|我方)?(?:的)?(?:难度|等级|档位|棋力|段位|强度|级别)\\s*(?:调成|调到|调回|设为|设定为|改成|改为|换为|为|是|:|：|\\s)+(${TIER_TOKEN_SRC})(?:难度|等级|档位|级别|模式)?`, "i"),
  new RegExp(`(?:调回|恢复|切回|重置)\\s*(?:为|成|到)?\\s*(${TIER_TOKEN_SRC})(?:难度|等级|档位|模式)?`, "i"),
  new RegExp(`(?:这[局盘把]|本[局盘])(?:你是|你当|你用|你按|按|用|走|是)\\s*(${TIER_TOKEN_SRC})(?:难度|等级|模式)?`, "i"),
  new RegExp(`(?:调成|调到|切成|切到|换成|改为|设为)\\s*(${TIER_TOKEN_SRC})(?:难度|等级|档位|模式)`, "i"),
  new RegExp(`(${TIER_TOKEN_SRC})(?:难度|等级|级别|模式)(?:的)?(?=\\s*(?:五子棋|棋局|来下|下棋|开局))`, "i"),
];

export function parseDifficultyCommand(rawText) {
  const s = String(rawText ?? "").replace(/(?:^|\s)@[^\s]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s || s.length > 120) return null;
  for (const re of DIFF_CLAUSES) {
    const m = re.exec(s);
    if (!m) continue;
    const difficulty = normalizeDifficulty(m[1]);
    const meta = difficultyMeta(difficulty);
    const before = s.slice(0, m.index).replace(/[,，、\s]+$/g, "");
    const after = s.slice(m.index + m[0].length).replace(/^[,，、\s]+/g, "");
    const rest = [before, after].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
    return { difficulty, label: meta.label, shortLabel: meta.shortLabel, rest };
  }
  return null;
}

let customModelSpecs = {};
export function configureGomokuModelSpec(specs) {
  customModelSpecs = specs && typeof specs === "object" ? { ...specs } : {};
}

export function gomokuModelSpec(engineKind, overrideSpecs = customModelSpecs) {
  const eng = String(engineKind ?? "").toLowerCase();
  const hit = overrideSpecs?.[eng] ?? null;
  if (hit && typeof hit === "object") {
    return { mode: "deep", modelOverride: hit.model ?? null, effortOverride: hit.effort ?? "high" };
  }
  return { mode: "deep", modelOverride: null, effortOverride: "high" };
}

export function resolveMatchTurnSpec(engineKind, activeMatch = null) {
  const spec = gomokuModelSpec(engineKind);
  const diff = normalizeDifficulty(activeMatch?.difficulty);
  const custom = activeMatch?.customModel;
  const diffEffort = (diff === "rookie" || diff === "easy")
    ? "low"
    : diff === "normal"
      ? "medium"
      : (spec.effortOverride || "high");
  return {
    mode: "deep",
    modelOverride: custom?.model ?? spec.modelOverride ?? null,
    effortOverride: custom?.effort ?? diffEffort,
  };
}

export const DEFAULT_GOMOKU_POOL = {
  openHumanBlack: ["棋盘摆好啦，{opp}执黑先走，直接报像 H8 这样的坐标就行"],
  openExternalBlack: ["收到，我亲自上阵跟你下这局。{opp}执黑先行，直接回复 A1~O15 坐标（如 H8）即可"],
  openBotBlack: ["开局啦，我执黑先走"],
  earlyMoves: ["先落这步开局，轮到你了", "这一手先占住节奏，请走下一步"],
  midMoves: ["我走这一步，轮到你了", "落子完毕，请下下一步", "看看这一步你怎么应"],
  attackMoves: ["我往前进一手，请留意接招", "这一步稍微加点压力，看你怎么防"],
  criticalMoves: ["这里得先守一手", "这步必须稳住"],
  winLines: ["对局结束，多谢指教", "这一局我先收下了，承让～"],
  reactLines: ["收到这步棋，我来想想应招…", "好，我看一下这一手"],
};

export const GOMOKU_PERSONA_POOLS = {
  default: DEFAULT_GOMOKU_POOL,
};

export function configureGomokuPersonaPools(pools) {
  if (!pools || typeof pools !== "object") return;
  for (const [k, v] of Object.entries(pools)) {
    if (v && typeof v === "object") GOMOKU_PERSONA_POOLS[k] = { ...DEFAULT_GOMOKU_POOL, ...v };
  }
}

export const poolOf = (name) => GOMOKU_PERSONA_POOLS[name] ?? DEFAULT_GOMOKU_POOL;

export function pickVariedLine(pool, recentLines = [], rnd = Math.random, vars = {}) {
  const arr = Array.isArray(pool) ? pool : pool ? [pool] : [];
  if (!arr.length) return "";
  const seen = new Set(Array.isArray(recentLines) ? recentLines : []);
  const fresh = arr.filter((line) => !seen.has(line));
  const candidates = fresh.length ? fresh : arr;
  const idx = Math.floor(((rnd?.() ?? 0) % 1) * candidates.length);
  let chosen = candidates[Math.max(0, Math.min(candidates.length - 1, idx))];
  for (const [k, v] of Object.entries(vars)) chosen = chosen.replaceAll(`{${k}}`, v || "你");
  return chosen;
}

export function rememberRemark(match, text, max = 8) {
  const s = String(text ?? "").trim();
  if (!s) return;
  if (!Array.isArray(match.recentRemarks)) match.recentRemarks = [];
  match.recentRemarks.push(s);
  if (match.recentRemarks.length > max) match.recentRemarks.splice(0, match.recentRemarks.length - max);
}

export function linearizeEventText(segments, fallbackText = "") {
  if (!Array.isArray(segments)) return String(fallbackText ?? "").trim();
  let out = "";
  for (const seg of segments) {
    if (seg?.type === "text") out += seg.data?.text ?? "";
    else if (seg?.type === "at" && seg.data?.qq != null) out += ` @${String(seg.data.qq)} `;
  }
  return out.replace(/\s+/g, " ").trim() || String(fallbackText ?? "").trim();
}

export function resolveSeatPreference({
  text = "",
  arg = "",
  segments = null,
  otherUin = "",
  otherName = "",
  botUin = "",
  botName = "",
  botAliases = [],
  bot2Uin = "",
  bot2Name = "",
  bot2Aliases = [],
} = {}) {
  const rawArg = String(arg ?? "").trim();
  const body = linearizeEventText(segments, text);
  const s = `${rawArg} ${body}`.trim();
  const selfAliases = [botUin ? `@${botUin}` : "", botName, ...botAliases, "AI", "人工智能", "机器人", "你"].filter(Boolean).map(escapeRe);
  const selfGroup = `(?:${selfAliases.join("|")})`;

  if (bot2Name || bot2Uin) {
    const b2Aliases = [bot2Uin ? `@${bot2Uin}` : "", bot2Name, ...bot2Aliases].filter(Boolean).map(escapeRe);
    const b2Group = `(?:${b2Aliases.join("|")})`;
    const b2Black = new RegExp(`(?:${b2Group}\\s*(?:执黑|拿黑|走黑|黑棋|黑子|黑方|先走|先行|先手|先下)|(?:^|[\\s，,。！!@])${b2Group}黑(?:$|[\\s，,。！!~～]))`, "i");
    const b1White = new RegExp(`(?:${selfGroup}\\s*(?:执白|拿白|走白|白棋|白子|白方|后手|后走)|(?:^|[\\s，,。！!@])${selfGroup}白(?:$|[\\s，,。！!~～]))`, "i");
    if (b2Black.test(s) || b1White.test(s)) return { blackSide: "bot2" };
    return { blackSide: "bot1" };
  }

  if (/^(?:白|执白|我白|我执白|AI黑|AI执黑|你黑|你执黑)$/i.test(rawArg)) return { blackSide: "bot" };
  if (/^(?:黑|执黑|我黑|我执黑|你白|你执白|AI白|AI执白)$/i.test(rawArg)) return { blackSide: "person" };

  const oppWords = ["我", "本人", "俺", "他", "她", "它", "对面", "对方", ...(otherUin ? [`@${otherUin}`] : []), ...(otherName ? [otherName] : [])].map(escapeRe);
  const oppGroup = `(?:${oppWords.join("|")})`;

  const personBlackRe = new RegExp(`(?:${oppGroup}\\s*(?:执黑|拿黑|走黑|黑棋|黑子|黑方|先走|先行|先手|先下)|(?:^|[\\s，,。！!@])${oppGroup}黑(?:$|[\\s，,。！!~～]))`, "i");
  const botWhiteRe = new RegExp(`(?:${selfGroup}\\s*(?:执白|拿白|走白|白棋|白子|白方|后手|后走)|(?:^|[\\s，,。！!@])${selfGroup}白(?:$|[\\s，,。！!~～]))`, "i");
  const botBlackRe = new RegExp(`(?:${selfGroup}\\s*(?:执黑|拿黑|走黑|黑棋|黑子|黑方|先走|先行|先手|先下)|(?:^|[\\s，,。！!@])${selfGroup}黑(?:$|[\\s，,。！!~～]))`, "i");
  const personWhiteRe = new RegExp(`(?:${oppGroup}\\s*(?:执白|拿白|走白|白棋|白子|白方|后手|后走)|(?:^|[\\s，,。！!@])${oppGroup}白(?:$|[\\s，,。！!~～]))`, "i");

  if (personBlackRe.test(s) || botWhiteRe.test(s)) return { blackSide: "person" };
  if (botBlackRe.test(s) || personWhiteRe.test(s)) return { blackSide: "bot" };

  const oppConnRe = new RegExp(`(?:和|跟|陪|与|找|同)\\s*(?:${oppGroup})`, "i");
  const connMatch = oppConnRe.exec(s);
  if (connMatch) {
    const prefix = s.slice(0, connMatch.index);
    if (/(?:执黑|拿黑|走黑|黑棋|黑子|黑方|先走|先行|先手|先下)/.test(prefix) && !personBlackRe.test(prefix)) return { blackSide: "bot" };
    if (/(?:执白|拿白|走白|白棋|白子|白方|后手|后走)/.test(prefix) && !personWhiteRe.test(prefix)) return { blackSide: "person" };
  }
  return { blackSide: "person" };
}

export function formatActiveMatchPrompt(match, { selfId = "", botName = "", speakerUin = "", speakerName = "", otherMatches = [] } = {}) {
  const me = String(selfId ?? "");
  const uid = String(speakerUin ?? "");
  const sections = [];

  if (match && !match.ended) {
    const seatDesc = (s, label) => {
      if (!s) return `${label}：虚位待入座`;
      const isMe = me && String(s.uin) === me;
      const role = s.bot ? (isMe ? "你" : "伙伴AI") : (s.external ? "外部AI" : "棋友");
      return `${label}：${s.name || s.uin || role}（${role}）`;
    };
    const turnLabel = match.paused ? "已暂停" : `轮到${match.turn === "black" ? "黑方" : "白方"}（${match.seats?.[match.turn]?.name || (match.turn === "black" ? "黑方" : "白方")}）落子`;
    const recentMoves = (match.moves ?? []).slice(-6).map((m, idx, arr) => {
      const ply = (match.moves.length - arr.length) + idx + 1;
      return `${ply}.${m.side === "black" ? "黑" : "白"}${m.coord}`;
    }).join(" ");

    let speakerRole = "群内旁观群友";
    if (uid && match.seats?.black?.uin === uid) speakerRole = `黑方在座棋手（${match.seats.black.name || speakerName || uid}）`;
    else if (uid && match.seats?.white?.uin === uid) speakerRole = `白方在座棋手（${match.seats.white.name || speakerName || uid}）`;
    else if (uid && match.starter?.uin === uid) speakerRole = "本局场外发起人（并非场上下棋者，请勿对TA催报坐标）";

    const diffLabel = difficultyMeta(match.difficulty).label;

    sections.push([
      "【当前五子棋对局状态】",
      `- ${seatDesc(match.seats?.black, "黑方(X)")} vs ${seatDesc(match.seats?.white, "白方(O)")}`,
      `- 进度：已走 ${match.moves?.length ?? 0} 手｜${turnLabel}｜难度：${diffLabel}${recentMoves ? `｜近期：${recentMoves}` : ""}`,
      `- 当前发言人（${speakerName || uid || "对方"}）：${speakerRole}`,
      "- 若对方明确要求停止/终止当前棋局，口语答应并在回复末尾附带暗标 [终止五子棋]（系统会自动结束对局）。",
    ].filter(Boolean).join("\n"));
  }

  if (Array.isArray(otherMatches) && otherMatches.length) {
    const summary = otherMatches.map((m) => `${m.seats?.black?.name || "黑方"} vs ${m.seats?.white?.name || "白方"}（第${m.moves?.length ?? 0}手）`).join("；");
    sections.push(`【群内其他正在进行的五子棋】${summary}（由其他伙伴负责，不要插手催坐标）。`);
  }

  return sections.join("\n\n");
}

function cleanSay(raw, maxLen = 42) {
  let s = String(raw ?? "").replace(/[\r\n]+/g, " ").replace(/^["'「『（(]+|["'」』）)]+$/g, "").trim();
  s = s.replace(/\[(?:PASS|疑似AI|终止五子棋|停止五子棋|结束五子棋|(?:表情包|sticker|大表情|超级表情|bigface|贴表情|稍等|等|唱歌|哼歌|心情|file|贴图|语音文件)\s*[:：]?[^\]]*)\]/gi, "").trim();
  s = s.replace(/[。]+$/, "").replace(/\s{2,}/g, " ").trim();
  return s.slice(0, maxLen);
}

export function stripThinkBlocks(rawText) {
  let s = String(rawText ?? "");
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, " ");
  const openIdx = s.search(/<think>/i);
  if (openIdx >= 0) {
    const tail = s.slice(openIdx);
    const jsonAfter = tail.match(/\{[\s\S]*"(?:coord|move|pos)"[\s\S]*?\}/);
    s = s.slice(0, openIdx) + (jsonAfter ? `\n${jsonAfter[0]}` : "");
  }
  return s.trim();
}

export function parseModelMoveResponse(rawText, board) {
  const raw = stripThinkBlocks(rawText);
  if (!raw) return { coord: null, say: "" };
  let parsedCoord = "", parsedSay = "";

  const tryJson = (txt) => {
    try {
      const obj = JSON.parse(txt);
      if (obj && typeof obj === "object") {
        parsedCoord = String(obj.coord ?? obj.move ?? obj.pos ?? "").trim().toUpperCase();
        parsedSay = String(obj.say ?? obj.line ?? obj.remark ?? obj.speech ?? "").trim();
        return true;
      }
    } catch {}
    return false;
  };

  if (!tryJson(raw)) {
    const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) tryJson(fenced[1].trim());
  }
  if (!parsedCoord) {
    const brace = raw.match(/\{[\s\S]*?\}/);
    if (brace) tryJson(brace[0]);
  }
  if (!parsedCoord) {
    const cm = raw.match(/(?:coord|move|落子|坐标|我走|选)[:："\s=]*([A-Oa-o](?:1[0-5]|[1-9]))(?![0-9A-Za-z])/i)
      ?? raw.match(/\b([A-Oa-o](?:1[0-5]|[1-9]))\b/i);
    if (cm) parsedCoord = cm[1].toUpperCase();
  }
  if (!parsedSay) {
    const sm = raw.match(/(?:say|台词|说话|口白)[:："\s=]*([^\n}]+)/i);
    if (sm) parsedSay = sm[1];
  }

  const idx = point(parsedCoord);
  const legal = idx >= 0 && board && !board[idx] ? parsedCoord : null;
  return { coord: legal, say: cleanSay(parsedSay) };
}

function buildDeepHintBlock(analysis, diffId) {
  if (!analysis || diffId === "rookie") {
    return "【本局难度：Lv.1 菜鸟】轻松下在棋子附近即可，保持随意自然的语气。";
  }
  if (diffId === "easy") {
    return "【本局难度：Lv.2 入门】只防特别明显的连四，保持轻松互动。";
  }
  const lines = [`【盘面战术辅助（当前难度：${analysis.profile?.label || diffId}）】`];
  if (analysis.winMoves?.length) lines.push(`· ★ 你有一步直接连五胜招：${analysis.winMoves.join(" / ")}`);
  if (analysis.oppWinMoves?.length) lines.push(`· ▲ 对方下一步直接连五危险点：${analysis.oppWinMoves.join(" / ")}`);
  if (analysis.vcfMove) lines.push(`· ★ 连续冲四算杀(VCF)路线：首手 ${analysis.vcfMove}`);
  if (analysis.criticalBlocks?.length && !analysis.oppWinMoves?.length) {
    lines.push(`· ▲ 关键防守点：${analysis.criticalBlocks.join(" / ")}`);
  }
  if (analysis.topCandidates?.length) {
    lines.push("· 候选着法：");
    for (const c of analysis.topCandidates.slice(0, 4)) {
      const pvText = Array.isArray(c.pv) && c.pv.length > 1 ? ` ｜主变 ${c.pv.join(" → ")}` : "";
      lines.push(`  - ${c.coord}（${c.tag}${pvText}）`);
    }
  }
  return lines.join("\n");
}

function applyTacticalGuardrail(coord, board, side, analysis, diffId) {
  if (!coord || diffId === "rookie" || diffId === "easy") return coord;
  if (analysis.winMoves?.length && !analysis.winMoves.includes(coord)) return analysis.winMoves[0];
  if (analysis.oppWinMoves?.length && !analysis.oppWinMoves.includes(coord)) return analysis.oppWinMoves[0];
  if (diffId === "normal") return coord;
  if (analysis.vcfMove && !analysis.vcfLine?.slice(0, 1).includes(coord) && analysis.vcfMove !== coord) {
    return analysis.vcfMove;
  }
  if (analysis.criticalBlocks?.length && !analysis.criticalBlocks.includes(coord)) {
    return analysis.criticalBlocks[0];
  }
  if (diffId === "hell" && analysis.bestMove && analysis.bestMove !== coord) {
    const topSet = new Set((analysis.topCandidates ?? []).slice(0, 3).map((c) => c.coord));
    if (!topSet.has(coord)) {
      const idx = point(coord);
      if (idx >= 0 && !board[idx]) {
        const opp = 3 - sideCode(side);
        const testCopy = new Uint8Array(board);
        testCopy[idx] = sideCode(side);
        if (solveVcf(testCopy, opp, 8, performance.now() + 25)) return analysis.bestMove;
      }
    }
  }
  return coord;
}

function buildRapfiHintBlock(lockedCoord, rapfiRes, board, side, diffLabel) {
  const info = assessMove(board, lockedCoord, side);
  const posture = info?.attack >= 1_000_000 ? "五连直接绝杀获胜"
    : info?.attack >= 14_000 ? "强力做杀抢攻"
    : info?.defense >= 14_000 ? "关键先手堵杀"
    : info?.attack >= 3_500 ? "顺势压迫连攻"
    : "全局稳健控盘";
  const depthStr = rapfiRes?.depthText ? `（Rapfi 搜索深度 ${rapfiRes.depthText}）` : "";
  return [
    `【本局难度：${diffLabel} · Rapfi 引擎已锁定候选点】`,
    `· 推荐落子位置：${lockedCoord}（${posture}${depthStr}）`,
    `· 请结合该局面构思一句简短自然的台词，并在 JSON 中保持 "coord":"${lockedCoord}"。`,
  ].join("\n");
}

export async function thinkGomokuMove({ runner, engineKind, botName, match, board, side, signal, timeoutMs } = {}) {
  if (!runner?.run || !board) return { coord: null, say: "", fromModel: false };
  const diffId = normalizeDifficulty(match?.difficulty);
  const effTimeoutMs = Number.isFinite(Number(timeoutMs))
    ? Number(timeoutMs)
    : (diffId === "master" || diffId === "hell" ? 90_000 : diffId === "normal" ? 65_000 : 45_000);
  const spec = resolveMatchTurnSpec(engineKind, match);
  const oppSeat = match.seats?.[side === "black" ? "white" : "black"];
  const oppName = oppSeat?.name || (side === "black" ? "白方" : "黑方");
  const ply = match.moves?.length ?? 0;
  const lastCoord = match.moves?.at(-1)?.coord || null;
  const history = (match.moves ?? []).map((m, idx) => `${idx + 1}.${m.side === "black" ? "黑" : "白"}${m.coord}`).join(" ");
  const occupied = (match.moves ?? []).map((m) => m.coord).join(", ");
  const usedRemarks = (match.recentRemarks ?? []).slice(-6);
  const analysis = analyzePosition(board, side, {
    difficulty: diffId,
    budgetMs: match?.engineBudgetMs ?? (ply === 0 ? 15 : (diffId === "hell" && isRapfiAvailable() ? 180 : undefined)),
  });

  let rapfiRes = null;
  let lockedCoord = null;
  if (diffId === "hell" && match?.useRapfi !== false && isRapfiAvailable()) {
    rapfiRes = await queryRapfiMove({
      board, side, timeoutMs: Math.min(2_500, Number(match?.rapfiBudgetMs || 2_200)),
    }).catch(() => null);
    if (analysis.winMoves?.length) lockedCoord = analysis.winMoves[0];
    else if (rapfiRes?.coord) {
      lockedCoord = (!analysis.oppWinMoves?.length || analysis.oppWinMoves.includes(rapfiRes.coord))
        ? rapfiRes.coord
        : analysis.oppWinMoves[0];
    }
  }

  const hintBlock = lockedCoord
    ? buildRapfiHintBlock(lockedCoord, rapfiRes, board, side, analysis.profile?.label || diffId)
    : buildDeepHintBlock(analysis, diffId);
  const thinkInstruction = lockedCoord
    ? `请另起一行严格只输出 JSON：{"coord":"${lockedCoord}","say":"你的台词"}`
    : "请认真推演棋路后，严格只输出一行 JSON：{\"coord\":\"H8\",\"say\":\"你的台词\"}";

  const prompt = [
    `你是「${botName || "AI 棋手"}」，正在 QQ 里下 15×15 五子棋（难度：${analysis.profile?.label || diffId}）。`,
    `你执${side === "black" ? "黑子(X)" : "白子(O)"}，对手是「${oppName}」，当前是第 ${ply + 1} 手。`,
    history ? `已走棋谱：${history}` : "当前是第 1 手开局空盘（列 A~O，行 15~1，H8 为天元）。",
    occupied ? `已占坐标（严禁重复落这些格）：${occupied}` : "",
    textBoard(board, lastCoord),
    hintBlock,
    usedRemarks.length ? `近期说过的台词（避免重复）：\n- ${usedRemarks.join("\n- ")}` : "",
    thinkInstruction,
  ].filter(Boolean).join("\n\n");

  try {
    const modelWaitMs = lockedCoord ? Math.min(effTimeoutMs, 20_000) : effTimeoutMs;
    const runSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(modelWaitMs)]) : AbortSignal.timeout(modelWaitMs);
    const res = await runner.run({
      ...(match?.modelSessionId ? { sessionId: match.modelSessionId } : {}),
      grant: { preset: "none" },
      tier: "chat_only",
      scope: match.scope,
      prompt,
      modelOverride: spec.modelOverride,
      effortOverride: match?.customModel?.effort ? spec.effortOverride : (lockedCoord ? "low" : spec.effortOverride),
      timeoutMs: effTimeoutMs,
      signal: runSignal,
    });
    const parsed = parseModelMoveResponse(res?.finalText, board);
    const finalCoord = lockedCoord
      ? lockedCoord
      : (parsed.coord ? applyTacticalGuardrail(parsed.coord, board, side, analysis, diffId) : null);
    const sessionId = res?.sessionId ?? match?.modelSessionId ?? null;
    return { coord: finalCoord, say: parsed.say, fromModel: Boolean(finalCoord), sessionId };
  } catch {
    if (lockedCoord) return { coord: lockedCoord, say: "", fromModel: true, sessionId: match?.modelSessionId ?? null };
    return { coord: null, say: "", fromModel: false, sessionId: match?.modelSessionId ?? null };
  }
}

const DEFAULT_COOLDOWN = {
  nag1: ["刚下完上一局，让我喘口气歇两分钟再来", "手刚收回来，稍等片刻再开一盘吧"],
  nag2: ["怎么催得这么紧呀，再稍微等我一小会儿嘛", "脑子还没从上一局缓过来呢"],
  soften: ["行吧拿你没办法，再破例陪你杀这一盘", "好吧好吧，来摆盘吧！"],
};

export async function generateCooldownSpeech({ runner, botName = "", opponentName = "", userText = "", remainSec = 60, nagCount = 1, softened = false, sessionId = null, signal } = {}) {
  const fallbackArr = softened ? DEFAULT_COOLDOWN.soften : (nagCount >= 2 ? DEFAULT_COOLDOWN.nag2 : DEFAULT_COOLDOWN.nag1);
  const fallback = fallbackArr[Math.floor(Math.random() * fallbackArr.length)];
  if (!runner?.run) return fallback;

  const mins = Math.max(1, Math.ceil(Number(remainSec || 60) / 60));
  const stageHint = softened
    ? `对方已经反复请求第 ${nagCount} 次，你决定松口答应现在再开一局五子棋。`
    : `你刚结束上一盘，还有约 ${mins} 分钟休息时间，用自然口语婉拒对方稍等片刻。`;
  const prompt = [
    `你是${botName || "棋手"}，「${opponentName || "棋友"}」正催着和你下五子棋（原话：${String(userText || "开局").slice(0, 60)}）。`,
    stageHint,
    "要求：口语直接回复 1 句话（10~36字），句末不打句号，不要提及“冷却/系统/规则”。",
  ].join("\n");

  try {
    const runSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(12_000)]) : AbortSignal.timeout(12_000);
    const res = await runner.run({
      ...(sessionId ? { sessionId } : {}),
      grant: { preset: "none" },
      tier: "chat_only",
      scope: "gomoku-cooldown",
      prompt,
      effortOverride: "low",
      timeoutMs: 12_000,
      signal: runSignal,
    });
    const cleaned = cleanSay(res?.finalText, 64);
    if (cleaned && !/^(?:pass|\[pass\])$/i.test(cleaned)) return cleaned;
  } catch {}
  return fallback;
}
