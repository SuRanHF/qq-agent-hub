/**
 * 唱歌客户端：把 mcp-sing.js 当子进程起起来，用标准 MCP 协议调它的工具。
 *
 * 为什么不让桥直接 import：mcp-sing.js 是个 stdio MCP 服务器，顶层就 server.connect()，
 * import 进来会抢走 stdio。所以这里做客户端，spawn 它、说协议、拿结果。
 *
 * 用途：群里（codex/claude 受限轮次没有 MCP）也能搜真歌、真翻唱。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

class SingSession {
  constructor(nodeExe, script, env = process.env) {
    this.child = spawn(nodeExe, [script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env });
    this.buf = "";
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (d) => this.#onData(d));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (d) => { this.stderr = (this.stderr + d).slice(-2000); });
    this.child.on("exit", () => { for (const [, w] of this.pending) w.reject(new Error("sing server exited: " + this.stderr.slice(-200))); this.pending.clear(); });
  }

  #onData(chunk) {
    this.buf += chunk;
    const lines = this.buf.split("\n");
    this.buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && this.pending.has(msg.id)) {
        const w = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) w.reject(new Error(String(msg.error.message ?? "mcp error")));
        else w.resolve(msg.result);
      }
    }
  }

  #send(obj) { try { this.child.stdin.write(JSON.stringify(obj) + "\n"); } catch {} }

  request(method, params, timeoutMs = 60000) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error("mcp timeout " + method)); }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); res(v); },
        reject: (e) => { clearTimeout(timer); rej(e); },
      });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  async init() {
    await this.request("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "qq-agent-hub", version: "0.1.0" } }, 20000);
    this.#send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async callTool(name, args, timeoutMs) {
    const r = await this.request("tools/call", { name, arguments: args }, timeoutMs);
    const text = (r?.content ?? []).map((c) => c?.text ?? "").join("\n").trim();
    return text;
  }

  close() { try { this.child.stdin.end(); } catch {} try { this.child.kill(); } catch {} }
}

/**
 * 搜歌 + 真翻唱。
 * @param {{song:string, seconds?:number, mode?:"ai"|"original", nodeExe?:string, script?:string, log?:any}} opts
 * @returns {Promise<{ok:boolean, path?:string, title?:string, reason?:string}>}
 */
export async function singCover(opts) {
  const nodeExe = opts.nodeExe ?? process.execPath;
  const script = opts.script ?? join(HERE, "mcp-sing.js");
  if (!existsSync(script)) return { ok: false, reason: "mcp-sing.js 不存在" };
  const rootDir = opts.dshQqRoot
    ? resolve(opts.dshQqRoot)
    : resolve(HERE, "..");
  const singDir = opts.singDir ? resolve(opts.singDir) : resolve(HERE, "..", "python");
  const env = {
    ...process.env,
    DSH_QQ_ROOT: rootDir,
    SING_DIR: singDir,
    ...(opts.homeDir ? { DSH_QQ_HOME: resolve(opts.homeDir) } : {}),
    SING_CACHE_DIR: opts.cacheDir ? resolve(opts.cacheDir) : resolve(rootDir, "data", "sing-cache"),
  };
  const session = new SingSession(nodeExe, script, env);
  try {
    await session.init();
    const raw = await session.callTool("sing_cover", {
      song: String(opts.song ?? "").trim(),
      seconds: Math.min(90, Math.max(10, Number(opts.seconds) || 45)),
      mode: opts.mode ?? "ai",
    }, 8 * 60_000);
    let data = null;
    try { data = JSON.parse(raw); } catch {
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) { try { data = JSON.parse(m[0]); } catch {} }
    }
    if (!data) return { ok: false, reason: "返回不可解析: " + raw.slice(0, 120) };
    if (data.error) return { ok: false, reason: String(data.error).slice(0, 160) };
    if (!data.path || !existsSync(data.path)) return { ok: false, reason: "没有产出文件" };
    return { ok: true, path: data.path, title: data.title ?? opts.song, mode: data.mode };
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error).slice(0, 160) };
  } finally {
    session.close();
  }
}
