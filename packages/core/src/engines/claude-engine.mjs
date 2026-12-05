import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readBotPersona } from "../shared/persona.mjs";
import { buildSharedMcpMap, killTree } from "./base-engine.mjs";

function cmpSemver(a, b) {
  const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** Find official Claude Desktop bundled claude.exe on Windows if present. */
export function findDesktopClaudeExe(localAppData = process.env.LOCALAPPDATA ?? "", appData = process.env.APPDATA ?? "") {
  if (process.platform !== "win32" && !localAppData && !appData) return null;
  const dirs = (p) => { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
  let best = null;
  const cdBase = join(localAppData, "Claude-Data");
  for (const app of dirs(cdBase).filter((n) => /^claude_/i.test(n))) {
    const ccRoot = join(cdBase, app, "claude-code");
    for (const ver of dirs(ccRoot).filter((n) => /^\d+(\.\d+)*$/.test(n))) {
      for (const h of dirs(join(ccRoot, ver))) {
        const exe = join(ccRoot, ver, h, "claude.exe");
        try {
          const mt = statSync(exe).mtimeMs;
          const c = best ? cmpSemver(ver, best.ver) : 1;
          if (c > 0 || (c === 0 && mt > best.mtime)) best = { exe, ver, mtime: mt };
        } catch {}
      }
    }
  }
  if (best) return best.exe;
  const legacy = join(appData, "Claude", "claude-code");
  for (const n of dirs(legacy)) {
    const exe = join(legacy, n, "claude.exe");
    try { const mt = statSync(exe).mtimeMs; if (!best || mt > best.mtime) best = { exe, ver: n, mtime: mt }; } catch {}
  }
  return best?.exe ?? null;
}

export function resolveClaudeExe(cfg = {}) {
  const want = String(cfg.claudeExe ?? "").trim();
  if (want && want.toLowerCase() !== "auto") {
    if (want.toLowerCase() === "desktop") {
      const exe = findDesktopClaudeExe();
      return exe ? { exe, shell: false } : { error: "Desktop claude.exe not found (%LOCALAPPDATA%\\Claude-Data)" };
    }
    return existsSync(want) ? { exe: want, shell: !/\.exe$/i.test(want) } : { error: `claudeExe not found: ${want}` };
  }
  const exe = findDesktopClaudeExe();
  return exe ? { exe, shell: false } : { exe: "claude", shell: process.platform === "win32" };
}

/** Claude Code CLI engine adapter with per-tier tool isolation and dynamic plugin MCP injection. */
export class ClaudeEngine {
  constructor(fullConfig, log) {
    this.full = fullConfig;
    this.cfg = fullConfig.engine ?? fullConfig.dsh ?? {};
    this.paths = fullConfig.paths ?? {};
    this.pluginManager = fullConfig.pluginManager ?? null;
    this.log = log;
    this.children = new Set();
  }

  #buildMcpBundle({ scope, ownerly, tier, profile, onlySafe = false }) {
    const dataDir = this.paths.dataDir ?? join(this.cfg.cwd ?? ".", "data");
    mkdirSync(dataDir, { recursive: true });
    const file = join(dataDir, `mcp-claude-${onlySafe ? "safe-" : ""}${String(scope || "owner").replace(/[^\w-]/g, "_")}.json`);
    const servers = buildSharedMcpMap({
      bridgeRoot: this.paths.bridgeRoot ?? resolve("."),
      dshQqRoot: this.paths.dshQqRoot ?? resolve("."),
      homeDir: this.paths.homeDir ?? this.cfg.cwd ?? resolve("."),
      dataDir,
      hubDataDir: this.paths.hubDataDir,
      scope,
      ownerly,
      tier,
      profile,
      botId: this.full?.botId ?? "",
      botConfig: this.full,
      pluginManager: this.pluginManager,
    });
    const mcpServers = {};
    const safeNames = [];
    for (const [k, s] of Object.entries(servers)) {
      if (onlySafe && !s.safeInRestricted) continue;
      if (s.safeInRestricted) safeNames.push(k);
      mcpServers[k] = { type: "stdio", command: s.command, args: s.args, env: s.env };
    }
    if (!Object.keys(mcpServers).length) return { file: null, allowedPatterns: [] };
    writeFileSync(file, JSON.stringify({ mcpServers }, null, 2) + "\n", "utf8");
    const allowedPatterns = Object.keys(mcpServers).map((name) => `mcp__${name}__*`);
    return { file, allowedPatterns, safeNames };
  }

  #ensurePersonaFile() {
    if (this.cfg.personaFile && existsSync(this.cfg.personaFile)) return String(this.cfg.personaFile);
    const txt = readBotPersona(this.full);
    if (!txt) return "";
    const dataDir = this.paths.dataDir ?? join(this.cfg.cwd ?? ".", "data");
    mkdirSync(dataDir, { recursive: true });
    const f = join(dataDir, "resolved-persona.md");
    writeFileSync(f, txt, "utf8");
    return f;
  }

  buildArgs({ sessionId, tier, shell, modelOverride, effortOverride, benchmark = false, mcpFile = null, allowedPatterns = [], visionDir = null }) {
    const args = ["-p", "--output-format", "json"];
    if (!benchmark && sessionId) args.push("--resume", sessionId);
    const model = modelOverride || this.cfg.model;
    if (model) args.push("--model", String(model));
    const effort = effortOverride || this.cfg.claudeEffort;
    if (effort) args.push("--effort", String(effort));
    const personaFile = this.#ensurePersonaFile();
    if (personaFile) args.push("--system-prompt-file", personaFile);

    const empty = shell ? '""' : "";
    if (benchmark || tier === "chat_only") {
      if (benchmark) args.push("--no-session-persistence");
      args.push("--disable-slash-commands", "--strict-mcp-config", "--setting-sources", empty, "--tools", empty);
      if (!benchmark && mcpFile && allowedPatterns.length) {
        args.push("--mcp-config", mcpFile, "--allowedTools", allowedPatterns.join(","));
      }
      return args;
    }
    if (tier === "owner_full") {
      args.push("--permission-mode", "bypassPermissions", "--setting-sources", String(this.cfg.claudeSettingSources || "user,project,local"));
      if (visionDir) args.push("--add-dir", String(visionDir));
      if (mcpFile) args.push("--mcp-config", mcpFile);
      return args;
    }
    args.push("--strict-mcp-config", "--setting-sources", empty, "--tools", empty);
    if (mcpFile) args.push("--mcp-config", mcpFile);
    const mediaAllowed = allowedPatterns.filter((p) => p !== "mcp__web__*");
    if (mediaAllowed.length) args.push("--allowedTools", mediaAllowed.join(","));
    return args;
  }

  run({ sessionId, prompt, signal, tier = "chat_only", profile = "", grant = null, modelOverride, effortOverride, benchmark = false, scope, visionDir = null }) {
    const noTools = benchmark || grant?.preset === "none";
    const bin = resolveClaudeExe(this.cfg);
    if (bin.error) {
      return Promise.resolve({ sessionId: benchmark ? undefined : sessionId, finalText: benchmark ? "" : bin.error, exitCode: 1, timedOut: false, stderr: bin.error });
    }
    const effectiveTier = noTools ? "chat_only" : tier;
    const bundle = noTools
      ? { file: null, allowedPatterns: [] }
      : this.#buildMcpBundle({ scope, ownerly: effectiveTier === "owner_full", tier: effectiveTier, profile, onlySafe: effectiveTier === "chat_only" });
    const args = this.buildArgs({
      sessionId: benchmark ? undefined : sessionId, tier: effectiveTier, shell: Boolean(bin.shell),
      modelOverride, effortOverride, benchmark, mcpFile: bundle.file, allowedPatterns: bundle.allowedPatterns,
      visionDir: effectiveTier === "owner_full" ? visionDir : null,
    });

    return new Promise((done) => {
      const child = spawn(bin.exe, args, { cwd: this.cfg.cwd || process.cwd(), env: { ...process.env, ...(this.cfg.claudeEnv ?? {}) }, windowsHide: true, shell: bin.shell });
      this.children.add(child);
      let out = "", err = "", timedOut = false;
      const timer = setTimeout(() => { timedOut = true; killTree(child, this.log); }, this.cfg.timeoutMs ?? 900_000);
      const onAbort = () => killTree(child, this.log);
      signal?.addEventListener?.("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { out += d; });
      child.stderr.setEncoding("utf8"); child.stderr.on("data", (d) => { err = (err + d).slice(-4_000); });
      child.on("error", (e) => { clearTimeout(timer); this.children.delete(child); done({ sessionId, finalText: "", exitCode: null, timedOut, stderr: e.message }); });
      child.on("close", (code) => {
        clearTimeout(timer); this.children.delete(child); signal?.removeEventListener?.("abort", onAbort);
        if (sessionId && code !== 0 && /No conversation found with session ID/i.test(`${err}\n${out}`) && !signal?.aborted) {
          this.log?.warn?.("claude stale sessionId, retrying fresh");
          this.run({ sessionId: undefined, prompt, signal, tier, profile, grant, modelOverride, effortOverride, benchmark, scope, visionDir }).then(done);
          return;
        }
        let parsed = null; try { parsed = JSON.parse(out.trim()); } catch {}
        if (parsed?.is_error) {
          const why = String(parsed.result ?? "").trim();
          const needLogin = /not logged in|please run \/login/i.test(why);
          const isGroup = String(scope ?? "").startsWith("g:");
          if (why) this.log?.warn?.("claude upstream error:", why.slice(0, 160));
          const safeText = (benchmark || isGroup)
            ? ""
            : (needLogin ? "Claude CLI 尚未登录，请先在终端完成登录后重试。" : `Claude 出错：${why.slice(0, 120)}`);
          done({ sessionId: parsed?.session_id ?? sessionId, finalText: safeText, exitCode: code || 1, timedOut, stderr: why || err });
          return;
        }
        done({ sessionId: benchmark ? undefined : (parsed?.session_id ?? sessionId), finalText: String(parsed?.result ?? "").trim(), exitCode: code, timedOut, stderr: err, ...(signal?.aborted ? { reason: { kind: "aborted" } } : {}) });
      });
      child.stdin.end(String(prompt ?? ""));
    });
  }

  async stop() { for (const c of this.children) killTree(c, this.log); this.children.clear(); }
}
