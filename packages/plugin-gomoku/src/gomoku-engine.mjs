import { deflateSync } from "node:zlib";
import { performance } from "node:perf_hooks";

export const SIZE = 15;
const CELLS = SIZE * SIZE;
export const COLS = "ABCDEFGHIJKLMNO";
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];
const WIN = 1_000_000;
const INF = 10_000_000;
const MAX_TT = 65_536;

const inside = (x, y) => x >= 0 && x < SIZE && y >= 0 && y < SIZE;
const at = (x, y) => y * SIZE + x;
export const sideCode = (side) => side === "black" || side === 1 ? 1 : side === "white" || side === 2 ? 2 : 0;
export const sideName = (side) => sideCode(side) === 1 ? "black" : "white";
export const otherSide = (side) => sideName(3 - sideCode(side));

export const DIFFICULTY_PROFILES = {
  rookie: { id: "rookie", level: 1, label: "Lv.1 菜鸟", shortLabel: "菜鸟", depth: 1, width: 5, vcfDepth: 0, budgetMs: 30, blunderProb: 0.45 },
  easy: { id: "easy", level: 2, label: "Lv.2 入门", shortLabel: "入门", depth: 2, width: 7, vcfDepth: 0, budgetMs: 60, blunderProb: 0.22 },
  normal: { id: "normal", level: 3, label: "Lv.3 普通", shortLabel: "普通", depth: 4, width: 9, vcfDepth: 4, budgetMs: 280, blunderProb: 0 },
  master: { id: "master", level: 4, label: "Lv.4 大师", shortLabel: "大师", depth: 6, width: 11, vcfDepth: 10, budgetMs: 900, blunderProb: 0 },
  hell: { id: "hell", level: 5, label: "Lv.5 地狱", shortLabel: "地狱", depth: 8, width: 12, vcfDepth: 14, budgetMs: 2_200, blunderProb: 0 },
};

export function normalizeDifficulty(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return "hell";
  if (s === "rookie" || /菜鸟|新手|宝宝|放海|青铜|最弱|lv\.?\s*1|^[1一]档?$/.test(s)) return "rookie";
  if (s === "easy" || /入门|简单|初级|白银|放水|手下留情|lv\.?\s*2|^[2二]档?$/.test(s)) return "easy";
  if (s === "normal" || /普通|中等|中级|一般|标准|黄金|lv\.?\s*3|^[3三]档?$/.test(s)) return "normal";
  if (s === "master" || /大师|困难|高级|高手|高难|钻石|lv\.?\s*4|^[4四]档?$/.test(s)) return "master";
  if (s === "hell" || /地狱|炼狱|噩梦|修罗|无双|棋圣|全力|拉满|最强|绝杀|无敌|神级|绝世|冠军|rapfi|默认|lv\.?\s*5|^[5五]档?$/.test(s)) return "hell";
  return "hell";
}

export function difficultyMeta(raw) {
  return DIFFICULTY_PROFILES[normalizeDifficulty(raw)] ?? DIFFICULTY_PROFILES.hell;
}

// 53-bit exact Zobrist hash table for deterministic transposition caching
const Z_LO = new Uint32Array(CELLS * 3);
const Z_HI = new Uint32Array(CELLS * 3);
{
  let s = 0x9e3779b9;
  const next32 = () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
  for (let i = 0; i < CELLS * 3; i++) {
    Z_LO[i] = next32();
    Z_HI[i] = next32() & 0x1fffff;
  }
}

function boardHash(board, toMove) {
  let lo = Z_LO[toMove] >>> 0;
  let hi = Z_HI[toMove] & 0x1fffff;
  for (let i = 0; i < CELLS; i++) {
    const c = board[i];
    if (c) {
      const k = i * 3 + c;
      lo = (lo ^ Z_LO[k]) >>> 0;
      hi = (hi ^ Z_HI[k]) & 0x1fffff;
    }
  }
  return { lo, hi };
}

const ttKey = (lo, hi) => hi * 0x100000000 + (lo >>> 0);

export function point(coord) {
  if (typeof coord !== "string" || !/^[A-O](?:1[0-5]|[1-9])$/i.test(coord)) return -1;
  return at(COLS.indexOf(coord[0].toUpperCase()), SIZE - Number(coord.slice(1)));
}

