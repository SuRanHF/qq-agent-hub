import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const CORE_ROOT = resolve(HERE, "..", "..");
export const WORKSPACE_ROOT = existsSync(resolve(CORE_ROOT, "..", "..", "package.json"))
  ? resolve(CORE_ROOT, "..", "..")
  : process.cwd();
export const BRIDGE_ROOT = WORKSPACE_ROOT;
export const DSH_QQ_ROOT = WORKSPACE_ROOT;

function defaultSnowlumaConfigDir() {
  return join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "SnowLuma", "data", "config");
}

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v) && typeof base[k] === "object" && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function defaults(homeDir, hubCfg = {}) {
  return {
    onebot: {
      mode: "ws",
      transport: "ws",
      wsUrl: "ws://127.0.0.1:3001",
      httpUrl: "http://127.0.0.1:5700",
      apiBase: "http://127.0.0.1:3000",
      accessToken: "",
      tokenFrom: "config",
      accessTokenEnv: "",
      snowlumaConfigDir: "",
      reconnectMs: 3_000,
    },
    engine: {
      kind: "openai-api",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      apiKeyEnv: "OPENAI_API_KEY",
      model: "gpt-4o-mini",
      temperature: 0.7,
      maxTokens: 1024,
      maxHistoryTurns: 20,
      profile: "chat",
      chatProfile: "chat",
      groupProfile: "chat-media",
      guestProfile: "chat-media",
      cwd: homeDir,
      timeoutMs: 120_000,
      idleTimeoutMs: 120_000,
      extraArgs: [],
    },
    persona: {
      file: "./persona.md",
      tailAnchor: "保持真人熟人口吻，短话空行分条，句末尽量不打句号。",
      quietMode: false,
      ownerTitle: hubCfg.ownerTitle || "主人",
      botRoleLabel: hubCfg.botRoleLabel || "伙伴",
    },
    policy: {
      allowUsers: [],
      allowGroups: [],
      groups: {},
      requireAtInGroup: true,
      defaultGroupMode: "at",
      commandPrefix: "/",
      owner: "",
      restrictedUsers: [],
      siblingBots: [],
      ignoreTriggers: ["#sl"],
      muteDefaultMinutes: 30,
      openGroups: true,
      blockGroups: [],
    },
    behavior: {
      maxReplyChars: 1_500,
      chunkSize: 400,
      lifecycleNotice: false,
      replyJitter: true,
      dashboardPort: hubCfg.dashboardPort ?? 3099,
      stickers: { autoFill: false, steal: true, stealProb: 0.6, stealMax: 200, useStolenProb: 0.4 },
      burst: { enabled: true },
      mood: { enabled: true, decayHours: 4 },
    },
    voice: { mode: "off", provider: "qwen", autoRatio: 0.35, autoMaxChars: 120 },
    asr: { enabled: false },
    plugins: [],
    paths: { dataDir: join(homeDir, "data"), logDir: join(homeDir, "logs") },
  };
}

/** Optional adapter for users running SnowLuma: auto-reads accessToken by matching wsUrl port. */
export function resolveOneBotToken(onebot = {}) {
  if (onebot.accessTokenEnv && process.env[onebot.accessTokenEnv]) {
    return String(process.env[onebot.accessTokenEnv]);
  }
  if (onebot.accessToken) return String(onebot.accessToken);
  if (onebot.tokenFrom !== "snowluma") return "";
  const dir = onebot.snowlumaConfigDir || defaultSnowlumaConfigDir();
  if (!dir || !existsSync(dir)) return "";
  let wantPort;
  try {
    const u = new URL(onebot.wsUrl);
    wantPort = Number(u.port) || (u.protocol === "wss:" ? 443 : 80);
  } catch { return ""; }
  const files = readdirSync(dir).filter((f) => /^onebot_\d+\.json$/.test(f)).sort();
  for (const f of files) {
    try {
      const cfg = JSON.parse(readFileSync(join(dir, f), "utf8"));
      const hit = (cfg.networks?.wsServers ?? []).find((s) => s.enable !== false && Number(s.port) === wantPort);
      const tok = hit?.accessToken ?? hit?.token;
      if (tok) return String(tok);
    } catch {}
  }
  return "";
}

