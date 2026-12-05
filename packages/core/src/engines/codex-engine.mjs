import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { GROUP_POLICY, toml } from "../shared/dsh/codex-group-policy.mjs";
import { readBotPersona } from "../shared/persona.mjs";
import { buildSharedMcpMap, killTree, PersonaHashStore } from "./base-engine.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GROUP_PREFIX = "codex-group:";
const GROUP_PREFIX_RE = /^codex-group:([0-9a-f-]{36})$/i;
const GROUP_SAFE_ITEMS = new Set(["agent_message", "reasoning", "user_message", "error"]);
const GROUP_OFF_FEATURES = [
  "shell_tool", "view_image", "image_generation", "multi_agent", "multi_agent_v2", "apps", "computer_use",
  "browser_use", "browser_use_external", "in_app_browser", "in_app_local_automation", "in_app_chat", "in_app_voice",
  "artifact", "code_mode", "code_mode_host", "js_repl", "goals", "hooks", "plugin_hooks", "memories",
  "skill_search", "request_permissions_tool", "sleep_tool", "tool_suggest", "skill_mcp_dependency_install",
];
const SAFE_PROVIDER_KEYS = new Set(["name", "wire_api", "base_url", "supports_websockets", "requires_openai_auth"]);
const LINGER_MS = 20_000;
const SETTLE_MS = 5_000;

export function findDesktopCodexExe(localAppData = process.env.LOCALAPPDATA ?? "") {
  if (process.platform !== "win32" && !localAppData) return null;
  const base = join(localAppData, "OpenAI", "Codex", "bin");
  let names = []; try { names = readdirSync(base); } catch { return null; }
  let best = null;
  for (const n of names) {
    const exe = join(base, n, "codex.exe");
    try { const mt = statSync(exe).mtimeMs; if (!best || mt > best.mtime) best = { exe, mtime: mt }; } catch {}
  }
  return best?.exe ?? null;
}

export function resolveCodexExe(cfg = {}) {
  const want = String(cfg.codexExe ?? "").trim();
  if (want && want.toLowerCase() !== "auto") {
    if (want.toLowerCase() === "desktop") { const exe = findDesktopCodexExe(); return exe ? { exe, shell: false } : { error: "Desktop codex.exe not found" }; }
    return existsSync(want) ? { exe: want, shell: !/\.exe$/i.test(want) } : { error: `codexExe not found: ${want}` };
  }
  const exe = findDesktopCodexExe();
  return exe ? { exe, shell: false } : { exe: "codex", shell: process.platform === "win32" };
}

function parseTomlScalar(raw) {
  const s = String(raw ?? "").trim();
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^"(?:[^"\\]|\\.)*"$/.test(s)) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (/^'[^']*'$/.test(s)) return s.slice(1, -1);
  return undefined;
}

/** Extract non-secret model_provider connection fields when `--ignore-user-config` is used in group mode. */
export function readUserProviderConfig(codexHome) {
  const file = join(codexHome || process.env.CODEX_HOME || join(homedir(), ".codex"), "config.toml");
  if (!existsSync(file)) return null;
  let txt = "";
  try { txt = readFileSync(file, "utf8"); } catch { return null; }
  let section = "";
  let providerId = "";
  const sectionFields = {};
  for (const rawLine of txt.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const sec = line.match(/^\[+([^\]]+)\]+$/);
    if (sec) { section = sec[1].trim(); continue; }
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kv) continue;
    const val = parseTomlScalar(kv[2].replace(/\s+#.*$/, ""));
    if (val === undefined) continue;
    if (!section && kv[1] === "model_provider" && typeof val === "string") providerId = val;
    if (section.startsWith("model_providers.") && SAFE_PROVIDER_KEYS.has(kv[1])) {
      const pid = section.slice("model_providers.".length);
      (sectionFields[pid] ??= {})[kv[1]] = val;
    }
  }
  if (!providerId || !sectionFields[providerId]) return null;
  return { id: providerId, config: sectionFields[providerId] };
}