export function coordOf(i) {
  return Number.isInteger(i) && i >= 0 && i < CELLS ? `${COLS[i % SIZE]}${SIZE - Math.floor(i / SIZE)}` : null;
}

export const emptyBoard = () => new Uint8Array(CELLS);

export function lineAt(board, i) {
  const side = board[i];
  if (!side) return [];
  const x = i % SIZE, y = Math.floor(i / SIZE);
  for (const [dx, dy] of DIRS) {
    const before = [], after = [];
    for (let s = 1; inside(x - dx * s, y - dy * s) && board[at(x - dx * s, y - dy * s)] === side; s++) before.push(at(x - dx * s, y - dy * s));
    for (let s = 1; inside(x + dx * s, y + dy * s) && board[at(x + dx * s, y + dy * s)] === side; s++) after.push(at(x + dx * s, y + dy * s));
    if (before.length + after.length >= 4) return [...before.reverse(), i, ...after].map(coordOf);
  }
  return [];
}

export function resultOf(board, last = null) {
  const cands = last != null ? [typeof last === "string" ? point(last) : last] : board.keys();
  for (const i of cands) {
    const line = lineAt(board, i);
    if (line.length) return { result: sideName(board[i]), line };
  }
  return { result: board.includes(0) ? null : "draw", line: [] };
}

export function boardFromMoves(moves = []) {
  const board = emptyBoard();
  for (let n = 0; n < moves.length; n++) {
    const move = moves[n];
    const i = point(typeof move === "string" ? move : move?.coord);
    const side = sideCode(move?.side ?? (n % 2 + 1));
    if (i < 0 || board[i] || !side) throw new Error("invalid gomoku position");
    board[i] = side;
  }
  return board;
}

function makesFive(board, i, side) {
  const x = i % SIZE, y = Math.floor(i / SIZE);
  for (const [dx, dy] of DIRS) {
    let cnt = 1;
    for (let s = 1; s <= 4 && inside(x - dx * s, y - dy * s) && board[at(x - dx * s, y - dy * s)] === side; s++) cnt++;
    for (let s = 1; s <= 4 && inside(x + dx * s, y + dy * s) && board[at(x + dx * s, y + dy * s)] === side; s++) cnt++;
    if (cnt >= 5) return true;
  }
  return false;
}

function threatSquaresOf(board, i, side) {
  const x = i % SIZE, y = Math.floor(i / SIZE);
  const threats = new Set();
  for (const [dx, dy] of DIRS) {
    for (let start = -4; start <= 0; start++) {
      let own = 0, empties = 0, emptyPos = -1, blocked = false;
      for (let k = 0; k < 5; k++) {
        const xx = x + dx * (start + k), yy = y + dy * (start + k);
        if (!inside(xx, yy)) { blocked = true; break; }
        const p = at(xx, yy);
        const cell = p === i ? side : board[p];
        if (cell === side) own++;
        else if (cell === 0) { empties++; emptyPos = p; }
        else { blocked = true; break; }
      }
      if (!blocked && own === 4 && empties === 1 && emptyPos >= 0) threats.add(emptyPos);
    }
  }
  return [...threats];
}