export function resolveHubConfigPath({ configPath, cwd = process.cwd(), allowExampleFallback = false } = {}) {
  const candidates = [
    configPath,
    process.env.QQ_HUB_CONFIG,
    join(cwd, "hub.config.json"),
    join(WORKSPACE_ROOT, "hub.config.json"),
  ].filter(Boolean);
  for (const c of candidates) {
    const abs = isAbsolute(c) ? c : resolve(cwd, c);
    if (existsSync(abs)) return { file: abs, isExample: false };
  }
  if (allowExampleFallback) {
    const ex = join(WORKSPACE_ROOT, "templates", "hub.config.example.json");
    if (existsSync(ex)) return { file: ex, isExample: true };
  }
  return { file: resolve(cwd, "hub.config.json"), isExample: false };
}

export function loadHubConfig({ configPath, cwd = process.cwd(), allowExampleFallback = false } = {}) {
  const { file, isExample } = resolveHubConfigPath({ configPath, cwd, allowExampleFallback });
  if (!existsSync(file)) {
    throw new Error(`Hub config not found at ${file}. Run "qq-agent-hub init" (or npm run init) first.`);
  }
  const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const baseDir = isExample ? WORKSPACE_ROOT : dirname(file);
  const hubRaw = raw.hub ?? {};
  const hubDataDir = resolve(baseDir, hubRaw.dataDir || "./data/hub");
  const familyFile = resolve(baseDir, hubRaw.familyFile || "./config/family.json");
  const envDashPort = process.env.QQ_HUB_DASHBOARD_PORT;
  const dashboardPort = envDashPort !== undefined && envDashPort !== ""
    ? Number(envDashPort)
    : (hubRaw.dashboardPort !== undefined ? Number(hubRaw.dashboardPort) : 3099);
  const hub = {
    dataDir: hubDataDir,
    dashboardPort,
    familyFile,
    ownerTitle: String(hubRaw.ownerTitle || "主人"),
    botRoleLabel: String(hubRaw.botRoleLabel || "伙伴"),
    baseDir,
    configFile: file,
    isExample,
  };
  return {
    hub,
    bots: Array.isArray(raw.bots) ? raw.bots : [],
    plugins: Array.isArray(raw.plugins) ? raw.plugins : [],
    raw,
  };
}

