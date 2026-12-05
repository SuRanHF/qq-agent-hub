import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { GROUP_POLICY } from "../shared/dsh/codex-group-policy.mjs";
import { readBotPersona } from "../shared/persona.mjs";
import { buildSharedMcpMap, killTree, PersonaHashStore } from "./base-engine.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f-]{27}$/i;
const GROUP_ID_RE = /^gemini-group:([0-9a-f]{8}-[0-9a-f-]{27})$/i;
const GROUP_DENY_RULES = ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "download_url(*)"];

export function resolveAgyBin(cfg = {}, env = process.env) {
  const explicit = String(cfg.agyBin ?? "").trim();
  if (explicit) {
    const abs = cfg.cwd ? resolve(cfg.cwd, explicit) : resolve(explicit);
    return existsSync(abs) ? { engine: "agy", exe: abs, shell: false } : { error: `agyBin not found: ${abs}` };
  }
  if (process.platform === "win32") {
    const local = env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    for (const exe of [join(local, "agy", "bin", "agy.exe"), join(local, "agy", "bin", "agy")]) {
      if (existsSync(exe)) return { engine: "agy", exe, shell: false };
    }
  } else {
    const unixCandidates = [
      join(homedir(), ".local", "bin", "agy"),
      "/usr/local/bin/agy",
    ];
    for (const exe of unixCandidates) {
      if (existsSync(exe)) return { engine: "agy", exe, shell: false };
    }
  }
  return { engine: "agy", exe: "agy", shell: process.platform === "win32" };
}

/** Normalize `model-effort` suffix and migrate deprecated model names. */
export function normalizeAgyModelAndEffort(rawModel, rawEffort) {
  let model = String(rawModel ?? "").trim();
  let effort = String(rawEffort ?? "").trim();
  const m = model.match(/^(.+?)-(low|medium|high|xhigh|max)$/i);
  if (m) {
    model = m[1];
    if (!effort) effort = m[2].toLowerCase();
  }
  if (/^gemini-3\.8-flash$/i.test(model)) model = "gemini-4-hydrogen";
  else if (/^gemini-4-argon$/i.test(model)) model = "gemini-4-carbon";
  return { model, effort };
}

/** Gemini / Antigravity CLI (`agy`) engine adapter with dynamic agent files & plugin MCP support. */
export class GeminiEngine {
  constructor(fullConfig, log) {
    this.full = fullConfig;
    this.cfg = fullConfig.engine ?? fullConfig.dsh ?? {};
    this.paths = fullConfig.paths ?? {};
    this.pluginManager = fullConfig.pluginManager ?? null;
    this.log = log;
    this.groupRuntimeDir = resolve(this.cfg.cwd || ".", this.cfg.groupRuntimeDir || "group-runtime");
    this.personaHashes = new PersonaHashStore(join(this.paths.dataDir || "data", "gemini-persona-hashes.json"), log);
    this.children = new Set();
  }

  readPersona() { return readBotPersona(this.full); }
  resolveResumeId(raw) { const s = String(raw ?? "").trim(); const gm = GROUP_ID_RE.exec(s); return gm ? gm[1] : (UUID_RE.test(s) ? s : undefined); }