/** Codex CLI engine adapter supporting restricted group threads, owner full-access, and dynamic MCPs. */
export class CodexEngine {
  constructor(fullConfig, log) {
    this.full = fullConfig;
    this.cfg = fullConfig.engine ?? fullConfig.dsh ?? {};
    this.paths = fullConfig.paths ?? {};
    this.pluginManager = fullConfig.pluginManager ?? null;
    this.log = log;
    this.codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
    this.personaHashes = new PersonaHashStore(join(this.paths.dataDir || join(this.cfg.cwd || ".", "data"), "persona-hash.json"), log);
    this.children = new Set();
    this.lingering = new Map();
  }

  groupCwd() { const dir = join(resolve(this.cfg.cwd || ".", this.cfg.groupRuntimeDir || "group-runtime"), "empty"); mkdirSync(dir, { recursive: true }); return dir; }
  readPersona() { return readBotPersona(this.full); }
  normalizeResumeId(raw) { const s = String(raw ?? "").trim(); const gm = GROUP_PREFIX_RE.exec(s); return gm ? gm[1] : (UUID_RE.test(s) ? s : null); }

  configFor({ restricted, persona, benchmark, noTools = benchmark, scope, ownerly, tier, profile }) {
    const c = { approval_policy: "never", project_doc_max_bytes: 0 };
    const botLabel = this.full?.displayName || "QQ 助手";
    const mcps = noTools ? {} : buildSharedMcpMap({
      bridgeRoot: this.paths.bridgeRoot ?? resolve("."),
      dshQqRoot: this.paths.dshQqRoot ?? resolve("."),
      homeDir: this.paths.homeDir ?? this.cfg.cwd ?? resolve("."),
      dataDir: this.paths.dataDir ?? join(this.cfg.cwd ?? ".", "data"),
      hubDataDir: this.paths.hubDataDir,
      scope,
      ownerly: restricted ? false : ownerly,
      tier: restricted ? "chat_only" : tier,
      profile,
      botId: this.full?.botId ?? "",
      botConfig: this.full,
      pluginManager: this.pluginManager,
    });
    const safeNames = new Set(Object.entries(mcps).filter(([, s]) => s.safeInRestricted).map(([k]) => k));

    if (restricted) {
      Object.assign(c, {
        sandbox_mode: "read-only",
        developer_instructions: (persona || `你是 ${botLabel}，自然简短地聊天。`) + (noTools ? "" : `\n\n${GROUP_POLICY}`),
        model_reasoning_effort: String(this.cfg.reasoningEffort ?? this.cfg.effort ?? "high"),
        web_search: "disabled",
        include_apps_instructions: false, include_environment_context: false, include_collaboration_mode_instructions: false,
        "skills.include_instructions": false, "skills.bundled.enabled": false, "agents.enabled": false,
        "memories.use_memories": false, "memories.generate_memories": false, "tools.update_plan.enabled": false,
        "tools.experimental_request_user_input.enabled": false, "plugins._default.enabled": false,
      });
      for (const f of GROUP_OFF_FEATURES) c[`features.${f}`] = false;
      if (!noTools) {
        for (const k of safeNames) c[`mcp_servers.${k}`] = { default_tools_approval_mode: "approve", command: mcps[k].command, args: mcps[k].args, env: mcps[k].env };
      }
      const prov = this.cfg.codexProvider ?? readUserProviderConfig(this.codexHome);
      if (prov?.id && /^[A-Za-z0-9_-]+$/.test(prov.id)) {
        c.model_provider = prov.id;
        if (prov.config && Object.keys(prov.config).length) c[`model_providers.${prov.id}`] = prov.config;
      }
    } else {
      Object.assign(c, {
        sandbox_mode: "danger-full-access", web_search: "live",
        ...(persona ? { developer_instructions: persona } : {}),
        model_reasoning_effort: String(this.cfg.reasoningEffort ?? this.cfg.effort ?? "high"),
      });
      for (const [name, srv] of Object.entries(mcps)) {
        c[`mcp_servers.${name}`] = { default_tools_approval_mode: "approve", command: srv.command, args: srv.args, env: srv.env };
      }
    }
    if (this.cfg.serviceTier) { c["features.fast_mode"] = true; c.service_tier = String(this.cfg.serviceTier); }
    return { config: c, safeServers: safeNames };
  }

