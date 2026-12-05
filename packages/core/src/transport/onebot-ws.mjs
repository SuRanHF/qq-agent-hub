import { EventEmitter } from "node:events";

/** OneBot v11 forward WebSocket client with auto-reconnect and optional dynamic token provider. */
export class OneBotWs extends EventEmitter {
  constructor({ url, accessToken, tokenProvider, reconnectMs = 3_000, log }) {
    super();
    this.url = url;
    this.accessToken = accessToken;
    this.tokenProvider = tokenProvider;
    this.reconnectMs = reconnectMs;
    this.log = log;
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
    this.stopped = false;
    this.connected = false;
    this.selfId = null;
    this.lastConnectedAt = null;
  }

  start() { this.stopped = false; this.#connect(); }
  stop() { this.stopped = true; try { this.ws?.close(); } catch {} this.ws = null; }
  reconnectNow() { try { this.ws?.close(); } catch {} }

  #connect() {
    if (this.stopped) return;
    if (this.tokenProvider) {
      try { const fresh = this.tokenProvider(); if (fresh) this.accessToken = fresh; } catch {}
    }
    const sep = this.url.includes("?") ? "&" : "?";
    const targetUrl = this.accessToken ? `${this.url}${sep}access_token=${encodeURIComponent(this.accessToken)}` : this.url;
    const headers = this.accessToken ? { Authorization: `Bearer ${this.accessToken}` } : {};
    let ws;
    try { ws = new WebSocket(targetUrl, { headers }); }
    catch (err) { this.log.error("WebSocket init failed:", err.message); setTimeout(() => this.#connect(), this.reconnectMs); return; }
    this.ws = ws;
    ws.addEventListener("open", () => {
      this.connected = true;
      this.lastConnectedAt = new Date().toISOString();
      this.log.info("connected to OneBot", this.url);
      this.emit("ready");
    });
    ws.addEventListener("message", (ev) => this.#onMessage(ev.data));
    ws.addEventListener("error", (ev) => this.log.warn("OneBot ws error:", ev?.message ?? "connection failed"));
    ws.addEventListener("close", (ev) => {
      this.connected = false;
      for (const [, p] of this.pending) p.reject(new Error(`ws closed (${ev.code})`));
      this.pending.clear();
      if (this.stopped) return;
      if (ev.code === 1006 && this.tokenProvider) {
        const fresh = this.tokenProvider();
        if (fresh && fresh !== this.accessToken) {
          this.accessToken = fresh;
          this.log.info("refreshed OneBot access token; reconnecting");
          setTimeout(() => this.#connect(), 200);
          return;
        }
      }
      this.log.warn(`OneBot ws closed (${ev.code}), reconnecting in ${this.reconnectMs}ms`);
      setTimeout(() => this.#connect(), this.reconnectMs);
    });
  }

  #onMessage(raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8")); } catch { return; }
    if (msg.self_id && !this.selfId) this.selfId = String(msg.self_id);
    if (msg.echo && this.pending.has(msg.echo)) {
      const p = this.pending.get(msg.echo);
      this.pending.delete(msg.echo);
      p.resolve(msg);
      return;
    }
    if (msg.post_type === "meta_event" && msg.meta_event_type === "heartbeat") return;
    if (msg.post_type) this.emit("event", msg);
  }

  sendAction(action, params = {}, timeoutMs = 30_000) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("OneBot ws is not connected"));
    }
    const echo = `a-${++this.seq}-${Date.now()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(new Error(`OneBot action ${action} timed out`)); }, timeoutMs);
      this.pending.set(echo, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
      this.ws.send(JSON.stringify({ action, params, echo }));
    });
  }
}