  #agentSlug() {
    const raw = String(this.full?.botId || "bot").replace(/[^a-zA-Z0-9_-]/g, "");
    return raw || "bot";
  }

  ensureAgyRuntime(personaText) {
    const workspace = resolve(this.cfg.cwd || ".");
    const agentsBase = join(workspace, ".agents");
    const agentsDir = join(agentsBase, "agents");
    mkdirSync(agentsDir, { recursive: true });
    mkdirSync(this.groupRuntimeDir, { recursive: true });
    const slug = this.#agentSlug();
    const botName = this.full?.displayName || slug;
    const base = personaText || `你是 ${botName}，自然简短地聊天。`;
    writeFileSync(join(agentsDir, `${slug}.md`), `---\nname: ${slug}\ndescription: ${botName} full-access agent\nmainAgent: true\nsubagent: false\n---\n${base}\n`, "utf8");
    writeFileSync(join(agentsDir, `${slug}-group.md`), `---\nname: ${slug}-group\ndescription: ${botName} group chat-only agent\nmainAgent: true\nsubagent: false\ncommandExecutionPolicy: off\n---\n${base}\n\n${GROUP_POLICY}\n`, "utf8");
    const groupSettingsFile = join(this.groupRuntimeDir, "agy-group-settings.json");

    const mcpCfgFile = join(agentsBase, "mcp_config.json");
    let existing = { mcpServers: {} }; try { existing = JSON.parse(readFileSync(mcpCfgFile, "utf8")) ?? { mcpServers: {} }; } catch {}
    const shared = buildSharedMcpMap({
      bridgeRoot: this.paths.bridgeRoot ?? resolve("."),
      dshQqRoot: this.paths.dshQqRoot ?? resolve("."),
      homeDir: this.paths.homeDir ?? workspace,
      dataDir: this.paths.dataDir ?? join(workspace, "data"),
      hubDataDir: this.paths.hubDataDir,
      scope: "",
      ownerly: true,
      tier: "owner_full",
      botId: this.full?.botId ?? "",
      botConfig: this.full,
      pluginManager: this.pluginManager,
    });
    const merged = { ...(existing.mcpServers ?? {}) };
    const safeServers = new Set();
    for (const [k, s] of Object.entries(shared)) {
      if (s.safeInRestricted) safeServers.add(k);
      const staticEnv = { ...(s.env ?? {}) };
      delete staticEnv.DSH_QQ_SCOPE;
      delete staticEnv.DSH_QQ_OWNER;
      delete staticEnv.IMAGE_NSFW;
      delete staticEnv.DSH_HUB_INTERNAL_TOKEN;
      delete staticEnv.DSH_HUB_RELAY_URL;
      merged[k] = { command: s.command, args: s.args, env: staticEnv };
    }
    writeFileSync(mcpCfgFile, JSON.stringify({ mcpServers: merged }, null, 2) + "\n", "utf8");
    const extraDeny = Object.keys(merged).filter((k) => !safeServers.has(k)).map((k) => `mcp(${k}:*)`);
    writeFileSync(groupSettingsFile, JSON.stringify({ toolPermission: "strict", allowNonWorkspaceAccess: false, permissions: { deny: [...GROUP_DENY_RULES, ...extraDeny] } }, null, 2) + "\n", "utf8");
    return { workspace, groupSettingsFile, slug, safeServers };
  }

  buildAgyArgs({ restricted, resumeId, groupSettingsFile, slug, benchmark = false, noTools = benchmark, modelOverride, effortOverride, visionDir = null }) {
    const fullAgent = this.cfg.agyAgent || slug;
    const groupAgent = this.cfg.agyGroupAgent || `${slug}-group`;
    const args = ["--agent", noTools ? groupAgent : (restricted ? groupAgent : fullAgent), "--disable-slash-commands", "--input-format", "stream-json", "--output-format", "stream-json"];
    const { model, effort } = normalizeAgyModelAndEffort(modelOverride || this.cfg.model, effortOverride || this.cfg.effort);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (restricted) args.push("--settings", groupSettingsFile);
    else { args.push("--dangerously-skip-permissions"); if (visionDir) args.push("--add-dir", String(visionDir)); }
    if (!benchmark && Array.isArray(this.cfg.geminiExtraArgs)) args.push(...this.cfg.geminiExtraArgs.map(String));
    if (!benchmark && resumeId) args.push("--conversation", resumeId);
    return args;
  }

  async run(opts = {}) {
    const benchmark = opts.benchmark === true;
    const noTools = benchmark || opts.grant?.preset === "none";
    const ownerFull = !noTools && opts.tier === "owner_full";
    const restricted = noTools || !ownerFull;
    const bin = resolveAgyBin(this.cfg);
    if (bin.error) return { sessionId: opts.sessionId, finalText: benchmark ? "" : bin.error, exitCode: 1, timedOut: false, stderr: bin.error };
    const persona = this.readPersona();
    const resumeId = benchmark ? undefined : this.resolveResumeId(opts.sessionId);
    let prompt = String(opts.prompt ?? "");
    if (resumeId && persona && this.personaHashes.hasChanged(resumeId, persona)) prompt = `[系统通知：设定已更新，以当前为准]\n\n${prompt}`;
    const runtime = this.ensureAgyRuntime(persona);
    const sharedEnv = buildSharedMcpMap({
      bridgeRoot: this.paths.bridgeRoot ?? resolve("."),
      dshQqRoot: this.paths.dshQqRoot ?? resolve("."),
      homeDir: this.paths.homeDir ?? this.cfg.cwd ?? ".",
      dataDir: this.paths.dataDir ?? "data",
      hubDataDir: this.paths.hubDataDir,
      scope: opts.scope,
      ownerly: ownerFull,
      tier: opts.tier,
      botId: this.full?.botId ?? "",
      botConfig: this.full,
      pluginManager: this.pluginManager,
    });
    const mergedPluginEnv = Object.values(sharedEnv).reduce((acc, srv) => ({ ...acc, ...(srv.env ?? {}) }), {});
    const env = {
      ...process.env,
      ...mergedPluginEnv,
      ...(this.cfg.geminiEnv ?? {}),
      NO_PROXY: process.env.NO_PROXY || "127.0.0.1,localhost,::1",
    };
    const runOnce = (rid) => this.#runAgyOnce(bin.exe, {
      shell: Boolean(bin.shell), cwd: runtime.workspace, env, prompt, restricted, benchmark, noTools, signal: opts.signal,
      safeServers: runtime.safeServers,
      timeoutMs: opts.timeoutMs ?? this.cfg.timeoutMs ?? 240_000, idleMs: this.cfg.idleTimeoutMs ?? 180_000,
      args: this.buildAgyArgs({ restricted, resumeId: rid, groupSettingsFile: runtime.groupSettingsFile, slug: runtime.slug, benchmark, noTools, modelOverride: opts.modelOverride, effortOverride: opts.effortOverride, visionDir: ownerFull ? opts.visionDir : null }),
    });
    let res = await runOnce(resumeId);
    if (!res.ok && resumeId && /not found|no such conversation|unknown conversation|invalid.*conversation/i.test(res.errMsg)) res = await runOnce(undefined);
    const sid = res.sessionId ?? resumeId;
    if (!benchmark && res.ok && sid && persona) this.personaHashes.remember(sid, persona);
    return { sessionId: benchmark ? undefined : sid, finalText: res.ok ? res.text : "", exitCode: res.exitCode ?? (res.ok ? 0 : 1), timedOut: res.timedOut, stderr: res.stderr, ...(opts.signal?.aborted ? { reason: { kind: "aborted" } } : {}) };
  }

  #runAgyOnce(exe, { shell = false, cwd, env, args, prompt, timeoutMs, idleMs, signal, restricted, benchmark = false, noTools = benchmark, safeServers = new Set(["memory"]) }) {
    return new Promise((done) => {
      const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: shell || /\.(?:cmd|bat)$/i.test(exe) });
      this.children.add(child);
      const st = { sessionId: undefined, text: "", errMsg: "", stderr: "", timedOut: false, unsafe: false, sawResult: false, status: null };
      let settled = false, totalTimer = null, idleTimer = null;
      const kill = () => killTree(child, this.log);
      const resetIdle = () => { if (idleTimer) clearTimeout(idleTimer); if (idleMs > 0) idleTimer = setTimeout(() => { st.timedOut = true; kill(); }, idleMs); };
      const onAbort = () => { st.timedOut = true; kill(); };
      if (signal?.aborted) onAbort(); else signal?.addEventListener?.("abort", onAbort, { once: true });
      if (timeoutMs > 0) totalTimer = setTimeout(() => { st.timedOut = true; kill(); }, timeoutMs);
      resetIdle();
      const rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        const s = line.trim(); if (!s) return;
        let evt; try { evt = JSON.parse(s); } catch { return; }
        resetIdle();
        const cid = evt.conversation_id || evt.result?.conversation_id || evt.step_update?.conversation_id;
        if (typeof cid === "string" && cid.trim()) st.sessionId = cid.trim();
        const su = evt.step_update;
        const toolName = String(su?.tool_name ?? su?.name ?? su?.tool_call?.name ?? "");
        const toolSrv = String(su?.server ?? su?.mcp_server ?? "");
        const safeTool = !noTools && (safeServers.has(toolSrv) || /^(?:mcp__(?:memory|sing)__|memory_|group_history_|sing_)/i.test(toolName));
        if (evt.event === "step_update" && su?.step_type === "tool" && restricted && !safeTool) { st.unsafe = true; st.errMsg = "tool blocked"; kill(); }
        else if (evt.event === "result" && evt.result) { st.sawResult = true; st.status = evt.result.status; if (typeof evt.result.response === "string") st.text = evt.result.response.trim(); if (evt.result.error) st.errMsg = String(evt.result.error); }
      });
      child.stderr?.on("data", (d) => { st.stderr = (st.stderr + d.toString()).slice(-2_000); });
      const finish = (code, spawnErr) => {
        if (settled) return; settled = true; this.children.delete(child); rl.close();
        if (totalTimer) clearTimeout(totalTimer); if (idleTimer) clearTimeout(idleTimer); signal?.removeEventListener?.("abort", onAbort);
        const ok = !st.timedOut && !st.unsafe && code === 0 && (!st.sawResult || st.status === "SUCCESS");
        done({ ok, exitCode: code, timedOut: st.timedOut, stderr: st.stderr, text: ok ? st.text : "", sessionId: st.sessionId, errMsg: st.errMsg || spawnErr?.message || st.stderr.trim() });
      };
      child.on("error", (e) => finish(null, e));
      child.on("close", (c) => finish(c, null));
      child.stdin?.end(JSON.stringify({ event: "user", message: { content: prompt } }) + "\n");
    });
  }

  async stop() { for (const c of this.children) killTree(c, this.log); this.children.clear(); }
}
