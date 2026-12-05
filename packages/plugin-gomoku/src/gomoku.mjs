import { randomUUID } from "node:crypto";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assessMove, boardFromMoves, chooseMove, coordOf, difficultyMeta, normalizeDifficulty, otherSide, point, renderBoardPng, resultOf, sideCode, textBoard } from "./gomoku-engine.mjs";
import { generateCooldownSpeech, pickVariedLine, poolOf, rememberRemark, resolveSeatPreference } from "./gomoku-ai.mjs";
import { isRapfiAvailable, queryRapfiMove } from "./rapfi-engine.mjs";
import { GomokuStore } from "./gomoku-store.mjs";
import { GomokuWeb, GomokuWebError, makeSeatKey, readRoomLink, roomLink } from "./gomoku-web.mjs";

const ENDED = new Set(["black", "white", "draw", "closed"]);
const HUMAN_TIMEOUT = 8 * 60_000;
const GUEST_COOLDOWN = 3 * 60_000;
const HELP = "五子棋：接局 <链接>、开局 [人机|双人|黑|白] [菜鸟|入门|普通|大师|地狱]、难度 <档位>、加入、落子 <坐标>、棋盘、状态、暂停、继续、终止 [机器人名]、全部终止、认输。群主控：仅主人、允许群友。";
const STOP_NEG_RE = /(?:别|不要|不用|不许|不能|别让)\s*(?:终止|停止|结束|取消|停|散)/;
const STOP_ALL_RE = /(?:全部|所有|两[桌盘局]|统统|全都)\s*(?:终止|停止|结束|取消|散局|停了|别下了|不下了)|(?:终止|停止|结束|取消)\s*(?:全部|所有)(?:五子棋|棋局|对局)?|^(?:全部|所有)?全停(?:了|吧)?[。！!～~\s]*$/;
const STOP_EXACT_RE = /^(?:终止|停止|结束|散局|不下了|别下了|算了不下了|停棋|收棋|撤盘)[。！!～~\s]*$/;
const STOP_PHRASE_RE = /(?:终止|停止|结束|取消)\s*(?:[^，。！？]{0,12}(?:五子棋|下棋|棋局|对局|的[局盘]|这?[盘局把](?:棋)?|那[盘局把](?:棋)?))|(?:终止|停止|结束|取消)(?:他们|她们|你们|他|她)?(?:的)?(?:对局|下棋|棋局)|(?:把|让(?:他们|她们|你们|他|她)?)\s*(?:[^，。！？]{0,12}(?:五子棋|对局|棋局|的[局盘]|这[盘局]|那[盘局]|棋))?\s*(?:终止|停止|结束|停了|停掉|散了)|(?:不下了|别下了|散局|停掉对局|停下别下了)|^[^，。！？]{0,8}(?:停棋|不下了|别下了|终止吧|停止吧|停掉吧)[。！!～~\s]*$/;
const STOP_WITH_BOT_RE = /(?:终止|停止|结束|取消|停掉|停了|别下了|不下了|散局)/;
const START_NEG_RE = /(?:刚才|昨天|以前|别再|不要下|不玩了|不下棋|别陪.{0,6}下|别下|散局|终止|停止|结束|取消|停了|别下了)/;

const idOf = (x) => String(x ?? "");
const safeName = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f@\[\]<>]/g, "").trim().slice(0, 24);
const sideLabel = (side) => side === "black" ? "黑" : "白";
const matchTitle = (m) => `${m?.seats?.black?.name || "黑方"} vs ${m?.seats?.white?.name || "白方"}`;
const statusText = (m) => `${matchTitle(m)} · ${m.paused ? "已暂停" : `轮到${sideLabel(m.turn)}方`} · 第 ${m.moves.length} 手 · ${difficultyMeta(m.difficulty).label} · ${m.roomId ? "网页同步" : "本地棋盘"}`;
const validMove = (coord) => coordOf(point(String(coord ?? "").trim()));
const sameMove = (a, b) => a?.coord === b?.coord && a?.side === b?.side;
const sideFor = (m, uin) => ["black", "white"].find((side) => m?.seats?.[side]?.uin === uin);
const retryable = (error) => error?.retryable === true || error?.name === "TimeoutError";
const safeBoard = (moves) => { try { return boardFromMoves(moves); } catch { return null; } };
const tableScope = (gid, refUin) => `g:${idOf(gid)}:${idOf(refUin)}`;
const canStopMatch = (m, uin, isOwner) => Boolean(isOwner) || Boolean(m && sideFor(m, uin)) || m?.starter?.uin === uin;
const botInMatch = (m, botUin) => {
  const b = idOf(botUin);
  return Boolean(b && m && (m.referee === b || m.seats?.black?.uin === b || m.seats?.white?.uin === b));
};