export function buildBotConfig(botEntry, hubCtx, { createDirs = true, allowExampleFallback = false } = {}) {
  const baseDir = hubCtx.baseDir;
  let parsed = {};
  let configFile = "";
  if (botEntry.config && typeof botEntry.config === "object") {
    parsed = botEntry.config;
    configFile = hubCtx.configFile;
  } else {
    const rel = botEntry.configFile || `./bots/${botEntry.id}/config.json`;
    configFile = isAbsolute(rel) ? rel : resolve(baseDir, rel);
    if (existsSync(configFile)) {
      parsed = JSON.parse(readFileSync(configFile, "utf8").replace(/^\uFEFF/, ""));
    } else if (allowExampleFallback) {
      const ex = join(WORKSPACE_ROOT, "templates", "bot.config.example.json");
      if (existsSync(ex)) parsed = JSON.parse(readFileSync(ex, "utf8").replace(/^\uFEFF/, ""));
    }
  }

  const homeDir = botEntry.homeDir
    ? resolve(baseDir, botEntry.homeDir)
    : configFile && !configFile.endsWith("hub.config.json") && !configFile.endsWith("hub.config.example.json")
      ? dirname(configFile)
      : resolve(baseDir, "bots", String(botEntry.id || "bot1"));

  const cfg = merge(defaults(homeDir, hubCtx), parsed);
  // Normalize `engine` <-> `dsh` so all engine adapters read a single unified shape.
  const mergedEngine = merge(cfg.engine ?? {}, parsed.dsh ?? {});
  cfg.engine = mergedEngine;
  cfg.dsh = mergedEngine;

  cfg.botId = String(botEntry.id || parsed.botId || "bot1");
  cfg.displayName = String(botEntry.displayName || parsed.displayName || cfg.botId);
  cfg.file = configFile;

  cfg.paths.homeDir = homeDir;
  cfg.paths.bridgeRoot = WORKSPACE_ROOT;
  cfg.paths.workRoot = baseDir;
  cfg.paths.dshQqRoot = baseDir;
  cfg.paths.hubDataDir = hubCtx.dataDir;
  cfg.paths.dataDir = resolve(homeDir, cfg.paths.dataDir || "./data");
  cfg.paths.logDir = resolve(homeDir, cfg.paths.logDir || "./logs");
  cfg.paths.audioDir = cfg.paths.audioDir ? resolve(homeDir, cfg.paths.audioDir) : join(cfg.paths.dataDir, "audio");
  cfg.paths.familyFile = cfg.paths.familyFile ? resolve(homeDir, cfg.paths.familyFile) : hubCtx.familyFile;
  cfg.paths.shieldDb = join(hubCtx.dataDir, "shared-shield.db");
  cfg.groupFloor = { ...(cfg.groupFloor ?? {}), familyFile: cfg.paths.familyFile };

  cfg.engine.cwd = resolve(homeDir, cfg.engine.cwd || ".");
  if (cfg.persona?.file) {
    const pf = isAbsolute(cfg.persona.file) ? cfg.persona.file : resolve(homeDir, cfg.persona.file);
    cfg.persona.file = pf;
    if (!cfg.engine.personaFile) cfg.engine.personaFile = pf;
  } else if (cfg.engine.personaFile && !isAbsolute(cfg.engine.personaFile)) {
    cfg.engine.personaFile = resolve(homeDir, cfg.engine.personaFile);
  }

  cfg.behavior.stickers = cfg.behavior.stickers ?? {};
  cfg.behavior.stickers.root = cfg.behavior.stickers.root
    ? resolve(homeDir, String(cfg.behavior.stickers.root))
    : join(hubCtx.dataDir, "stickers");

  if (!cfg.onebot.accessToken) {
    cfg.onebot.accessToken = resolveOneBotToken(cfg.onebot);
  }

  if (createDirs) {
    mkdirSync(cfg.paths.dataDir, { recursive: true });
    mkdirSync(cfg.paths.logDir, { recursive: true });
    mkdirSync(hubCtx.dataDir, { recursive: true });
  }
  return { id: cfg.botId, displayName: cfg.displayName, config: cfg, configFile };
}

/** Load all enabled bot configurations from hub.config.json (supports `--only=bot1,bot2`). */
export function loadHubConfigs(onlyIds = null, opts = {}) {
  const manifest = loadHubConfig(opts);
  const filterSet = onlyIds?.length ? new Set(onlyIds.map((x) => x.toLowerCase())) : null;
  const loadedBots = manifest.bots
    .filter((b) => b && b.enabled !== false && (!filterSet || filterSet.has(String(b.id).toLowerCase())))
    .map((b) => buildBotConfig(b, manifest.hub, opts));
  return { manifest, bots: loadedBots };
}

export function persistPolicyGroups(config, log) {
  const file = config?.file;
  if (!file || !existsSync(file) || file.endsWith(".example.json")) return;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    if (Array.isArray(raw.bots)) return; // inline hub config stays untouched
    raw.policy = { ...(raw.policy ?? {}), groups: config.policy?.groups ?? {}, allowGroups: config.policy?.allowGroups ?? [] };
    writeFileSync(file, JSON.stringify(raw, null, 2) + "\n", "utf8");
    log?.info?.("policy groups saved", file);
  } catch (err) {
    log?.warn?.("policy groups save failed", String(err?.message ?? err));
  }
}
