import { randomBytes } from "node:crypto";
import { boardFromMoves, coordOf, point, sideCode, sideName } from "./gomoku-engine.mjs";

export const SITE = "https://deepsleep.chat";
export const validRoomId = (id) => typeof id === "string" && /^[a-z0-9_-]{1,64}$/i.test(id);
export const makeSeatKey = () => randomBytes(24).toString("hex");
const API = "/api/v1/gomoku";
const invitePath = /^\/api\/v1\/gomoku(?:\/[A-Za-z0-9_-]+){2,5}$/;

export function roomLink(id, watch = false) {
  if (!validRoomId(id)) throw new Error("invalid gomoku room");
  return `${SITE}/gomoku/index.html?ID=${id}${watch ? "&watch=1" : ""}`;
}

export function readRoomLink(raw) {
  let url;
  try { url = new URL(raw); }
  catch { return { error: "请发一个完整的五子棋房间链接。" }; }
  if (url.origin !== SITE || url.username || url.password) return { error: "只接收 deepsleep.chat 的五子棋房间。" };
  if (invitePath.test(url.pathname)) {
    for (const name of ["move", "ply"]) url.searchParams.delete(name);
    return { invitation: url.pathname + url.search };
  }
  if (!/^\/gomoku(?:\/|$)/i.test(url.pathname)) return { error: "这不是五子棋房间链接。" };
  if (url.searchParams.has("watch")) return { error: "这是只读观战链接，请发房间或 AI 邀请链接。" };
  const id = url.searchParams.get("ID") ?? url.searchParams.get("id") ?? /^\/gomoku\/([a-z0-9_-]+)\/?$/i.exec(url.pathname)?.[1];
  if (!validRoomId(id)) return { error: "这是五子棋首页或无效房间，请发含房间号的对弈链接。" };
  return { id };
}

export class GomokuWebError extends Error {
  constructor(code, retryable = false) {
    super("gomoku site request failed");
    this.code = code;
    this.retryable = retryable;
  }
}

function sideOf(value) {
  const name = String(value ?? "").toLowerCase();
  if (name === "b" || name === "black") return "black";
  if (name === "w" || name === "white") return "white";
  return sideCode(value) ? sideName(value) : null;
}

export function readState(value, expectedId) {
  const state = value?.state ?? value;
  const id = state?.id ?? expectedId;
  if (!validRoomId(id) || (expectedId && id !== expectedId) || !Array.isArray(state?.moves)) throw new GomokuWebError("state");
  const ply = Number(state.ply), revision = Number(state.revision), turn = sideOf(state.turn);
  if (!Number.isSafeInteger(ply) || !Number.isSafeInteger(revision) || ply < 0 || revision < 0 || ply !== state.moves.length || ply > 225) throw new GomokuWebError("state");
  const moves = state.moves.map((move, i) => ({
    coord: coordOf(point(typeof move === "string" ? move : move?.coord)),
    side: sideOf(move?.side) ?? (i % 2 === 0 ? "black" : "white"),
  }));
  try { boardFromMoves(moves); }
  catch { throw new GomokuWebError("state"); }
  if (moves.some((move, i) => move.side !== (i % 2 === 0 ? "black" : "white"))) throw new GomokuWebError("state");
  const result = state.result ? sideOf(state.result) ?? (state.result === "draw" ? "draw" : "closed") : null;
  if (!result && turn !== (ply % 2 === 0 ? "black" : "white")) throw new GomokuWebError("state");
  return { id, ply, revision, turn, result, moves, manualDisabled: state.manualDisabled === true, multiplayerDisabled: state.multiplayerDisabled === true };
}

