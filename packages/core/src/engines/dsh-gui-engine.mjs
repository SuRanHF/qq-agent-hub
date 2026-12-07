import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { readBotPersona, readPersona } from "../shared/persona.mjs";
import { readProfileMcp } from "../shared/profile-tools.mjs";
import { buildSharedMcpMap, killTree } from "./base-engine.mjs";

const GUI_ROUTE = "/gui-turn/turn";

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.reject(new Error("aborted"));
  return new Promise((done, fail) => {
    const onAbort = () => { clearTimeout(t); fail(new Error("aborted")); };
    const t = setTimeout(() => { signal?.removeEventListener?.("abort", onAbort); done(); }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

/** DeepSeek Harness (DSH) desktop GUI JSON interface + CLI fallback engine adapter. */
export class DshGuiEngine {
  constructor(fullConfig, log) {
    this.full = fullConfig;
    this.cfg = fullConfig.engine ?? fullConfig.dsh ?? {};
    this.paths = fullConfig.paths ?? {};
    this.pluginManager = fullConfig.pluginManager ?? null;
    this.log = log;
    this.inflight = 0;
  }

  isLocked() { return false; }
  tryReleaseLock() { return false; }
  async stop() {}

  async waitIdle(timeoutMs = 15_000) {
    const start = Date.now();
    while (this.inflight > 0 && Date.now() - start < timeoutMs) await new Promise((r) => setTimeout(r, 150));
  }

  resolveEndpoint() {
    const fallbackToken = String(this.cfg.guiToken ?? process.env.DSH_GUI_TURN_TOKEN ?? "").trim();
    if (this.cfg.guiUrl) {
      return { origin: String(this.cfg.guiUrl).replace(/\/+$/, ""), token: fallbackToken };
    }
    const list = [
      process.env.DSH_GUI_TURN_ENDPOINT,
      process.env.DSH_HOME && join(process.env.DSH_HOME, "gui-turn.endpoint.json"),
      join(homedir(), ".dsh", "gui-turn.endpoint.json"),
      process.env.DSH_HOME && join(process.env.DSH_HOME, "workspace-session-drag.endpoint.json"),
      join(homedir(), ".dsh", "workspace-session-drag.endpoint.json"),
    ].filter(Boolean);
    for (const f of list) {
      if (!existsSync(f)) continue;
      try {
        const j = JSON.parse(readFileSync(f, "utf8"));
        if (typeof j?.origin === "string" && j.origin.trim()) {
          const token = typeof j?.token === "string" && j.token.trim() ? j.token.trim() : fallbackToken;
          return { origin: j.origin.replace(/\/+$/, ""), token };
        }
      } catch {}
    }
    throw new Error("DSH desktop endpoint unavailable (not running or gui-turn disabled)");
  }

  resolveOrigin() {
    return this.resolveEndpoint().origin;
  }

  #buildMcpBundle({ tier, profile, scope, grant }) {
    if (grant?.preset === "none") return { servers: [], mediaPatterns: [] };
    const ownerFull = tier === "owner_full";
    const shared = buildSharedMcpMap({
      bridgeRoot: this.paths.bridgeRoot ?? resolve("."),
      dshQqRoot: this.paths.dshQqRoot ?? resolve("."),
      homeDir: this.paths.homeDir ?? this.cfg.cwd ?? resolve("."),
      dataDir: this.paths.dataDir ?? join(this.cfg.cwd ?? ".", "data"),
      hubDataDir: this.paths.hubDataDir,
      scope,
      ownerly: ownerFull,
      tier,
      profile,
      botId: this.full?.botId ?? "",
      botConfig: this.full,
      pluginManager: this.pluginManager,
    });
    const wanted = ownerFull ? Object.keys(shared) : Object.keys(shared).filter((k) => k !== "web");
    const base = readProfileMcp(profile).filter((s) => !wanted.includes(s.serverName) && s.serverName !== "web");
    const extra = wanted.map((name) => ({ serverName: name, transport: "stdio", command: shared[name].command, args: shared[name].args, env: shared[name].env }));
    const mediaPatterns = wanted.map((name) => `mcp__${name}__*`);
    return { servers: [...base, ...extra], mediaPatterns };
  }

  async run(opts = {}) {
    this.inflight += 1;
    try {
      if (String(this.cfg.transport ?? "gui").toLowerCase() === "cli") return await this.#runCli(opts);
      return await this.#runGui(opts);
    } finally { this.inflight = Math.max(0, this.inflight - 1); }
  }

  async #postTurn(origin, body, signal, token = "") {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(`${origin}${GUI_ROUTE}`, { method: "POST", headers, body: JSON.stringify(body), signal });
    const payload = await res.json().catch(() => null);
    if (!res.ok || !payload?.ok) return { ok: false, error: payload?.error?.message || `HTTP ${res.status}` };
    return { ok: true, value: payload.value ?? {} };
  }

  async #runGui({ sessionId, prompt, profile, signal, tier = "chat_only", scope = "", grant = null, images, visionFiles, benchmark = false }) {
    const cleanPrompt = String(prompt ?? "");
    if (!cleanPrompt.trim()) return { sessionId: sessionId ?? null, finalText: "", exitCode: 1, timedOut: false, stderr: "empty prompt" };
    const useProfile = String(profile || this.cfg.profile || "headless");
    const systemPrompt = readBotPersona(this.full) || readPersona(useProfile) || readPersona(this.cfg.profile);
    const timeoutMs = benchmark ? 120_000 : Math.max(5_000, Number(this.cfg.guiTimeoutMs) || 600_000);
    let origin, token = "";
    try { ({ origin, token } = this.resolveEndpoint()); } catch (err) { return { sessionId: sessionId ?? null, finalText: "", exitCode: 1, timedOut: false, stderr: err.message }; }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs + 30_000);
    const combinedSignal = signal ? AbortSignal.any([ctrl.signal, signal]) : ctrl.signal;
    const rawImages = visionFiles?.length ? visionFiles.map((v) => ({ mediaType: v.mediaType, data: v.data })) : images;
    const mcpBundle = benchmark ? { servers: [], mediaPatterns: [] } : this.#buildMcpBundle({ tier, profile: useProfile, scope, grant });
    const allowedTools = benchmark ? [] : grant?.preset === "none" ? [] : tier === "owner_full" ? ["*"] : mcpBundle.mediaPatterns;

    const makeBody = (sid) => ({
      ...(sid ? { sessionId: sid } : {}),
      prompt: cleanPrompt, cwd: this.cfg.cwd, requireWorkspace: true,
      ...(benchmark ? { benchmark: true } : rawImages?.length ? { images: rawImages } : {}),
      timeoutMs, ...(systemPrompt.trim() ? { systemPrompt } : {}),
      allowedTools, mcpServers: mcpBundle.servers,
    });

    try {
      let sid = benchmark ? undefined : sessionId;
      let res = await this.#postTurn(origin, makeBody(sid), combinedSignal, token);
      if (!res.ok) return { sessionId: sid ?? null, finalText: "", exitCode: 1, timedOut: false, stderr: res.error };
      sid = res.value.sessionId ?? sid ?? null;
      if (String(res.value.finalText ?? "").trim()) return { sessionId: sid, finalText: res.value.finalText, exitCode: 0, timedOut: false, stderr: "" };
      if (benchmark) return { sessionId: null, finalText: "", exitCode: 1, timedOut: false, stderr: "empty benchmark reply" };
      const waits = Array.isArray(this.cfg.guiRetryWaits) ? this.cfg.guiRetryWaits : [2_500, 8_000, 20_000];
      let lastReason = res.value.reason ?? "unknown";
      for (const ms of waits) {
        await sleepAbortable(ms, combinedSignal);
        const again = await this.#postTurn(origin, makeBody(sid ?? undefined), combinedSignal, token).catch(() => null);
        if (!again) continue;
        if (!again.ok) return { sessionId: sid, finalText: "", exitCode: 1, timedOut: false, stderr: again.error };
        sid = again.value.sessionId ?? sid;
        if (again.value.reason) lastReason = again.value.reason;
        if (String(again.value.finalText ?? "").trim()) return { sessionId: sid, finalText: again.value.finalText, exitCode: 0, timedOut: false, stderr: "" };
      }
      return { sessionId: sid, finalText: "", exitCode: 1, timedOut: false, stderr: `gui empty (${lastReason})` };
    } catch (err) {
      return { sessionId: sessionId ?? null, finalText: "", exitCode: 1, timedOut: combinedSignal.aborted, stderr: err?.message ?? String(err) };
    } finally { clearTimeout(timer); }
  }

  #runCli({ sessionId, prompt, profile, signal, benchmark = false }) {
    const exe = this.cfg.cmdScript || this.cfg.exe || "dsh";
    const args = [this.cfg.cliScript, profile && !benchmark && "--profile", profile && !benchmark && String(profile), sessionId && !benchmark && "--session", sessionId && !benchmark && String(sessionId)].filter(Boolean);
    if (Array.isArray(this.cfg.extraArgs)) args.push(...this.cfg.extraArgs.map(String));
    return new Promise((done) => {
      const child = spawn(exe, args, { cwd: this.cfg.cwd, env: { ...process.env }, shell: /\.(?:cmd|bat)$/i.test(exe) || exe === "dsh", windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
      let out = "", err = "", timedOut = false;
      const timer = setTimeout(() => { timedOut = true; killTree(child, this.log); }, this.cfg.timeoutMs ?? 900_000);
      const onAbort = () => killTree(child, this.log);
      signal?.addEventListener?.("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { out += d; });
      child.stderr.setEncoding("utf8"); child.stderr.on("data", (d) => { err = (err + d).slice(-2_000); });
      child.on("close", (code) => {
        clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort);
        done({ sessionId, finalText: out.trim(), exitCode: code, timedOut, stderr: err, ...(signal?.aborted ? { reason: { kind: "aborted" } } : {}) });
      });
      child.stdin.end(String(prompt ?? ""));
    });
  }
}