function evaluateCell(board, i, side) {
  const x = i % SIZE, y = Math.floor(i / SIZE);
  let openFours = 0, rushFours = 0, openThrees = 0, sleepThrees = 0, openTwos = 0, sleepTwos = 0;
  for (const [dx, dy] of DIRS) {
    let seq = "";
    for (let n = -4; n <= 4; n++) {
      const xx = x + dx * n, yy = y + dy * n;
      const cell = inside(xx, yy) ? board[at(xx, yy)] : -1;
      seq += n === 0 || cell === side ? "x" : cell === 0 ? "." : "#";
    }
    if (seq.includes("xxxxx")) {
      return { score: WIN, openFours: 1, rushFours: 1, openThrees: 0, label: "五连必胜" };
    }
    if (seq.includes(".xxxx.")) {
      openFours++;
      continue;
    }
    // Check 4-stone windows along this direction
    const winEmpties = new Set();
    let best = 0;
    let sleep3 = false;
    let twoCount = 0;
    for (let w = 0; w <= 4; w++) {
      const p = seq.slice(w, w + 5);
      if (p.includes("#")) continue;
      let xs = 0, eIdx = -1;
      for (let k = 0; k < 5; k++) {
        if (p[k] === "x") xs++;
        else eIdx = w + k;
      }
      if (xs === 4 && eIdx >= 0) winEmpties.add(eIdx);
      else if (xs === 3) sleep3 = true;
      else if (xs === 2) twoCount++;
      if (xs > best) best = xs;
    }
    if (winEmpties.size >= 2) {
      openFours++;
    } else if (winEmpties.size === 1) {
      rushFours++;
    } else if (/(?:\.\.xxx\.|\.xxx\.\.|\.xx\.x\.|\.x\.xx\.)/.test(seq)) {
      openThrees++;
    } else if (sleep3) {
      sleepThrees++;
    } else if (twoCount >= 2 && best === 2) {
      openTwos++;
    } else if (best === 2) {
      sleepTwos++;
    }
  }
  const centerBonus = 7 - Math.max(Math.abs(x - 7), Math.abs(y - 7));
  let score = centerBonus;
  let label = "稳步布阵";
  if (openFours >= 1) { score += 120_000 * openFours; label = "活四绝杀"; }
  if (rushFours >= 2) { score += 110_000; label = "双冲四绝杀"; }
  else if (rushFours === 1 && openThrees >= 1) { score += 95_000; label = "冲四活三胜"; }
  else if (rushFours === 1) { score += 14_000; label = "先手冲四"; }
  if (openThrees >= 2) { score += 42_000; if (!rushFours && !openFours) label = "双活三杀"; }
  else if (openThrees === 1) { score += 3_500; if (!rushFours && !openFours) label = "成活三抢攻"; }
  score += sleepThrees * 240 + openTwos * 140 + sleepTwos * 28;
  return { score, openFours, rushFours, openThrees, label };
}

function patterns(board, i, side) {
  return evaluateCell(board, i, side).score;
}

export function assessMove(board, coord, side) {
  const i = point(coord), code = sideCode(side);
  if (i < 0 || !code || board[i]) return null;
  const attack = patterns(board, i, code), defense = patterns(board, i, 3 - code);
  return { attack, defense, critical: attack >= 9_000 || defense >= 9_000 };
}

function activeNeighborhood(board, radius = 2) {
  const seen = new Uint8Array(CELLS);
  const out = [];
  for (let i = 0; i < CELLS; i++) {
    if (!board[i]) continue;
    const x = i % SIZE, y = Math.floor(i / SIZE);
    for (let dx = -radius; dx <= radius; dx++) {
      const xx = x + dx;
      if (xx < 0 || xx >= SIZE) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= SIZE) continue;
        const p = at(xx, yy);
        if (!board[p] && !seen[p]) { seen[p] = 1; out.push(p); }
      }
    }
  }
  return out;
}

function candidates(board, side, limit, random = () => 0) {
  const opp = 3 - side;
  const near = activeNeighborhood(board, 2);
  if (!near.length) return [{ i: at(7, 7), a: 10, b: 10, rank: 10, aInfo: { label: "天元起手" }, bInfo: { label: "" } }];
  const choices = [];
  for (let k = 0; k < near.length; k++) {
    const i = near[k];
    const aInfo = evaluateCell(board, i, side);
    const bInfo = evaluateCell(board, i, opp);
    const a = aInfo.score, b = bInfo.score;
    const rank = a === WIN ? WIN * 4
      : b === WIN ? WIN * 3
      : Math.max(a * 1.04, b * 0.98) + Math.min(a, b) * 0.18 + (random ? random() * 0.4 : 0);
    choices.push({ i, a, b, rank, aInfo, bInfo });
  }
  choices.sort((x, y) => y.rank - x.rank);
  return choices.slice(0, limit);
}

/**
 * 14-ply VCF (Victory by Continuous Fours) solver.
 * Checks if `attacker` can force a 5-in-a-row win solely via continuous fours / double-threats.
 */