export function extractMoveCoord(text, seated = false, board = null) {
  const raw = String(text ?? "").trim();
  if (!raw || raw.startsWith("/")) return "";
  const bare = validMove(raw);
  if (bare) return bare;
  if (!seated || raw.length > 200 || /https?:\/\//i.test(raw)) return "";
  const stripped = raw.replace(/(?:^|\s)@[^\s]+/g, " ").replace(/\s+/g, " ").trim();
  if (!stripped || stripped.length > 180) return "";
  const hits = [...stripped.matchAll(/(?:^|[^A-Za-z0-9])([A-Oa-o](?:1[0-5]|[1-9]))(?![0-9A-Za-z])/g)]
    .map((m) => validMove(m[1]))
    .filter(Boolean);
  const uniq = [...new Set(hits)];
  if (!uniq.length) return "";
  const hasCue = /(?:落|走|下|选|放|摆|点|步|手|坐标|棋|天元|试|定|应|挡|堵|补|回)/.test(stripped);
  if (uniq.length === 1) return stripped.length <= 12 || hasCue ? uniq[0] : "";
  const emptyHits = board ? uniq.filter((c) => { const idx = point(c); return idx >= 0 && !board[idx]; }) : [];
  if (emptyHits.length === 1 && hasCue) return emptyHits[0];
  const actionHits = [...stripped.matchAll(/(?:我\s*(?:走|落|下|选|放|应|挡|堵|补)|(?:落子|坐标|这步|这手|就走|就下|决定走|决定下)\s*(?:在|到|于|选)?[:：\s]*)\s*([A-Oa-o](?:1[0-5]|[1-9]))(?![0-9A-Za-z])/g)]
    .map((m) => validMove(m[1]))
    .filter((c) => c && (!board || !board[point(c)]));
  return actionHits.length ? actionHits.at(-1) : "";
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export class GomokuController {
  constructor({ storePath, store, selfId, botMembers, isLeader, sendText, sendBoard, sendBoardBuffer, replyCooldown, softenAfter = 3, resolveName, thinkMove, onMatchEnd, web, clock, delay, random, streamTimeoutMs, cadenceMs = null } = {}) {
    this.store = store ?? new GomokuStore(storePath);
    this.selfId = selfId ?? (() => "");
    this.botMembers = botMembers ?? (() => []);
    this.isLeader = isLeader ?? (() => true);
    this.sendText = sendText ?? (() => {});
    this.sendBoard = sendBoard;
    this.sendBoardBuffer = sendBoardBuffer ?? null;
    this.replyCooldown = replyCooldown ?? null;
    this.softenAfter = Math.max(2, Number(softenAfter) || 3);
    this.resolveName = resolveName;
    this.thinkMove = thinkMove;
    this.onMatchEnd = onMatchEnd ?? null;
    this.web = web ?? new GomokuWeb();
    this.clock = clock ?? Date.now;
    this.delay = delay ?? sleep;
    this.random = random ?? Math.random;
    this.streamTimeoutMs = streamTimeoutMs ?? 20_000;
    this.cadenceMs = cadenceMs;
    this.lifetime = new AbortController();
    this.watchers = new Map();
    this.thinking = new Map();
    this.cooldownNags = new Map();
  }

  scopeFor(ctx) {
    return ctx.scope === "group" ? `g:${idOf(ctx.gid || ctx.evt?.group_id)}` : `p:${idOf(this.selfId())}:${idOf(ctx.evt?.user_id ?? ctx.target?.user_id)}`;
  }

  matchesInGroup(gid) { return gid ? this.store.listGroup(gid) : []; }

  matchByBot(gid, botUin) {
    return this.matchesInGroup(gid).find((m) => botInMatch(m, botUin)) ?? null;
  }

  matchByPlayer(gid, uin) {
    const uid = idOf(uin);
    if (!uid) return null;
    return this.matchesInGroup(gid).find((m) => {
      const s = sideFor(m, uid);
      return Boolean(s && !m.seats[s]?.bot);
    }) ?? null;
  }

  /** 若发言者正作为在座非本方棋手参加某桌五子棋，返回该桌对手机器人 UIN，用于锁死防止其他机器人插嘴抢答。 */
  assignedBotForOpponent(gid, uin) {
    const m = this.matchByPlayer(gid, uin);
    if (!m) return "";
    if (m.seats?.black?.bot) return idOf(m.seats.black.uin);
    if (m.seats?.white?.bot) return idOf(m.seats.white.uin);
    return idOf(m.referee);
  }

  activeMatchFor(scopeOrKey, selfId = this.selfId()) {
    if (!scopeOrKey) return null;
    if (String(scopeOrKey).startsWith("g:") && String(scopeOrKey).split(":").length === 2) {
      return this.matchByBot(String(scopeOrKey).slice(2), idOf(selfId));
    }
    const match = this.store.read(scopeOrKey);
    return match && !match.ended ? match : null;
  }

  otherMatchesFor(scopeOrKey, selfId = this.selfId()) {
    const s = String(scopeOrKey ?? "");
    if (!s.startsWith("g:")) return [];
    const gid = s.split(":")[1];
    const me = idOf(selfId);
    return this.matchesInGroup(gid).filter((m) => !botInMatch(m, me));
  }

  isBotInMatch(scopeOrKey, selfId = this.selfId()) {
    const me = idOf(selfId);
    if (!me) return false;
    const s = String(scopeOrKey ?? "");
    if (s.startsWith("g:")) return Boolean(this.matchByBot(s.split(":")[1], me));
    const m = this.store.read(s);
    return Boolean(m && !m.ended && botInMatch(m, me));
  }

  isActiveParticipant(ctx) {
    if (ctx.scope === "group") {
      const m = this.matchByPlayer(idOf(ctx.gid || ctx.evt?.group_id), idOf(ctx.evt?.user_id));
      return Boolean(m && !m.paused);
    }
    const match = this.activeMatchFor(this.scopeFor(ctx));
    if (!match || match.paused) return false;
    const side = sideFor(match, idOf(ctx.evt?.user_id));
    return Boolean(side && !match.seats[side]?.bot);
  }

  abortThinking(scope) {
    const ac = this.thinking.get(scope);
    if (ac) { ac.abort(); this.thinking.delete(scope); }
  }

  isSiblingSender(ctx) {
    if (ctx.scope !== "group") return false;
    const uid = idOf(ctx.evt?.user_id);
    if (!uid) return false;
    return this.botMembers().some((m) => idOf(m.uin) === uid);
  }

  botNamesIn(text) {
    const t = String(text ?? "");
    if (!t) return [];
    return this.botMembers()
      .map((m) => ({
        id: idOf(m.uin),
        i: Math.min(...[m.name, ...(m.aliases ?? [])].filter(Boolean).map((n) => { const idx = t.indexOf(n); return idx < 0 ? Infinity : idx; })),
      }))
      .filter((x) => Number.isFinite(x.i))
      .sort((a, b) => a.i - b.i)
      .map((x) => x.id);
  }

  targets(ctx, text = "") {
    const members = this.botMembers();
    const byId = new Map(members.map((m) => [idOf(m.uin), m]));
    const ats = Array.isArray(ctx.evt?.message)
      ? ctx.evt.message.filter((s) => s?.type === "at").map((s) => idOf(s.data?.qq)).filter((id) => /^\d+$/.test(id))
      : (ctx.mentions ?? []).map(idOf).filter((id) => /^\d+$/.test(id));
    const atBots = ats.filter((id) => byId.has(id));
    const textBots = this.botNamesIn(text);
    const bodyStripped = String(text ?? "").replace(/(?:^|\s)@[^\s]+/g, " ").trim();
    const bodyBots = this.botNamesIn(bodyStripped);
    return {
      bots: [...new Set([...atBots, ...textBots])],
      atBots: [...new Set(atBots)],
      bodyBots: [...new Set(bodyBots)],
      humans: [...new Set(ats.filter((id) => !byId.has(id)))],
      byId,
    };
  }

  parse(ctx) {
    if (this.isSiblingSender(ctx)) return null;
    const text = String(ctx.text ?? "").trim();
    const gid = idOf(ctx.gid || ctx.evt?.group_id);
    const participants = this.targets(ctx, text);
    const slash = /^\/五子棋(?:\s+([\s\S]*))?$/.exec(text);
    if (slash) {
      const [rawAct = "", ...args] = (slash[1] ?? "").trim().split(/\s+/);
      let arg = args.join(" ");
      if (/^(?:全部终止|全部停止|全部结束|全停)$/.test(rawAct)) return { action: "stopAll", arg: "", participants };
      const mapped = ({
        接局: "joinRoom", 开局: "start", 加入: "join", 落子: "move", 棋盘: "board",
        状态: "status", 暂停: "pause", 继续: "resume", 停止: "stop", 终止: "stop",
        结束: "stop", 取消: "stop", 散局: "stop", 认输: "resign", 仅主人: "ownerOnly", 允许群友: "allowGuests",
        难度: "difficulty", 等级: "difficulty", 档位: "difficulty",
      })[rawAct] ?? "help";
      if (mapped === "stop" && /^(?:全部|所有)$/.test(arg.trim())) return { action: "stopAll", arg: "", participants };
      if (mapped === "start" && arg) {
        const tm = arg.match(/(?:^|\s)(菜鸟|新手|入门|简单|普通|中等|大师|困难|高手|地狱|炼狱|噩梦|默认)(?:难度|等级)?(?=\s|$)/i);
        if (tm) {
          const difficulty = normalizeDifficulty(tm[1]);
          arg = arg.replace(tm[0], " ").replace(/\s+/g, " ").trim();
          return { action: mapped, arg, difficulty, difficultyExplicit: true, participants };
        }
      }
      return { action: mapped, arg, participants };
    }
    if (ctx.scope !== "group" && ctx.isOwner) {
      const only = /^(https:\/\/deepsleep\.chat\/(?:api\/v1\/)?gomoku(?:[/?#][^\s\]<>]*)?)$/i.exec(text);
      const card = /^\[分享链接:\s*.*?\b(https:\/\/deepsleep\.chat\/(?:api\/v1\/)?gomoku(?:[/?#][^\s\]<>]*)?)\]$/i.exec(text);
      if (only || card) return { action: "joinRoom", arg: (only ?? card)[1], participants };
    }

    const uin = idOf(ctx.evt?.user_id);
    const activeMatches = ctx.scope === "group"
      ? this.matchesInGroup(gid)
      : [this.store.read(this.scopeFor(ctx))].filter((m) => m && !m.ended);
    const playerMatch = ctx.scope === "group" ? this.matchByPlayer(gid, uin) : (activeMatches[0] && sideFor(activeMatches[0], uin) ? activeMatches[0] : null);
    const stripped = text.replace(/(?:^|\s)@[^\s]+/g, " ").trim();

    if (activeMatches.length > 0) {
      const canStopAny = activeMatches.some((m) => canStopMatch(m, uin, ctx.isOwner));
      const negated = STOP_NEG_RE.test(stripped);
      if (canStopAny && !negated && stripped.length <= 36) {
        if (STOP_ALL_RE.test(stripped)) return { action: "stopAll", arg: text, implicit: true, participants };
        if (STOP_EXACT_RE.test(stripped) || STOP_PHRASE_RE.test(stripped) || (participants.bots.length > 0 && STOP_WITH_BOT_RE.test(stripped))) {
          return { action: "stop", arg: text, implicit: true, participants };
        }
      }
      if (playerMatch) {
        if (/^(?:我)?认输[。！!\s]*$/.test(stripped)) return { action: "resign", arg: "", implicit: true, participants };
        const mv = extractMoveCoord(text, true, safeBoard(playerMatch.moves));
        if (mv) return { action: "move", arg: mv, implicit: true, participants };
      }
    } else if (/^(?:结束五子棋|终止五子棋|散局|全部终止)[。！!\s]*$/.test(stripped)) {
      return { action: "stop", arg: "", participants };
    }

    if (ctx.scope !== "group") return null;
    if (
      participants.bots.length > 0 &&
      !START_NEG_RE.test(text) && (
        (/五子棋/.test(text) && /(?:下|来|开|陪|想|玩|战|局|盘|把|PK|pk|对弈|切磋|过招)/.test(text)) ||
        /(?:下棋|对弈|切磋|(?:来|下|玩|杀|打)(?:一|两|这)?(?:把|盘|局|下)(?:棋)?|(?:下一把|来一盘|下两下|过两招))/.test(text) ||
        /(?:陪|跟|和|与)[他她它]?(?:下|杀|过|来)(?:一|两)?(?:下|招|把|盘|局)/.test(text) ||
        (this.store.cooldown(uin) > this.clock() && (/(?:最后|再来|再下|就下|就玩|再玩|求)(?:一|这)?(?:把|盘|局)/.test(text) || (this.cooldownNags.has(uin) && /(?:把|盘|局|下棋|开局|五子棋)/.test(text))))
      )
    ) {
      return { action: "start", arg: "", participants };
    }
    return null;
  }

  claims(ctx) { return Boolean(this.parse(ctx)); }

  isSeatedMove(ctx) {
    const uin = idOf(ctx.evt?.user_id);
    if (!uin || this.isSiblingSender(ctx)) return false;
    const match = ctx.scope === "group"
      ? this.matchByPlayer(idOf(ctx.gid || ctx.evt?.group_id), uin)
      : this.store.read(this.scopeFor(ctx));
    if (!match || match.paused || match.ended) return false;
    const side = sideFor(match, uin);
    if (!side || match.seats[side]?.bot || match.turn !== side) return false;
    return this.parse(ctx)?.action === "move";
  }

  resolveStopDecision(activeMatches, { participants, arg = "", uin, isOwner }) {
    if (!activeMatches.length) return { kind: "none" };
    const argBots = this.botNamesIn(arg);
    const namedBots = argBots.length ? argBots
      : (participants.bodyBots?.length ? participants.bodyBots : (participants.atBots?.length ? participants.atBots : participants.bots));
    const summaryAll = activeMatches.map((m) => matchTitle(m)).join("、");

    if (namedBots.length > 0) {
      const hitMatches = activeMatches.filter((m) => namedBots.some((b) => botInMatch(m, b)));
      if (!hitMatches.length) return { kind: "notInMatch", handlerUin: namedBots[0], summary: summaryAll };
      const allowed = hitMatches.filter((m) => canStopMatch(m, uin, isOwner));
      if (!allowed.length) return { kind: "unauthorized" };
      if (allowed.length === 1) return { kind: "stopOne", match: allowed[0], handlerUin: allowed[0].referee };
      return { kind: "stopMany", matches: allowed };
    }

    const playerMatch = activeMatches.find((m) => { const s = sideFor(m, uin); return Boolean(s && !m.seats[s]?.bot); });
    if (playerMatch && canStopMatch(playerMatch, uin, isOwner)) {
      return { kind: "stopOne", match: playerMatch, handlerUin: playerMatch.referee };
    }
    const allowed = activeMatches.filter((m) => canStopMatch(m, uin, isOwner));
    if (!allowed.length) return { kind: "unauthorized" };
    if (allowed.length === 1) return { kind: "stopOne", match: allowed[0], handlerUin: allowed[0].referee };
    return { kind: "ambiguous", matches: allowed, summary: allowed.map((m) => matchTitle(m)).join("、") };
  }

  pickGroupMatch(activeMatches, { participants, arg = "", uin }) {
    const argBots = this.botNamesIn(arg);
    const targetBots = argBots.length ? argBots : (participants.bodyBots?.length ? participants.bodyBots : participants.bots);
    if (targetBots.length) {
      const hit = activeMatches.find((m) => targetBots.some((b) => botInMatch(m, b)));
      if (hit) return { match: hit, ownerBot: hit.referee };
      return { match: null, ownerBot: targetBots[0] };
    }
    const mine = activeMatches.find((m) => sideFor(m, uin));
    if (mine) return { match: mine, ownerBot: mine.referee };
    if (activeMatches.length === 1) return { match: activeMatches[0], ownerBot: activeMatches[0].referee };
    return { match: null, ambiguous: activeMatches };
  }

  async locked(scope, fn) {
    let token = this.store.lock(scope, this.clock());
    for (let n = 0; !token && n < 12; n++) {
      await this.delay(25, this.lifetime.signal);
      token = this.store.lock(scope, this.clock());
    }
    if (!token) return false;
    try { await fn(this.store.read(scope), token); }
    finally { this.store.unlock(scope, token); }
    return true;
  }

  /** 供大模型 [终止五子棋] 暗标回调直接清理当前机器人所在棋局。 */
  async forceStopByBot(gid, botUin, { byOwner = false, requesterUin = "" } = {}) {
    const m = gid ? this.matchByBot(gid, idOf(botUin)) : null;
    if (!m || !canStopMatch(m, idOf(requesterUin), byOwner)) return false;
    return this.locked(m.scope, async (cur, token) => {
      if (!cur || cur.matchId !== m.matchId || cur.ended) return;
      await this.finish(cur, token, "", true, false, { waiveCooldown: cur.moves.length < 2, silent: true });
    });
  }

  /** 对局中途为本局设置专属临时模型（不写入全局对话覆盖，局终自动销毁回落）。 */
  async setBotMatchModel(gid, botUin, customModel) {
    const m = String(gid ?? "").includes(":") ? this.store.read(gid) : (gid ? this.matchByBot(gid, idOf(botUin)) : null);
    if (!m || m.ended) return false;
    return this.locked(m.scope, async (cur, token) => {
      if (!cur || cur.ended || cur.matchId !== m.matchId) return;
      cur.customModel = customModel ?? null;
      this.store.save(cur, token);
    });
  }

  /** 对局中途切换五子棋难度档位（菜鸟/入门/普通/大师/地狱，缺省地狱；局终自动归零恢复默认）。 */
  async setBotMatchDifficulty(gidOrScope, botUin, difficulty) {
    const m = String(gidOrScope ?? "").includes(":") ? this.store.read(gidOrScope) : (gidOrScope ? this.matchByBot(gidOrScope, idOf(botUin)) : null);
    if (!m || m.ended) return false;
    const nextDiff = normalizeDifficulty(difficulty);
    return this.locked(m.scope, async (cur, token) => {
      if (!cur || cur.ended || cur.matchId !== m.matchId) return;
      cur.difficulty = nextDiff;
      this.store.save(cur, token);
    });
  }

  async handle(ctx) {
    if (ctx.blocked || this.lifetime.signal.aborted) return !!ctx.blocked;
    if (this.isSiblingSender(ctx)) return false;
    const cmd = this.parse(ctx);
    if (!cmd) return false;
    if (ctx.softCooled && !ctx.isOwner && (cmd.action === "start" || cmd.action === "join")) return true;
    const scope = this.scopeFor(ctx), group = ctx.scope === "group", uin = idOf(ctx.evt?.user_id);
    const me = idOf(this.selfId()), gid = idOf(ctx.gid || ctx.evt?.group_id);
    if (!me || !uin || (group && !gid)) return true;
    if (!group && !ctx.isOwner) return true;
    const members = cmd.participants ?? this.targets(ctx, `${ctx.text ?? ""}`);
    const activeMatches = group ? this.matchesInGroup(gid) : [this.store.read(scope)].filter((m) => m && !m.ended);

    if (cmd.action === "stopAll") {
      if (group && !this.isLeader(gid)) return true;
      const stoppable = activeMatches.filter((m) => canStopMatch(m, uin, ctx.isOwner));
      if (!stoppable.length) {
        if (!cmd.implicit && (!group || ctx.isOwner || this.store.allowGuests(gid))) await this.sendText(ctx, "当前没有可终止的五子棋。");
        return true;
      }
      let closedCount = 0;
      for (const targetMatch of stoppable) {
        await this.locked(targetMatch.scope, async (cur, token) => {
          if (!cur || cur.ended) return;
          await this.finish(cur, token, "", true, false, { waiveCooldown: cur.moves.length < 2, silent: true });
          closedCount += 1;
        });
      }
      if (closedCount) await this.sendText(ctx, `已终止群内全部 ${closedCount} 局五子棋。`);
      return true;
    }

    if (cmd.action === "stop") {
      const dec = this.resolveStopDecision(activeMatches, { participants: members, arg: cmd.arg, uin, isOwner: ctx.isOwner });
      if (dec.kind === "none") {
        if (!group || this.isLeader(gid)) {
          if (!cmd.implicit && (!group || ctx.isOwner || this.store.allowGuests(gid))) await this.sendText(ctx, "当前没有进行中的五子棋。");
        }
        return true;
      }
      if (dec.kind === "unauthorized") return true;
      if (dec.kind === "notInMatch") {
        if (!group || dec.handlerUin === me) await this.sendText(ctx, `我这边当前没有进行中的棋局哦～（群内正在进行：${dec.summary}）`);
        return true;
      }
      if (dec.kind === "ambiguous") {
        if (!group || this.isLeader(gid)) {
          await this.sendText(ctx, `当前群里有 ${dec.matches.length} 局同时进行（${dec.summary}），请点名如「终止 Bot名」停单局，或说「全部终止」全停～`);
        }
        return true;
      }
      if (dec.kind === "stopMany") {
        if (group && !this.isLeader(gid)) return true;
        let n = 0;
        for (const tm of dec.matches) {
          await this.locked(tm.scope, async (cur, token) => {
            if (!cur || cur.ended) return;
            await this.finish(cur, token, "", true, false, { waiveCooldown: cur.moves.length < 2, silent: true });
            n += 1;
          });
        }
        if (n) await this.sendText(ctx, `已终止所选的 ${n} 局五子棋。`);
        return true;
      }
      const tm = dec.match;
      if (group && dec.handlerUin !== me) return true;
      await this.locked(tm.scope, async (cur, token) => {
        if (!cur || cur.ended || cur.matchId !== tm.matchId) return;
        const msgId = idOf(ctx.evt?.message_id);
        if (!this.store.markEvent(msgId ? `${cur.scope}:${msgId}` : "", this.clock())) return;
        const label = group ? `「${matchTitle(cur)}」` : "当前五子棋";
        await this.finish(cur, token, ctx.isOwner ? `已终止${label}对局。` : `已终止${label}。`, true, false, { waiveCooldown: cur.moves.length < 2 });
      });
      return true;
    }

    if (cmd.action === "start") {
      const handlerBot = members.bots[0];
      const mine = !group || (handlerBot ? handlerBot === me : this.isLeader(gid));
      if (!mine) return true;
      const targetScope = group ? tableScope(gid, me) : scope;
      try {
        const ok = await this.locked(targetScope, async (match, token) => {
          const msgId = idOf(ctx.evt?.message_id);
          if (!this.store.markEvent(msgId ? `${targetScope}:${msgId}` : "", this.clock())) return;
          await this.open(ctx, targetScope, cmd, members, match, token, me, uin);
        });
        if (!ok) await this.sendText(ctx, "棋局正在同步，请稍后再试。");
      } catch {
        await this.sendText(ctx, "暂时无法开局，请稍后再试。");
      }
      return true;
    }

    if (cmd.action === "joinRoom" || cmd.action === "ownerOnly" || cmd.action === "allowGuests" || cmd.action === "help") {
      if (group && !(members.bots[0] ? members.bots[0] === me : this.isLeader(gid))) return true;
      try {
        await this.locked(scope, async (match, token) => {
          if (cmd.action === "joinRoom") { if (ctx.isOwner && !group) await this.joinRoom(ctx, scope, cmd, match, token, me, uin); return; }
          if (cmd.action === "ownerOnly" || cmd.action === "allowGuests") {
            if (!group || !ctx.isOwner) return;
            this.store.setGuests(gid, cmd.action === "allowGuests");
            await this.sendText(ctx, cmd.action === "allowGuests" ? "可以由群友发起五子棋。" : "本群五子棋改为仅主人可开局。"); return;
          }
          if (cmd.action === "help" && (!group || ctx.isOwner || this.store.allowGuests(gid))) await this.sendText(ctx, HELP);
        });
      } catch {}
      return true;
    }

    if (!activeMatches.length) {
      if (group && !this.isLeader(gid)) return true;
      if (!cmd.implicit && (!group || ctx.isOwner || this.store.allowGuests(gid))) await this.sendText(ctx, "当前没有进行中的五子棋。");
      return true;
    }

    let targetMatch = null;
    if (cmd.action === "move" || cmd.action === "resign") {
      targetMatch = group ? this.matchByPlayer(gid, uin) : activeMatches[0];
    } else if (cmd.action === "join") {
      targetMatch = activeMatches.find((m) => m.mode === "two" && !m.seats?.white) ?? activeMatches[0];
    } else {
      const picked = group ? this.pickGroupMatch(activeMatches, { participants: members, arg: cmd.arg, uin }) : { match: activeMatches[0] };
      if (picked.ambiguous) {
        if (!group || this.isLeader(gid)) {
          const lines = picked.ambiguous.map((m, idx) => `${idx + 1}. ${statusText(m)}`).join("\n");
          await this.sendText(ctx, `当前有 ${picked.ambiguous.length} 局在进行：\n${lines}`);
        }
        return true;
      }
      if (!picked.match) {
        if (!group || picked.ownerBot === me) await this.sendText(ctx, "我这边当前没有进行中的棋局。");
        return true;
      }
      targetMatch = picked.match;
    }

    if (!targetMatch) return true;
    if (group && targetMatch.referee !== me) return true;

    try {
      const ok = await this.locked(targetMatch.scope, async (match, token) => {
        if (!match || match.ended) return;
        const msgId = idOf(ctx.evt?.message_id);
        if (!this.store.markEvent(msgId ? `${match.scope}:${msgId}` : "", this.clock())) return;
        const side = sideFor(match, uin);
        if (cmd.action === "status" || cmd.action === "board") {
          await this.sendText(ctx, `${statusText(match)}${match.roomId ? `\n${roomLink(match.roomId, true)}` : ""}`);
          if (cmd.action === "board") await this.board(ctx, match);
          return;
        }
        if (cmd.action === "resign" && side && !match.seats[side].bot) { await this.finish(match, token, `${sideLabel(side)}方认输，${sideLabel(otherSide(side))}方获胜。`); return; }
        if (cmd.action === "join" && match.mode === "two" && !match.seats.white && uin !== match.seats.black.uin) {
          if (!ctx.isOwner && (!this.store.allowGuests(gid) || this.store.cooldown(uin) > this.clock())) return;
          const joinName = await this.playerName(uin, ctx, members);
          match.seats.white = { uin, name: joinName, bot: false, guest: !ctx.isOwner };
          match.turnSince = this.clock();
          this.store.save(match, token);
          await this.sendText(ctx, "白方已经入座。黑方先走，可报坐标，例如 H8。", uin); return;
        }
        if (!side && !ctx.isOwner) return;
        if (cmd.action === "pause" || cmd.action === "resume") {
          match.paused = cmd.action === "pause";
          if (!match.paused) { match.turnSince = this.clock(); match.nextAt = this.clock(); }
          this.store.save(match, token);
          await this.sendText(ctx, match.paused ? "五子棋已暂停。" : "五子棋已继续。"); return;
        }
        if (cmd.action === "difficulty") {
          const nextDiff = normalizeDifficulty(cmd.arg);
          match.difficulty = nextDiff;
          this.store.save(match, token);
          await this.sendText(ctx, `本局五子棋难度已切为「${difficultyMeta(nextDiff).label}」（下完自动恢复默认地狱）。`); return;
        }
        if (cmd.action !== "move" || !side || match.seats[side].bot || (match.mode === "web" && match.roomId)) return;
        if (match.mode === "two" && !match.seats.white) {
          if (!cmd.implicit) await this.sendText(ctx, "请等白方入座。");
          return;
        }
        const coord = validMove(cmd.arg);
        if (!coord || match.paused || match.turn !== side || match.pending) {
          if (!cmd.implicit) await this.sendText(ctx, !coord ? "请输入 A1 到 O15 的坐标。" : "还不能走这一步，请看当前状态。");
          return;
        }
        await this.play(match, token, coord, side);
      });
      if (!ok && !cmd.implicit) await this.sendText(ctx, "棋局正在同步，请稍后再试。");
    } catch {
      if (!cmd.implicit) await this.sendText(ctx, "暂时无法处理这条五子棋指令，请稍后再试。");
    }
    return true;
  }

  newMatch(ctx, scope, mode, me, uin, seats, starter = null, customModel = null, difficulty = "hell") {
    const now = this.clock();
    const group = ctx.scope === "group";
    return {
      matchId: randomUUID(), scope, gid: group ? idOf(ctx.gid || ctx.evt.group_id) : null,
      recipient: group ? null : uin, mode, referee: me, seats, starter, recentRemarks: [], modelSessionIds: {},
      customModel, difficulty: normalizeDifficulty(difficulty),
      keys: {}, ownerKey: null, roomId: null, revision: -1, turn: "black", moves: [],
      paused: false, opening: true, pending: null, nextAt: now + 2_000, turnSince: now,
    };
  }

  ctx(match) {
    return match.gid ? { scope: "group", gid: match.gid, kind: "group", key: `g:${match.gid}`, target: { group_id: match.gid } }
      : { scope: "private", kind: "private", key: `p:${match.recipient}`, target: { user_id: match.recipient } };
  }

  botSeat(uin, members) { return { uin, bot: true, name: safeName(members.byId.get(uin)?.name) || "AI" }; }

  async playerName(uin, ctx, members) {
    const id = idOf(uin);
    if (members?.byId?.has(id)) return safeName(members.byId.get(id)?.name) || "AI";
    const resolved = safeName(await this.resolveName?.(id, ctx));
    if (resolved) return resolved;
    if (id === idOf(ctx?.evt?.user_id)) {
      const nick = safeName(ctx?.evt?.sender?.card || ctx?.evt?.sender?.nickname);
      if (nick) return nick;
    }
    return "棋友";
  }

  async #makeCooldownLine({ ctx, members, botUin, opponentName, userText, remainSec, nagCount, softened }) {
    const botName = members?.byId?.get?.(botUin)?.name || "";
    if (this.replyCooldown) {
      try {
        const line = await this.replyCooldown({ ctx, botName, botUin, opponentName, userText, remainSec, nagCount, softened });
        if (typeof line === "string" && line.trim()) return line.trim();
      } catch {}
    }
    return generateCooldownSpeech({ botName, opponentName, userText, remainSec, nagCount, softened });
  }

  async open(ctx, scope, cmd, members, match, token, me, uin) {
    const group = ctx.scope === "group", gid = idOf(ctx.gid || ctx.evt.group_id);
    if (match) {
      await this.sendText(ctx, `这边正在下「${matchTitle(match)}」呢（已走 ${match.moves.length} 手），先等这局结束吧${match.roomId ? `\n观战：${roomLink(match.roomId, true)}` : ""}`);
      return;
    }
    if (group && !ctx.isOwner) {
      if (!this.store.allowGuests(gid)) return;
      const cdUntil = this.store.cooldown(uin);
      if (cdUntil > this.clock()) {
        const prev = this.cooldownNags.get(uin);
        const nagCount = prev && prev.until === cdUntil ? prev.count + 1 : 1;
        this.cooldownNags.set(uin, { count: nagCount, until: cdUntil });
        const remainSec = Math.max(1, Math.ceil((cdUntil - this.clock()) / 1000));
        const opponentName = await this.playerName(uin, ctx, members);
        if (nagCount < this.softenAfter) {
          const line = await this.#makeCooldownLine({ ctx, members, botUin: me, opponentName, userText: ctx.text, remainSec, nagCount, softened: false });
          await this.sendText(ctx, line, uin);
          return;
        }
        this.store.clearCooldown(uin);
        this.cooldownNags.delete(uin);
        const softLine = await this.#makeCooldownLine({ ctx, members, botUin: me, opponentName, userText: ctx.text, remainSec, nagCount, softened: true });
        if (softLine) await this.sendText(ctx, softLine, uin);
      }
    }
    const bots = members.bots;
    if (group) {
      const selfBusy = this.matchByBot(gid, me);
      if (selfBusy) {
        await this.sendText(ctx, `我还在下「${matchTitle(selfBusy)}」呢，想开新局得先说「终止${members.byId.get(me)?.name || ""}」哦`);
        return;
      }
      if (bots.length > 1 && ctx.isOwner) {
        const b2Busy = this.matchByBot(gid, bots[1]);
        if (b2Busy) {
          await this.sendText(ctx, `${members.byId.get(bots[1])?.name || "对方"}那边正下着「${matchTitle(b2Busy)}」呢，先终止那局或换别的伙伴吧`);
          return;
        }
      }
    }
    const starterName = await this.playerName(uin, ctx, members);
    const starter = { uin, name: starterName, guest: !ctx.isOwner };
    let seats, mode = "human";
    if (group && bots.length > 1 && ctx.isOwner) {
      mode = "bots";
      const b1 = members.byId.get(bots[0]), b2 = members.byId.get(bots[1]);
      const pref = resolveSeatPreference({ text: ctx.text, arg: cmd.arg, segments: ctx.evt?.message, botUin: bots[0], botName: b1?.name, botAliases: b1?.aliases, bot2Uin: bots[1], bot2Name: b2?.name, bot2Aliases: b2?.aliases });
      const s1 = this.botSeat(bots[0], members), s2 = this.botSeat(bots[1], members);
      seats = pref.blackSide === "bot2" ? { black: s2, white: s1 } : { black: s1, white: s2 };
    } else if (cmd.arg === "双人") {
      if (!group || !ctx.isOwner) return;
      const uBusy = this.matchByPlayer(gid, uin);
      if (uBusy) { await this.sendText(ctx, `你手里「${matchTitle(uBusy)}」还没下完呢，先收完那一局再来开新盘吧`); return; }
      mode = "two";
      seats = { black: { uin, name: starterName, bot: false, guest: false, external: false }, white: null };
    } else {
      const otherAt = group ? members.humans.find((id) => id && id !== uin) : null;
      const guest = otherAt || uin;
      const guestName = otherAt ? await this.playerName(otherAt, ctx, members) : starterName;
      if (group) {
        const pBusy = this.matchByPlayer(gid, guest);
        if (pBusy) {
          await this.sendText(ctx, `${guestName}还在下着「${matchTitle(pBusy)}」呢，得等那盘收了再约～`);
          return;
        }
      }
      const bot = this.botSeat(me, members), botInfo = members.byId.get(me);
      const person = { uin: guest, name: guestName, bot: false, guest: guest !== uin || !ctx.isOwner, external: Boolean(otherAt) };
      const pref = resolveSeatPreference({ text: ctx.text, arg: cmd.arg, segments: ctx.evt?.message, otherUin: guest, otherName: guestName, botUin: me, botName: botInfo?.name, botAliases: botInfo?.aliases });
      seats = pref.blackSide === "bot" ? { black: bot, white: person } : { black: person, white: bot };
    }
    const matchDifficulty = normalizeDifficulty(ctx.difficulty ?? cmd.difficulty ?? "hell");
    const game = this.newMatch(ctx, scope, mode, me, uin, seats, starter, ctx.customModel ?? null, matchDifficulty);
    game.ownerKey = makeSeatKey();
    game.keys = { black: game.ownerKey, white: makeSeatKey() };
    this.store.save(game, token);
    try {
      const created = await this.retry(() => this.web.create(game.ownerKey, this.lifetime.signal));
      if (created.side !== "black") throw new GomokuWebError("unexpected first side");
      game.roomId = created.state.id;
      game.revision = created.state.revision;
      this.store.save(game, token);
      await this.retry(() => this.web.mode(game.roomId, game.ownerKey, mode === "bots" ? "manual_disabled" : "default", this.lifetime.signal));
      const joined = await this.retry(() => this.web.join(game.roomId, game.keys.white, this.lifetime.signal));
      if (!joined || joined.side !== "white") throw new GomokuWebError("unexpected second side");
      for (const [side, seat] of Object.entries(seats)) {
        const name = seat?.name || (side === "black" ? "黑方棋友" : "白方棋友");
        await this.retry(() => this.web.signature(game.roomId, game.keys[side], side, name, this.lifetime.signal));
      }
    } catch { await this.fallback(game, token, { announce: false }); }
    game.opening = false;
    game.nextAt = this.clock() + (seats.black?.bot ? 1_200 : this.cadence());
    game.turnSince = this.clock();
    const humanSeat = [seats.black, seats.white].find((s) => s && !s.bot);
    const botSeatObj = [seats.black, seats.white].find((s) => s?.bot);
    const pool = poolOf(botSeatObj?.name);
    const oppVar = { opp: humanSeat?.name && humanSeat.name !== "棋友" ? humanSeat.name : "你" };
    const announce = mode === "bots"
      ? `${seats.black.name}执黑，${seats.white.name}执白。黑方先下。`
      : mode === "two"
        ? `双人局已开，${seats.black.name}执黑。白方请发 /五子棋 加入，黑方先下。`
        : seats.black.bot
          ? pickVariedLine(pool.openBotBlack, game.recentRemarks, this.random, oppVar)
          : pickVariedLine(humanSeat?.external ? pool.openExternalBlack : pool.openHumanBlack, game.recentRemarks, this.random, oppVar);
    rememberRemark(game, announce);
    this.store.save(game, token);
    const modelNote = game.customModel
      ? `（本局模型：${game.customModel.model}${game.customModel.effort ? ` · ${game.customModel.effort}` : ""}，下完自动切回）`
      : "";
    const diffExplicit = Boolean(ctx.difficultyExplicit || cmd.difficultyExplicit || game.difficulty !== "hell");
    const diffNote = diffExplicit ? `（本局难度：${difficultyMeta(game.difficulty).label}${game.difficulty !== "hell" ? "，下完恢复默认地狱" : ""}）` : "";
    const browserHint = mode === "human" && game.roomId && !humanSeat?.external
      ? `\n如果网页分到另一方，点棋盘旁的${sideLabel(seats.black.bot ? "white" : "black")}方按钮切换。` : "";
    const linkLine = game.roomId ? `\n${mode === "bots" || humanSeat?.external ? "观战与同步" : "网页与聊天同步"}：${roomLink(game.roomId, mode === "bots")}${browserHint}` : "";
    await this.sendText(ctx, `${announce}${modelNote}${diffNote}${linkLine}`, group ? humanSeat?.uin : undefined);
    if (mode === "human" && !seats.black.bot) await this.board(ctx, game);
  }

  async joinRoom(ctx, scope, cmd, match, token, me, uin) {
    if (match) { await this.sendText(ctx, "先结束当前对局，再接新房。"); return; }
    const link = readRoomLink(cmd.arg);
    if (link.error) { await this.sendText(ctx, link.error); return; }
    let invitation, current;
    try {
      if (link.invitation) {
        invitation = await this.retry(() => this.web.invitation(link.invitation, null, this.lifetime.signal));
        current = invitation.state;
      } else {
        current = await this.retry(() => this.web.state(link.id, this.lifetime.signal));
      }
    } catch (e) { await this.sendText(ctx, retryable(e) ? "网页暂不可用，没法核对这间房。" : "这间房不存在或邀请已经失效。"); return; }
    if (this.store.room(current.id)) { await this.sendText(ctx, "这间房已有其他对局在进行。"); return; }
    if (current.result) { await this.sendText(ctx, "这局已经结束。"); return; }
    if (!invitation && (current.multiplayerDisabled || current.manualDisabled)) { await this.sendText(ctx, "这间房不开放新的对弈席位。"); return; }
    const starterName = await this.playerName(uin, ctx);
    const game = this.newMatch(ctx, scope, "web", me, uin, {}, { uin, name: starterName, guest: false });
    game.roomId = current.id;
    if (invitation) game.invitation = link.invitation;
    else game.joinKey = makeSeatKey();
    try { this.store.save(game, token); }
    catch { await this.sendText(ctx, "这间房已有其他对局在进行。"); return; }
    let joined;
    try { joined = invitation ?? await this.retry(() => this.web.join(current.id, game.joinKey, this.lifetime.signal)); }
    catch (e) {
      this.store.clear(scope, token);
      await this.sendText(ctx, retryable(e) ? "网页暂不可用，暂未接入房间。" : "席位已经有人，或邀请已经失效。"); return;
    }
    const side = joined.side;
    const bot = this.botSeat(me, this.targets(ctx));
    game.seats = { [side]: bot, [otherSide(side)]: { uin, name: starterName, bot: false } };
    if (game.joinKey) game.keys = { [side]: game.joinKey };
    delete game.joinKey;
    game.moves = joined.state.moves;
    game.revision = joined.state.revision;
    game.turn = joined.state.turn;
    game.opening = false;
    game.nextAt = this.clock() + this.cadence();
    this.store.save(game, token);
    if (game.keys[side]) {
      try { await this.retry(() => this.web.signature(game.roomId, game.keys[side], side, bot.name, this.lifetime.signal)); } catch {}
    }
    await this.sendText(ctx, `接局成功，我执${sideLabel(side)}。${statusText(game)}\n你在网页点击，我会在这里同步棋步。`);
  }

  async retry(run) {
    for (let i = 0; ; i++) {
      try { return await run(); }
      catch (error) {
        if (!retryable(error) || i >= 2 || this.lifetime.signal.aborted) throw error;
        await this.delay(350 * (2 ** i), this.lifetime.signal);
      }
    }
  }

  cadence() { return this.cadenceMs !== null && this.cadenceMs !== undefined ? Number(this.cadenceMs) : (2_600 + Math.floor(this.random() * 3_201)); }

  async fallback(match, token, { announce = true } = {}) {
    const previous = match.roomId;
    match.roomId = null;
    match.keys = {};
    delete match.invitation;
    const ownerKey = match.ownerKey;
    match.ownerKey = null;
    this.store.save(match, token);
    if (previous && ownerKey) this.web.end(previous, ownerKey, this.lifetime.signal).catch(() => {});
    if (announce) await this.sendText(this.ctx(match), "网页同步暂不可用。已保留所有已确认棋步，继续在聊天里报坐标。");
  }

  async sync(match, token) {
    if (!match.roomId) return;
    try { await this.applyState(match, token, await this.retry(() => this.web.state(match.roomId, this.lifetime.signal))); }
    catch (error) {
      if (retryable(error) && !this.lifetime.signal.aborted) await this.fallback(match, token);
      else throw error;
    }
  }

  async play(match, token, coord, side, speech = "") {
    const before = match.moves.length;
    if (!match.pending) await this.sync(match, token);
    if (match.ended || match.moves.length !== before || match.turn !== side) return;
    const board = boardFromMoves(match.moves);
    if (!assessMove(board, coord, side)) { await this.sendText(this.ctx(match), "这个格子不能落子，请换个坐标。"); return; }
    match.pending = { coord, side, ply: before, ...(speech ? { speech } : {}) };
    this.store.save(match, token);
    await this.resolvePending(match, token);
  }

  async resolvePending(match, token) {
    const action = match.pending;
    if (!action) return;
    if (match.roomId) {
      for (let attempt = 0; attempt < 3; attempt++) {
        let error;
        try {
          const actual = await this.web.state(match.roomId, this.lifetime.signal);
          if (actual.ply !== action.ply || actual.turn !== action.side || actual.result) {
            await this.applyState(match, token, actual);
            return;
          }
          const state = match.invitation
            ? (await this.web.invitation(match.invitation, { ...action, roomId: match.roomId }, this.lifetime.signal)).state
            : await this.web.move(match.roomId, match.keys[action.side], action.coord, action.ply, action.side, this.lifetime.signal);
          if (state.ply > action.ply) { await this.applyState(match, token, state, action.speech); return; }
          throw new GomokuWebError("move not confirmed", true);
        } catch (e) { error = e; }
        if (this.lifetime.signal.aborted) return;
        if (!retryable(error) && ![409, 400, 412, 422].includes(error?.code)) {
          match.pending = null;
          this.store.save(match, token);
          await this.sendText(this.ctx(match), "网页没有接受这一步，请查看棋盘再走。"); return;
        }
        try {
          const state = await this.web.state(match.roomId, this.lifetime.signal);
          if (state.ply > action.ply || state.result) { await this.applyState(match, token, state, action.speech); return; }
        } catch (e) {
          if (!retryable(e)) throw e;
        }
        if (!retryable(error)) {
          match.pending = null;
          this.store.save(match, token);
          await this.sendText(this.ctx(match), "网页棋局刚有变化，请查看棋盘再走。"); return;
        }
        if (attempt < 2) await this.delay(350 * (2 ** attempt), this.lifetime.signal);
      }
      await this.fallback(match, token);
    }
    if (this.lifetime.signal.aborted || match.moves.length !== action.ply || match.turn !== action.side) return;
    await this.applyMove(match, token, action.coord, action.side, action.speech || "");
  }

  async applyState(match, token, state, speechHint = "") {
    if (match.roomId !== state.id || state.revision < match.revision || state.ply < match.moves.length || match.ended) return;
    if (!match.moves.every((m, i) => sameMove(m, state.moves[i]))) throw new GomokuWebError("position changed");
    const incoming = state.moves.slice(match.moves.length);
    for (let k = 0; k < incoming.length; k++) {
      const move = incoming[k];
      await this.applyMove(match, token, move.coord, move.side, k === incoming.length - 1 ? speechHint : "");
      if (match.ended) return;
    }
    match.revision = state.revision;
    this.store.save(match, token);
    if (state.result && ENDED.has(state.result)) {
      const end = state.result === "draw" ? "棋盘已满，和棋。" : state.result === "closed" ? "网页对局已结束。" : `${sideLabel(state.result)}方获胜。`;
      await this.finish(match, token, end, false);
    }
  }

  async applyMove(match, token, coord, side, customSpeech = "") {
    const board = boardFromMoves(match.moves), i = point(coord);
    if (i < 0 || board[i] || match.turn !== side) throw new GomokuWebError("move order");
    const info = assessMove(board, coord, side);
    const pendingSpeech = match.pending && match.pending.ply === match.moves.length && match.pending.coord === coord && match.pending.side === side ? match.pending.speech || "" : "";
    const resolvedSpeech = customSpeech || pendingSpeech;
    board[i] = sideCode(side);
    const result = resultOf(board, i).result;
    match.moves.push({ coord, side });
    match.turn = otherSide(side);
    match.pending = null;
    match.turnSince = this.clock();
    match.nextAt = this.clock() + this.cadence();
    const ply = match.moves.length, ctx = this.ctx(match), seat = match.seats[side], nextSeat = match.seats[match.turn];
    const name = seat?.name || (seat?.bot ? "AI" : `${sideLabel(side)}方`);
    let speech = "";
    if (seat?.bot) {
      const pool = poolOf(seat.name);
      if (result) {
        speech = resolvedSpeech && /赢|胜|五连|收棋|承让|拿下|收官|完胜/.test(resolvedSpeech)
          ? resolvedSpeech
          : pickVariedLine(pool.winLines, match.recentRemarks, this.random);
      } else if (resolvedSpeech) {
        speech = resolvedSpeech;
      } else {
        const subPool = info?.critical ? pool.criticalMoves
          : (info?.attack >= 1200 ? pool.attackMoves : (ply <= 6 ? pool.earlyMoves : pool.midMoves));
        speech = pickVariedLine(subPool, match.recentRemarks, this.random);
      }
      rememberRemark(match, speech);
      if (!this.store.save(match, token)) return;
      const coordHint = !result && nextSeat && !nextSeat.bot && ply <= 4 ? "（直接回复坐标如 H8）" : "";
      const mentionUin = match.gid && !result && nextSeat && !nextSeat.bot ? nextSeat.uin : undefined;
      await this.sendText(ctx, `第 ${ply} 手 · ${name} ${coord}${speech ? ` · ${speech}` : ""}${coordHint}`, mentionUin);
    } else {
      const react = !result && nextSeat?.bot ? pickVariedLine(poolOf(nextSeat.name).reactLines, match.recentRemarks, this.random) : "";
      rememberRemark(match, react);
      if (!this.store.save(match, token)) return;
      await this.sendText(ctx, `第 ${ply} 手 · ${name} ${coord}${react ? ` · ${react}` : ""}`);
    }
    await this.board(ctx, match, board);
    if (speech && match.roomId && match.keys[side]) {
      this.web.message(match.roomId, match.keys[side], side, speech, `${match.matchId}-${ply}`, this.lifetime.signal).catch(() => {});
    }
    if (result) await this.finish(match, token, result === "draw" ? "棋盘已满，和棋。" : `${sideLabel(result)}方五连获胜。`, true, false);
  }

  async board(ctx, match, board = boardFromMoves(match.moves)) {
    const last = match.moves.at(-1)?.coord;
    if (!this.sendBoardBuffer && !this.sendBoard) { await this.sendText(ctx, textBoard(board, last)); return; }
    const pngBuf = renderBoardPng(board, last);
    const isOk = (sent) => sent !== false && sent?.status !== "failed" && (typeof sent?.retcode !== "number" || sent.retcode === 0);
    for (let attempt = 0; attempt < 3; attempt++) {
      let dir, file;
      try {
        const sent = this.sendBoardBuffer
          ? await this.sendBoardBuffer(ctx, pngBuf)
          : await (async () => {
              dir = await mkdtemp(join(tmpdir(), "qq-gomoku-"));
              file = join(dir, "board.png");
              await writeFile(file, pngBuf);
              return this.sendBoard(ctx, file);
            })();
        if (isOk(sent)) return;
      } catch {}
      finally {
        if (file) await unlink(file).catch(() => {});
        if (dir) await rmdir(dir).catch(() => {});
      }
      if (attempt < 2 && !this.lifetime.signal.aborted) {
        await this.delay(400 * (attempt + 1), this.lifetime.signal).catch(() => {});
      }
    }
    await this.sendText(ctx, `棋盘图刚刚卡了一下，最新一手是 ${last || "刚落子"}～`);
  }

  async finish(match, token, line, closeRoom = true, showBoard = true, { waiveCooldown = false, silent = false } = {}) {
    match.ended = true;
    this.abortThinking(match.scope);
    if (!this.store.clear(match.scope, token)) return;
    if (!waiveCooldown) {
      const until = this.clock() + GUEST_COOLDOWN;
      if (match.starter?.guest && match.starter.uin) this.store.setCooldown(match.starter.uin, until);
      for (const seat of Object.values(match.seats)) {
        if (seat?.guest && !seat.external) this.store.setCooldown(seat.uin, until);
      }
    }
    if (closeRoom && match.roomId && match.ownerKey) {
      this.web.end(match.roomId, match.ownerKey, this.lifetime.signal).catch(() => {});
    }
    if (!silent && line) await this.sendText(this.ctx(match), line);
    if (!silent && showBoard && match.moves.length) await this.board(this.ctx(match), match);
    if (this.onMatchEnd && match.moves?.length >= 2) {
      try {
        this.onMatchEnd({
          gid: match.gid, mode: match.mode, seats: match.seats,
          movesCount: match.moves.length, line: line || "棋局结束",
          difficulty: match.difficulty || "hell",
        });
      } catch {}
    }
  }

  async #runBotTurn(snap) {
    const ac = new AbortController();
    this.thinking.set(snap.scope, ac);
    const signal = AbortSignal.any([this.lifetime.signal, ac.signal]);
    try {
      const board = boardFromMoves(snap.moves);
      const res = await this.thinkMove({ ...snap, board, signal }).catch(() => ({ coord: null, say: "" }));
      if (signal.aborted) return;
      const cand = validMove(res?.coord);
      let finalCoord = cand && !board[point(cand)] ? cand : null;
      if (!finalCoord && normalizeDifficulty(snap.difficulty) === "hell" && isRapfiAvailable()) {
        const rapfiFallback = await queryRapfiMove({ board, side: snap.turn, timeoutMs: 2_200 }).catch(() => null);
        if (rapfiFallback?.coord && !board[point(rapfiFallback.coord)]) finalCoord = rapfiFallback.coord;
      }
      if (!finalCoord) finalCoord = chooseMove(board, snap.turn, { random: this.random, difficulty: snap.difficulty || "hell" });
      if (!finalCoord) return;
      await this.locked(snap.scope, async (cur, token) => {
        if (!cur || cur.ended || cur.paused || cur.matchId !== snap.matchId || cur.moves.length !== snap.ply || cur.turn !== snap.turn || cur.pending) return;
        if (res?.sessionId) {
          const actorUin = cur.seats?.[snap.turn]?.uin || "";
          if (actorUin) cur.modelSessionIds = { ...(cur.modelSessionIds ?? {}), [actorUin]: res.sessionId };
        }
        await this.play(cur, token, finalCoord, snap.turn, res?.say || "");
      });
    } finally {
      if (this.thinking.get(snap.scope) === ac) this.thinking.delete(snap.scope);
    }
  }

  async tick() {
    if (this.busy || this.lifetime.signal.aborted || !idOf(this.selfId())) return;
    this.busy = true;
    const asyncTasks = [];
    try {
      const now = this.clock(), me = idOf(this.selfId());
      const matches = this.store.list();
      const monitored = new Set();
      if (!this.lastTrim || now - this.lastTrim > 60_000) { this.store.trim(now); this.lastTrim = now; }
      for (const match of matches) {
        if (!match.opening && match.roomId && match.referee === me) {
          monitored.add(match.scope);
          if (!this.watchers.has(match.scope) && this.timer) this.monitor(match);
        }
        if (match.paused) continue;
        const seat = match.seats[match.turn];
        const needsActor = match.opening || match.pending ? match.referee === me || seat?.uin === me
          : (seat?.bot ? seat.uin === me && now >= match.nextAt : match.referee === me && now - match.turnSince >= HUMAN_TIMEOUT);
        if (!needsActor) continue;
        const token = this.store.lock(match.scope, now);
        if (!token) continue;
        let snap = null;
        try {
          const cur = this.store.read(match.scope);
          if (!cur || cur.matchId !== match.matchId || cur.paused) continue;
          if (cur.opening) { await this.finish(cur, token, "上次开局未完成，请重新开局。", true, false, { waiveCooldown: true }); continue; }
          if (cur.pending) {
            await this.sync(cur, token);
            if (!cur.ended && cur.pending) await this.resolvePending(cur, token);
            continue;
          }
          const actor = cur.seats[cur.turn];
          if (!actor?.bot) {
            if (cur.referee !== me || this.clock() - cur.turnSince < HUMAN_TIMEOUT) continue;
            const ply = cur.moves.length;
            await this.sync(cur, token);
            if (!cur.ended && cur.moves.length === ply) await this.finish(cur, token, `${sideLabel(cur.turn)}方八分钟未落子，按弃权结束。`);
          } else if (actor.uin === me && this.clock() >= cur.nextAt) {
            if (this.thinkMove && !this.thinking.has(cur.scope)) {
              snap = {
                scope: cur.scope, gid: cur.gid, matchId: cur.matchId, ply: cur.moves.length,
                turn: cur.turn, moves: cur.moves.map((m) => ({ ...m })), seats: structuredClone(cur.seats),
                starter: cur.starter ? { ...cur.starter } : null, recentRemarks: [...(cur.recentRemarks ?? [])],
                customModel: cur.customModel ? { ...cur.customModel } : null,
                modelSessionId: cur.modelSessionIds?.[actor.uin] ?? null,
                difficulty: cur.difficulty || "hell",
              };
              cur.nextAt = this.clock() + 105_000;
              this.store.save(cur, token);
            } else if (!this.thinkMove) {
              const coord = chooseMove(boardFromMoves(cur.moves), cur.turn, { random: this.random, difficulty: cur.difficulty || "hell" });
              if (coord) await this.play(cur, token, coord, cur.turn);
            }
          }
        } catch { /* Retry on the next tick, preserving the stored position. */ }
        finally { this.store.unlock(match.scope, token); }
        if (snap) asyncTasks.push(this.#runBotTurn(snap));
      }
      for (const [scope, task] of this.watchers) if (!monitored.has(scope)) task.abort.abort();
    } finally { this.busy = false; }
    if (asyncTasks.length) await Promise.allSettled(asyncTasks);
  }

  monitor(match) {
    const abort = new AbortController();
    const task = { abort, done: null };
    this.watchers.set(match.scope, task);
    task.done = this.watch(match, abort.signal).catch(() => {}).finally(() => this.watchers.delete(match.scope));
  }

  async watch(match, privateSignal) {
    let failures = 0;
    const signal = AbortSignal.any([this.lifetime.signal, privateSignal]);
    while (!signal.aborted) {
      const now = this.clock();
      try {
        for await (const state of this.web.events(match.roomId, AbortSignal.any([signal, AbortSignal.timeout(this.streamTimeoutMs)]))) {
          if (signal.aborted) return;
          const token = this.store.lock(match.scope, this.clock());
          if (!token) continue;
          try {
            const current = this.store.read(match.scope);
            if (!current || current.roomId !== match.roomId) return;
            if (!current.paused) await this.applyState(current, token, state);
            if (current.ended) return;
          } finally { this.store.unlock(match.scope, token); }
        }
      } catch { /* Reconnect on network errors/close. */ }
      if (signal.aborted) return;
      if (this.clock() - now >= 6_000) failures = 0;
      failures++;
      if (failures > 2) {
        await this.locked(match.scope, async (current, token) => {
          if (current?.roomId === match.roomId) await this.fallback(current, token);
        });
        return;
      }
      await this.delay(Math.min(6_000, 350 * (2 ** (failures - 1))), signal);
    }
  }

  start() {
    if (this.timer || this.lifetime.signal.aborted) return;
    const run = () => {
      if (this.ticking) return;
      this.ticking = this.tick().catch(() => {}).finally(() => { this.ticking = null; });
    };
    this.timer = setInterval(run, 300);
    this.timer.unref?.();
    run();
  }

  async stop() {
    this.lifetime.abort();
    for (const ac of this.thinking.values()) ac.abort();
    this.thinking.clear();
    clearInterval(this.timer);
    this.timer = null;
    await Promise.allSettled([this.ticking, ...[...this.watchers.values()].map((x) => x.done)]);
    this.store.close();
  }
}