  buildArgs({ resumeId, restricted, persona, override = {}, benchmark = false, noTools = benchmark, ephemeral = false, scope, ownerly, tier, profile, visionFiles = [] }) {
    const args = ["exec"];
    if (resumeId) args.push("resume");
    args.push("--json", "--skip-git-repo-check");
    if (!resumeId && !restricted) args.push("--approve-for-me");
    if (restricted) args.push("--ignore-user-config");
    if (benchmark || ephemeral) args.push("--ephemeral");
    if (!restricted && !noTools && Array.isArray(visionFiles)) {
      for (const vf of visionFiles) if (vf?.path) args.push("-i", String(vf.path));
    }
    const model = override.model || this.cfg.model;
    if (model) args.push("-m", String(model));
    const { config: cfgObj, safeServers } = this.configFor({ restricted, persona, benchmark, noTools, scope, ownerly, tier, profile });
    if (override.effort) cfgObj.model_reasoning_effort = String(override.effort);
    for (const [k, v] of Object.entries(cfgObj)) args.push("-c", `${k}=${toml(v)}`);
    if (resumeId) args.push(resumeId);
    args.push("-");
    return { args, safeServers };
  }

  async settle(threadId) {
    const prev = this.lingering.get(threadId);
    if (!prev) return;
    if ((await Promise.race([prev.exited, new Promise((r) => setTimeout(() => r("timeout"), SETTLE_MS))])) === "timeout") {
      killTree(prev.child, this.log);
      await Promise.race([prev.exited, new Promise((r) => setTimeout(r, 2_000))]);
    }
  }

  async run(opts = {}) {
    const benchmark = opts.benchmark === true;
    const noTools = benchmark || opts.grant?.preset === "none";
    const ownerFull = !noTools && opts.tier === "owner_full";
    const restricted = noTools || !ownerFull;
    const rawSid = typeof opts.sessionId === "string" ? opts.sessionId.trim() : "";
    const gm = GROUP_PREFIX_RE.exec(rawSid);
    let resumeId = null, keepId = null;
    if (!benchmark) {
      if (restricted) resumeId = gm ? gm[1] : null;
      else if (gm) keepId = rawSid;
      else if (UUID_RE.test(rawSid)) resumeId = rawSid;
    }
    const ephemeral = benchmark || Boolean(keepId);
    const persona = this.readPersona();
    let prompt = String(opts.prompt ?? "");
    if (resumeId && persona && this.personaHashes.hasChanged(resumeId, persona)) {
      prompt = `【设定更新】下面这份覆盖你之前收到的设定，以它为准：\n${persona}\n\n${prompt}`;
    }
    if (resumeId) await this.settle(resumeId);
    const onceOpts = (rid, p) => ({
      resumeId: rid, restricted, benchmark, noTools, ephemeral, prompt: p, persona, signal: opts.signal,
      scope: opts.scope, ownerly: ownerFull, tier: opts.tier, profile: opts.profile,
      visionFiles: opts.visionFiles ?? [], override: { model: opts.modelOverride, effort: opts.effortOverride },
    });
    let res = await this.#once(onceOpts(resumeId, prompt));
    if (resumeId && !res.started && !res.timedOut && !res.aborted && !opts.signal?.aborted) {
      res = await this.#once(onceOpts(null, String(opts.prompt ?? "")));
    }
    const tid = res.threadId ?? resumeId;
    if (!benchmark && tid && res.started) this.personaHashes.remember(tid, persona);
    if (!res.finalText && (res.exitCode || res.timedOut || res.errorMessage)) {
      this.log?.warn?.("codex turn empty/failed:", String(res.errorMessage || `code=${res.exitCode} timedOut=${res.timedOut}`).slice(0, 180));
    }
    const outSid = benchmark ? null : (keepId ?? (tid ? (restricted ? `${GROUP_PREFIX}${tid}` : tid) : null));
    return {
      sessionId: outSid, finalText: res.finalText, exitCode: res.exitCode,
      timedOut: res.timedOut, stderr: res.stderr,
      ...(res.errorMessage ? { errorEvent: { message: res.errorMessage } } : {}),
      ...(res.aborted ? { reason: { kind: "aborted" } } : {}),
    };
  }