export function solveVcf(board, attacker, maxPlies = 14, deadline = performance.now() + 80) {
  const code = sideCode(attacker);
  if (!code || maxPlies <= 0) return null;
  const def = 3 - code;

  function dfs(pliesLeft) {
    if (pliesLeft <= 0 || performance.now() >= deadline) return null;
    const near = activeNeighborhood(board, 2);
    if (!near.length) return null;

    // 1) Immediate 5-in-a-row win
    for (const i of near) {
      if (makesFive(board, i, code)) return [coordOf(i)];
    }
    if (pliesLeft < 2) return null;

    // 2) If defender already has a 4-in-a-row ready to win, attacker may only survive if counter-blocking creates a four!
    const oppWins = [];
    for (const i of near) {
      if (makesFive(board, i, def)) oppWins.push(i);
    }
    if (oppWins.length >= 2) return null;

    const attackMoves = [];
    const scanPool = oppWins.length === 1 ? oppWins : near;
    for (const i of scanPool) {
      const threats = threatSquaresOf(board, i, code);
      if (threats.length > 0) attackMoves.push({ i, threats });
    }
    // Prefer open fours / double threats first, then single rush fours
    attackMoves.sort((x, y) => y.threats.length - x.threats.length);

    for (const m of attackMoves) {
      if (performance.now() >= deadline) break;
      if (m.threats.length >= 2) {
        return [coordOf(m.i), coordOf(m.threats[0])];
      }
      if (pliesLeft <= 2) continue;
      const blk = m.threats[0];
      board[m.i] = code;
      board[blk] = def;
      const defWinsAfterBlock = makesFive(board, blk, def);
      let sub = null;
      if (!defWinsAfterBlock) {
        sub = dfs(pliesLeft - 2);
      }
      board[blk] = 0;
      board[m.i] = 0;
      if (sub) return [coordOf(m.i), coordOf(blk), ...sub];
    }
    return null;
  }

  const line = dfs(maxPlies);
  return line ? { move: line[0], line } : null;
}

function staticEval(board, whoToMove) {
  const opp = 3 - whoToMove;
  const near = activeNeighborhood(board, 2);
  let myBest = 0, mySum = 0, myWins = 0, myOpen4 = 0, myFour3 = 0, myDouble3 = 0;
  let oppBest = 0, oppSum = 0, oppWins = 0, oppOpen4 = 0;
  for (let k = 0; k < near.length; k++) {
    const i = near[k];
    const mi = evaluateCell(board, i, whoToMove);
    if (mi.score === WIN) myWins++;
    if (mi.openFours > 0 || mi.rushFours >= 2) myOpen4++;
    if (mi.rushFours >= 1 && mi.openThrees >= 1) myFour3++;
    if (mi.openThrees >= 2) myDouble3++;
    if (mi.score > myBest) myBest = mi.score;
    if (mi.score >= 120) mySum += Math.min(mi.score, 20_000);

    const oi = evaluateCell(board, i, opp);
    if (oi.score === WIN) oppWins++;
    if (oi.openFours > 0 || oi.rushFours >= 2) oppOpen4++;
    if (oi.score > oppBest) oppBest = oi.score;
    if (oi.score >= 120) oppSum += Math.min(oi.score, 20_000);
  }
  if (myWins > 0) return WIN - 10;
  if (oppWins >= 2) return -(WIN - 20);
  if (oppWins === 1) {
    // Only one forced reply; penalize if opponent also holds another open four/win after block
    return -Math.min(180_000, oppSum * 0.45) + myBest * 0.25;
  }
  if (myOpen4 > 0 || myFour3 > 0) return 220_000 + myBest * 0.2;
  if (myDouble3 > 0 && oppBest < 14_000) return 65_000 + mySum * 0.2 - oppSum * 0.15;
  if (oppOpen4 > 0) return -160_000 + myBest * 0.2;
  return (myBest * 1.12 + mySum * 0.18) - (oppBest * 0.96 + oppSum * 0.18);
}

