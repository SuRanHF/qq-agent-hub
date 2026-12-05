import { EventEmitter } from "node:events";

/** OneBot v11 HTTP API transport fallback. */
export class OneBotHttp extends EventEmitter {
  constructor({ baseUrl, accessToken, log }) {
    super();
    this.baseUrl = String(baseUrl || "http://127.0.0.1:3000").replace(/\/+$/, "");
    this.accessToken = accessToken;
    this.log = log;
    this.selfId = null;
    this.connected = true;
  }

  start() { this.log.info("OneBot HTTP transport ready", this.baseUrl); this.emit("ready"); }
  stop() {}
  reconnectNow() { this.emit("ready"); }

  async sendAction(action, params = {}) {
    const headers = { "Content-Type": "application/json" };
    if (this.accessToken) headers.Authorization = `Bearer ${this.accessToken}`;
    const res = await fetch(`${this.baseUrl}/${action}`, { method: "POST", headers, body: JSON.stringify(params) });
    if (!res.ok) throw new Error(`HTTP ${res.status} on /${action}`);
    return await res.json();
  }
}
