import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHARED_DIR = resolve(HERE, "..", "shared");

/** Cross-platform process tree termination. */
export function killTree(child, log) {
  if (!child?.pid) return;
  try {
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
      killer.on("error", () => { try { child.kill("SIGKILL"); } catch {} });
    } else {
      child.kill("SIGKILL");
    }
  } catch (err) {
    log?.warn?.("killTree failed", String(err?.message ?? err));
  }
}

/**
 * Build core local MCP server map (`memory`, `web`, `image`) and merge plugin-provided MCP servers.
 * Core has ZERO static imports of optional plugins (`sing`, `memewiki`, etc.).
 */
export function buildSharedMcpMap({
  bridgeRoot,
  dshQqRoot,
  homeDir,
  dataDir,
  hubDataDir,
  scope,
  ownerly,
  botId = "",
  tier = "chat_only",
  profile = "",
  botConfig = null,
  pluginManager = null,
} = {}) {
  const resolvedHubData = resolve(hubDataDir || join(resolve(bridgeRoot || "."), "data", "hub"));
  const resolvedHome = resolve(homeDir || ".");
  const resolvedData = resolve(dataDir || join(resolvedHome, "data"));
  const resolvedRoot = resolve(dshQqRoot || bridgeRoot || ".");

  const baseEnv = {
    DSH_QQ_ROOT: resolvedRoot,
    DSH_QQ_HOME: resolvedHome,
    DSH_QQ_BOT_ID: String(botId || ""),
    DSH_QQ_SCOPE: String(scope ?? ""),
    DSH_QQ_OWNER: ownerly ? "1" : "0",
    QQ_HUB_DATA_DIR: resolvedHubData,
    IMAGE_OUT_DIR: join(resolvedData, "images"),
    DSH_GROUP_LOG_DB: join(resolvedHubData, "group-history.db"),
    ...(process.env.DSH_OWNER_PRESENCE_FILE ? { DSH_OWNER_PRESENCE_FILE: String(process.env.DSH_OWNER_PRESENCE_FILE) } : {}),
    ...(process.env.DSH_HUB_RELAY_URL ? { DSH_HUB_RELAY_URL: String(process.env.DSH_HUB_RELAY_URL) } : {}),
    ...(process.env.DSH_HUB_INTERNAL_TOKEN ? { DSH_HUB_INTERNAL_TOKEN: String(process.env.DSH_HUB_INTERNAL_TOKEN) } : {}),
  };

  const map = {
    image: {
      command: process.execPath,
      args: [join(SHARED_DIR, "mcp-image.js")],
      env: { ...baseEnv, ...(ownerly ? { IMAGE_NSFW: "1" } : {}) },
      safeInRestricted: false,
    },
    memory: {
      command: process.execPath,
      args: [join(SHARED_DIR, "mcp-memory.js")],
      env: { ...baseEnv },
      safeInRestricted: true,
    },
    web: {
      command: process.execPath,
      args: [join(SHARED_DIR, "mcp-web.js")],
      env: { ...baseEnv },
      safeInRestricted: false,
    },
  };

  if (pluginManager && typeof pluginManager.collectMcpServers === "function") {
    const pluginMcps = pluginManager.collectMcpServers(botId, {
      tier, profile, scope, ownerly, botId, botConfig,
      paths: { bridgeRoot, dshQqRoot: resolvedRoot, homeDir: resolvedHome, dataDir: resolvedData, hubDataDir: resolvedHubData },
      baseEnv,
    });
    for (const [name, srv] of Object.entries(pluginMcps)) {
      if (srv && srv.command) {
        map[name] = {
          command: srv.command,
          args: srv.args ?? [],
          env: { ...baseEnv, ...(srv.env ?? {}) },
          safeInRestricted: Boolean(srv.safeInRestricted),
        };
      }
    }
  }
  return map;
}

/** Tracks SHA-256 of the persona text bound to a sessionId so hot persona edits inject cleanly without resetting history. */
export class PersonaHashStore {
  constructor(filePath, log) {
    this.file = filePath;
    this.log = log;
    this.cache = null;
  }

  #read() {
    if (this.cache) return this.cache;
    try { this.cache = JSON.parse(readFileSync(this.file, "utf8")) ?? {}; } catch { this.cache = {}; }
    return this.cache;
  }

  sha(text) { return text ? createHash("sha256").update(String(text), "utf8").digest("hex") : null; }

  hasChanged(sessionId, personaText) {
    const cur = this.sha(personaText);
    if (!sessionId || !cur) return false;
    const prev = this.#read()[sessionId];
    return Boolean(prev && prev !== cur);
  }

  remember(sessionId, personaText) {
    const cur = this.sha(personaText);
    if (!sessionId || !cur) return;
    const map = this.#read();
    map[sessionId] = cur;
    const keys = Object.keys(map);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete map[k];
    try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(map), "utf8"); }
    catch (err) { this.log?.warn?.("persona hash save failed", String(err?.message ?? err)); }
  }
}