function searchRootMoves(board, code, depthLimit, width, deadline, random) {
  const tt = new Map();
  const rootCands = candidates(board, code, width, random);
  if (!rootCands.length) return [{ coord: "H8", score: 10, tag: "天元起手", pv: ["H8"] }];

  const EXACT = 0, LOWER = 1, UPPER = 2;

  function negamax(who, depth, alpha, beta, hLo, hHi, ply) {
    if (performance.now() >= deadline) return { score: 0, pv: [], aborted: true };
    const k = ttKey(hLo, hHi);
    const hit = tt.get(k);
    let ttMove = -1;
    if (hit) {
      ttMove = hit.move;
      if (hit.depth >= depth) {
        if (hit.flag === EXACT) return { score: hit.score, pv: hit.pv };
        if (hit.flag === LOWER) alpha = Math.max(alpha, hit.score);
        else if (hit.flag === UPPER) beta = Math.min(beta, hit.score);
        if (alpha >= beta) return { score: hit.score, pv: hit.pv };
      }
    }

    if (depth <= 0) {
      return { score: staticEval(board, who), pv: [] };
    }

    const opp = 3 - who;
    const rawCands = candidates(board, who, depth >= 4 ? width : Math.max(5, width - 2));
    if (!rawCands.length) return { score: 0, pv: [] };

    // Immediate 5-in-a-row win
    if (rawCands[0].a === WIN) {
      return { score: WIN - ply, pv: [coordOf(rawCands[0].i)] };
    }
    // Check opponent immediate 5-in-a-row threats (forced blocks)
    const forcedBlocks = rawCands.filter((c) => c.b === WIN);
    let moveList = forcedBlocks.length ? forcedBlocks : rawCands;
    if (forcedBlocks.length >= 2) {
      return { score: -(WIN - ply - 1), pv: [coordOf(forcedBlocks[0].i)] };
    }
    if (ttMove >= 0 && !forcedBlocks.length) {
      const idx = moveList.findIndex((c) => c.i === ttMove);
      if (idx > 0) {
        const [m] = moveList.splice(idx, 1);
        moveList.unshift(m);
      }
    }

    let bestScore = -INF;
    let bestMove = moveList[0].i;
    let bestPv = [];
    const origAlpha = alpha;

    for (let mIdx = 0; mIdx < moveList.length; mIdx++) {
      const c = moveList[mIdx];
      board[c.i] = who;
      const nhLo = (hLo ^ Z_LO[c.i * 3 + who] ^ Z_LO[who] ^ Z_LO[opp]) >>> 0;
      const nhHi = (hHi ^ Z_HI[c.i * 3 + who] ^ Z_HI[who] ^ Z_HI[opp]) & 0x1fffff;
      // Slight late-move depth reduction on deeper quiet plies
      const nextDepth = forcedBlocks.length === 1 ? depth - 1 : (depth >= 5 && mIdx >= 6 && c.a < 3_500 && c.b < 3_500 ? depth - 2 : depth - 1);
      const child = negamax(opp, nextDepth, -beta, -alpha, nhLo, nhHi, ply + 1);
      board[c.i] = 0;
      if (child.aborted) return { score: 0, pv: [], aborted: true };

      const val = -child.score;
      if (val > bestScore) {
        bestScore = val;
        bestMove = c.i;
        bestPv = [coordOf(c.i), ...child.pv.slice(0, 5)];
      }
      if (val > alpha) alpha = val;
      if (alpha >= beta) break;
    }

    if (tt.size >= MAX_TT) tt.clear();
    const flag = bestScore <= origAlpha ? UPPER : (bestScore >= beta ? LOWER : EXACT);
    tt.set(k, { depth, score: bestScore, flag, move: bestMove, pv: bestPv });
    return { score: bestScore, pv: bestPv };
  }

  let bestOrder = rootCands.map((c) => ({
    i: c.i,
    coord: coordOf(c.i),
    score: Math.round(c.rank),
    tag: c.a >= c.b ? c.aInfo.label : `防守·${c.bInfo.label || "卡位"}`,
    pv: [coordOf(c.i)],
  }));

  const startH = boardHash(board, code);
  const minD = Math.min(2, depthLimit);
  for (let d = minD; d <= depthLimit; d += (d < 4 ? 1 : 2)) {
    if (performance.now() >= deadline) break;
    const roundScores = [];
    let aborted = false;
    for (const item of bestOrder) {
      if (performance.now() >= deadline) { aborted = true; break; }
      const cIdx = item.i;
      board[cIdx] = code;
      let val, pv;
      if (makesFive(board, cIdx, code)) {
        val = WIN;
        pv = [item.coord];
      } else {
        const opp = 3 - code;
        const nhLo = (startH.lo ^ Z_LO[cIdx * 3 + code] ^ Z_LO[code] ^ Z_LO[opp]) >>> 0;
        const nhHi = (startH.hi ^ Z_HI[cIdx * 3 + code] ^ Z_HI[code] ^ Z_HI[opp]) & 0x1fffff;
        const ch = negamax(opp, d - 1, -INF, INF, nhLo, nhHi, 1);
        if (ch.aborted) { board[cIdx] = 0; aborted = true; break; }
        val = -ch.score;
        pv = [item.coord, ...ch.pv.slice(0, 5)];
      }
      board[cIdx] = 0;
      roundScores.push({ ...item, score: Math.round(val), pv });
    }
    if (!aborted && roundScores.length === bestOrder.length) {
      bestOrder = roundScores.sort((a, b) => b.score - a.score);
      if (bestOrder[0].score >= WIN - 20) break;
    }
  }
  return bestOrder;
}