  #once({ resumeId, restricted, benchmark, noTools = benchmark, ephemeral, prompt, persona, signal, override, scope, ownerly, tier, profile, visionFiles }) {
    const bin = resolveCodexExe(this.cfg);
    if (bin.error) return Promise.resolve({ threadId: null, finalText: "", exitCode: null, timedOut: false, started: true, errorMessage: bin.error, stderr: bin.error });
    const { args, safeServers } = this.buildArgs({ resumeId, restricted, persona, override, benchmark, noTools, ephemeral, scope, ownerly, tier, profile, visionFiles });
    const cwd = restricted ? this.groupCwd() : (this.cfg.cwd || process.cwd());
    const totalMs = restricted ? (this.cfg.groupTimeoutMs ?? 180_000) : (this.cfg.timeoutMs ?? 1_500_000);
    return new Promise((done) => {
      const child = spawn(bin.exe, args, { cwd, env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, shell: bin.shell });
      this.children.add(child);
      const st = { threadId: null, finalText: "", started: false, failed: false, timedOut: false, aborted: false, unsafe: false, errorMessage: null, stderr: "" };
      let buf = "", reported = false, exited = false, markExited;
      const exitedP = new Promise((r) => { markExited = r; });
      const kill = () => killTree(child, this.log);
      const timer = setTimeout(() => { st.timedOut = true; kill(); }, totalMs);
      const onAbort = () => { st.aborted = true; kill(); };
      signal?.addEventListener?.("abort", onAbort, { once: true });
      const report = (code, err) => {
        if (reported) return; reported = true; clearTimeout(timer); signal?.removeEventListener?.("abort", onAbort);
        done({ threadId: st.threadId, finalText: st.unsafe ? "" : st.finalText, exitCode: st.unsafe || st.failed ? (code || 1) : code, timedOut: st.timedOut, aborted: st.aborted, started: st.started, errorMessage: st.unsafe ? "群聊轮次试图调用工具" : (err ?? st.errorMessage), stderr: err ?? st.stderr });
      };
      const onLine = (line) => {
        if (!line.startsWith("{")) return;
        let evt; try { evt = JSON.parse(line); } catch { return; }
        const item = evt.item ?? {};
        if (evt.type === "thread.started" && evt.thread_id) st.threadId = evt.thread_id;
        else if (evt.type === "turn.started") st.started = true;
        else if (evt.type === "item.started" || evt.type === "item.completed") {
          if (item.type !== "error") st.started = true;
          const srv = String(item.server ?? "");
          const safeTool = !noTools && item.type === "mcp_tool_call" && (safeServers.has(srv) || /^(?:memory_|group_history_|sing_)/i.test(String(item.tool ?? item.name ?? "")));
          if (restricted && item.type && !GROUP_SAFE_ITEMS.has(item.type) && !safeTool) { st.unsafe = true; kill(); return; }
          if (evt.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") st.finalText = item.text;
        } else if (evt.type === "turn.completed" && !st.unsafe && !st.failed) {
          report(0, null);
          if (!exited) {
            const linger = setTimeout(kill, LINGER_MS); exitedP.then(() => clearTimeout(linger));
            if (st.threadId) { const ent = { child, exited: exitedP }; this.lingering.set(st.threadId, ent); exitedP.then(() => { if (this.lingering.get(st.threadId) === ent) this.lingering.delete(st.threadId); }); }
          }
        } else if (evt.type === "turn.failed" || evt.type === "error") {
          if (evt.type === "turn.failed") st.failed = true;
          st.errorMessage = String(evt.error?.message ?? evt.message ?? "Codex error");
        }
      };
      child.stdout.setEncoding("utf8"); child.stdout.on("data", (d) => { buf += d; for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) { onLine(buf.slice(0, i).trim()); buf = buf.slice(i + 1); } });
      child.stderr.setEncoding("utf8"); child.stderr.on("data", (d) => { st.stderr = (st.stderr + d).slice(-1_000); });
      child.on("error", (e) => { exited = true; markExited(); report(null, e.message); });
      child.on("close", (code) => { exited = true; this.children.delete(child); if (buf.trim()) onLine(buf.trim()); markExited(); report(code, null); });
      child.stdin.end(prompt);
    });
  }

  async stop() { for (const c of this.children) killTree(c, this.log); this.children.clear(); }
}