export class GomokuWeb {
  constructor({ fetch: fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async request(path, body, signal) {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const effective = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const response = await this.fetchPath(path, body, effective);
    try {
      return JSON.parse(await this.readText(response, effective));
    } catch (error) {
      if (error instanceof GomokuWebError) throw error;
      throw new GomokuWebError(timeout.aborted ? "timeout" : "response", timeout.aborted);
    }
  }

  async readText(response, signal) {
    const reader = response.body?.getReader?.();
    if (!reader) throw new GomokuWebError("response");
    const decoder = new TextDecoder();
    let bytes = 0, text = "";
    try {
      while (true) {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        bytes += value.byteLength;
        if (bytes > 1_048_576) throw new GomokuWebError("response");
        text += decoder.decode(value, { stream: true });
      }
    } finally { await reader.cancel().catch(() => {}); }
  }

  async fetchPath(path, body, signal) {
    const options = body === undefined ? { method: "GET" } : {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    };
    let response;
    try {
      response = await this.fetch(`${SITE}${API}${path}`, { ...options, redirect: "manual", credentials: "omit", signal });
    } catch { throw new GomokuWebError("network", !signal?.aborted || signal?.reason?.name === "TimeoutError"); }
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel?.().catch(() => {});
      throw new GomokuWebError(response.status, response.status >= 500 || response.status === 408 || response.status === 429);
    }
    return response;
  }

  path(id, op = "") {
    if (!validRoomId(id)) throw new GomokuWebError("room");
    return `/${id}${op}`;
  }

  seat(response, id) {
    const side = sideOf(response?.side);
    if (!side) throw new GomokuWebError("seat");
    return { side, owner: response.owner === true, state: readState(response, id) };
  }

  async create(key, signal) { return this.seat(await this.request("", { key }, signal)); }
  async join(id, key, signal) { return this.seat(await this.request(this.path(id, "/join"), { key }, signal), id); }
  async state(id, signal) { return readState(await this.request(this.path(id), undefined, signal), id); }
  async mode(id, key, mode, signal) { return this.request(this.path(id, "/mode"), { key, mode }, signal); }
  async signature(id, key, side, name, signal) { return this.request(this.path(id, "/signature"), { key, side, name }, signal); }
  async move(id, key, coord, ply, side, signal) {
    return readState(await this.request(this.path(id, "/move"), { key, coord, ply, side }, signal), id);
  }
  async message(id, key, side, message, request_id, signal) {
    return this.request(this.path(id, "/message"), { key, side, message, request_id }, signal);
  }
  async invite(id, key, side, signal) { return this.request(this.path(id, "/invite"), { key, side }, signal); }
  async invitation(path, action, signal) {
    const url = new URL(path, SITE);
    if (url.origin !== SITE || !invitePath.test(url.pathname)) throw new GomokuWebError("invitation");
    for (const name of ["move", "ply"]) url.searchParams.delete(name);
    if (action) {
      url.searchParams.set("move", action.coord);
      url.searchParams.set("ply", String(action.ply));
    }
    const response = await this.request(url.pathname.slice(API.length) + url.search, undefined, signal);
    return this.seat(response, action?.roomId);
  }
  async end(id, key, signal) { return this.request(this.path(id, "/end"), { key }, signal); }

  async *events(id, signal) {
    const response = await this.fetchPath(this.path(id, "/events"), undefined, signal);
    const reader = response.body?.getReader?.();
    if (!reader) throw new GomokuWebError("stream", true);
    const decoder = new TextDecoder();
    let pending = "", data = [], previous = -1;
    try {
      while (true) {
        signal?.throwIfAborted();
        const { done, value } = await reader.read();
        if (done) return;
        pending += decoder.decode(value, { stream: true });
        if (pending.length > 1_048_576) throw new GomokuWebError("stream", true);
        let end;
        while ((end = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, end).replace(/\r$/, "");
          pending = pending.slice(end + 1);
          if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
          else if (!line && data.length) {
            const payload = data.join("\n"); data = [];
            try {
              const state = readState(JSON.parse(payload), id);
              if (state.revision > previous) { previous = state.revision; yield state; }
            } catch { /* The next valid revision can still be used. */ }
          }
        }
        if (data.reduce((count, part) => count + part.length, 0) > 1_048_576) throw new GomokuWebError("stream", true);
      }
    } finally { await reader.cancel().catch(() => {}); }
  }
}