/**
 * 综合局面分析器：返回即时连五、必防点、VCF 算杀路线与多步迭代加深候选及 PV 主变。
 */
export function analyzePosition(board, side, { difficulty = "hell", budgetMs, random = Math.random } = {}) {
  const code = sideCode(side);
  const profile = difficultyMeta(difficulty);
  if (!code || !board || !board.includes(0)) {
    return { difficulty: profile.id, profile, bestMove: null, winMoves: [], oppWinMoves: [], vcfMove: null, vcfLine: [], criticalBlocks: [], topCandidates: [] };
  }
  if (board.every((x) => x === 0)) {
    return {
      difficulty: profile.id, profile, bestMove: "H8", winMoves: [], oppWinMoves: [],
      vcfMove: null, vcfLine: [], criticalBlocks: [],
      topCandidates: [{ coord: "H8", score: 10, tag: "天元起手", pv: ["H8"] }],
    };
  }

  const opp = 3 - code;
  const effBudget = Math.max(15, Number.isFinite(Number(budgetMs)) ? Number(budgetMs) : profile.budgetMs);
  const deadline = performance.now() + effBudget;
  const near = activeNeighborhood(board, 2);

  const winMoves = [];
  const oppWinMoves = [];
  for (const i of near) {
    if (makesFive(board, i, code)) winMoves.push(coordOf(i));
    if (makesFive(board, i, opp)) oppWinMoves.push(coordOf(i));
  }

  if (winMoves.length) {
    const top = winMoves.slice(0, 4).map((c) => ({ coord: c, score: WIN, tag: "五连绝杀", pv: [c] }));
    return { difficulty: profile.id, profile, bestMove: winMoves[0], winMoves, oppWinMoves, vcfMove: winMoves[0], vcfLine: [winMoves[0]], criticalBlocks: [], topCandidates: top };
  }

  let vcfMove = null;
  let vcfLine = [];
  if (profile.vcfDepth > 0 && !oppWinMoves.length) {
    const vcf = solveVcf(board, code, profile.vcfDepth, Math.min(deadline, performance.now() + Math.min(260, effBudget * 0.35)));
    if (vcf) {
      vcfMove = vcf.move;
      vcfLine = vcf.line;
    }
  }

  let criticalBlocks = [...oppWinMoves];
  if (!criticalBlocks.length && profile.vcfDepth >= 4 && !vcfMove) {
    const oppVcfDeadline = Math.min(deadline, performance.now() + Math.min(180, effBudget * 0.25));
    const oppThreat = solveVcf(board, opp, Math.min(10, profile.vcfDepth), oppVcfDeadline);
    if (oppThreat) {
      // Any stone along opponent's VCF or counter-four candidates should be tested
      const watchSet = new Set(oppThreat.line);
      const testSquares = near.filter((i) => {
        const c = coordOf(i);
        if (watchSet.has(c)) return true;
        return threatSquaresOf(board, i, code).length > 0;
      });
      for (const i of testSquares) {
        if (performance.now() >= deadline) break;
        board[i] = code;
        const stillLost = solveVcf(board, opp, Math.min(8, profile.vcfDepth), performance.now() + 25);
        board[i] = 0;
        if (!stillLost) criticalBlocks.push(coordOf(i));
      }
    }
  }

  let topCandidates;
  if (oppWinMoves.length === 1) {
    const only = oppWinMoves[0];
    topCandidates = [{ coord: only, score: 90_000, tag: "唯一必防冲四", pv: [only] }];
  } else {
    topCandidates = searchRootMoves(board, code, profile.depth, profile.width, deadline, random).slice(0, 5);
    if (vcfMove && !topCandidates.some((c) => c.coord === vcfMove)) {
      topCandidates.unshift({ coord: vcfMove, score: WIN - 50, tag: "连续冲四算杀(VCF)", pv: vcfLine.slice(0, 6) });
      topCandidates = topCandidates.slice(0, 5);
    }
  }

  let bestMove = vcfMove || (oppWinMoves.length ? oppWinMoves[0] : null) || topCandidates[0]?.coord || coordOf(board.indexOf(0));
  if (criticalBlocks.length && !oppWinMoves.length && !vcfMove && !criticalBlocks.includes(bestMove)) {
    bestMove = criticalBlocks[0];
  }

  // Intentional human-like imperfection for rookie/easy modes
  if (profile.blunderProb > 0 && topCandidates.length > 1 && random() < profile.blunderProb) {
    if (profile.id === "rookie" || !oppWinMoves.length) {
      const pool = topCandidates.slice(1, Math.min(4, topCandidates.length));
      if (pool.length) bestMove = pool[Math.floor(random() * pool.length) % pool.length].coord;
    }
  }

  return {
    difficulty: profile.id,
    profile,
    bestMove,
    winMoves,
    oppWinMoves,
    vcfMove,
    vcfLine,
    criticalBlocks,
    topCandidates: topCandidates.map(({ coord, score, tag, pv }) => ({ coord, score, tag, pv })),
  };
}

export function chooseMove(board, side, { random = Math.random, budgetMs = 65, difficulty = "hell" } = {}) {
  return analyzePosition(board, side, { difficulty, budgetMs, random }).bestMove;
}

export function textBoard(board, last) {
  const rows = ["   " + [...COLS].join(" ")];
  for (let y = 0; y < SIZE; y++) {
    const cols = [];
    for (let x = 0; x < SIZE; x++) cols.push(["·", "X", "O"][board[at(x, y)]]);
    rows.push(`${String(SIZE - y).padStart(2)} ${cols.join(" ")}`);
  }
  if (point(last) >= 0) rows.push(`最后一手 ${last.toUpperCase()}`);
  return rows.join("\n");
}

const GLYPHS = {
  A:"010101111101101", B:"110101110101110", C:"011100100100011", D:"110101101101110", E:"111100110100111",
  F:"111100110100100", G:"011100101101011", H:"101101111101101", I:"111010010010111", J:"001001001101010",
  K:"101101110101101", L:"100100100100111", M:"101111111101101", N:"101111111111101", O:"010101101101010",
  0:"111101101101111", 1:"010110010010111", 2:"110001010100111", 3:"110001010001110", 4:"101101111001001",
  5:"111100110001110", 6:"011100110101010", 7:"111001010010010", 8:"010101010101010", 9:"010101011001110",
};
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  let crc = 0xffffffff;
  for (const byte of out.subarray(4, data.length + 8)) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, data.length + 8);
  return out;
}

export function renderBoardPng(board, last) {
  const size = 480, step = 29, off = 38, stride = size * 3 + 1;
  const rgba = Buffer.alloc(stride * size);
  const pixel = (x, y, r, g, b) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    const p = y * stride + 1 + x * 3;
    rgba[p] = r; rgba[p + 1] = g; rgba[p + 2] = b;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) pixel(x, y, 240, 200, 141);
  const ink = [71, 50, 32];
  const label = (text, cx, y) => {
    const x = cx - (text.length * 8 - 2) / 2;
    for (let n = 0; n < text.length; n++) {
      const bits = GLYPHS[text[n]];
      for (let j = 0; j < bits.length; j++) if (bits[j] === "1") {
        for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) pixel(x + n * 8 + (j % 3) * 2 + c, y + Math.floor(j / 3) * 2 + r, ...ink);
      }
    }
  };
  for (let i = 0; i < SIZE; i++) {
    const t = off + i * step;
    label(COLS[i], t, 16);
    label(String(SIZE - i), 16, t - 4);
    for (let s = off; s <= off + (SIZE - 1) * step; s++) {
      pixel(t, s, ...ink);
      pixel(s, t, ...ink);
    }
  }
  const final = point(last);
  for (let i = 0; i < CELLS; i++) if (board[i] || i === at(7, 7)) {
    const px = off + i % SIZE * step, py = off + Math.floor(i / SIZE) * step;
    const radius = board[i] ? 11 : 3;
    for (let dx = -13; dx <= 13; dx++) for (let dy = -13; dy <= 13; dy++) {
      const d = dx * dx + dy * dy;
      if (i === final && d > 110 && d <= 169) pixel(px + dx, py + dy, 170, 30, 30);
      else if (d <= radius * radius) pixel(px + dx, py + dy, ...(board[i] === 2 ? [251, 245, 232] : [36, 32, 28]));
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rgba)), chunk("IEND", Buffer.alloc(0))]);
}
