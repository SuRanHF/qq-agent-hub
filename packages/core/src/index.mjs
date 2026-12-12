import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BotInstance } from "./bot-instance.mjs";
import { loadHubConfig, loadHubConfigs, persistPolicyGroups, resolveHubConfigPath } from "./core/config.mjs";
import { EventBus } from "./core/event-bus.mjs";
import { createLogger } from "./core/logger.mjs";
import { PluginManager } from "./core/plugin-manager.mjs";
import { claimInstance } from "./core/single-instance.mjs";
import { OpenAiApiEngine } from "./engines/openai-api-engine.mjs";
import { createRunner } from "./engines/registry.mjs";
import { createBackgroundJobs } from "./features/background-jobs-plugin.mjs";
import { FamilyMemory } from "./hub/family-memory.mjs";
import { GroupDirector } from "./hub/group-director.mjs";
import { WebDashboard } from "./hub/web-dashboard.mjs";
import { GroupHistory } from "./shared/group-history.mjs";
import { HubGroupControl } from "./shared/hub-group-control.mjs";
import { HubPrivateControl } from "./shared/hub-private-control.mjs";
import { Shield } from "./shared/shield.mjs";
import { VisionInbox } from "./transport/vision-inbox.mjs";

export {
  BotInstance,
  PluginManager,
  OpenAiApiEngine,
  createRunner,
  loadHubConfig,
  loadHubConfigs,
  resolveHubConfigPath,
  WebDashboard,
  FamilyMemory,
  GroupDirector,
  GroupHistory,
  HubGroupControl,
  HubPrivateControl,
  Shield,
  EventBus,
};

/**
 * Dry-run check of hub configuration, engines, and plugins without opening sockets or timers.
 */
export async function checkHub({ configPath, only = null, allowExampleFallback = true } = {}) {
  const { manifest, bots: botEntries } = loadHubConfigs(only, {
    configPath,
    createDirs: false,
    allowExampleFallback,
  });
  const warnings = [];
  const log = {
    info() {},
    warn(msg, detail) { warnings.push(detail ? `${msg} ${detail}` : String(msg)); },
    error(msg, detail) { warnings.push(detail ? `${msg} ${detail}` : String(msg)); },
  };
  const pluginManager = new PluginManager({
    pluginSpecs: manifest.plugins,
    baseDir: manifest.hub.baseDir,
    log,
  });
  const loadedPlugins = await pluginManager.loadAllHub({
    hubConfig: manifest,
    hubDataDir: manifest.hub.dataDir,
    checkOnly: true,
  });

  const checkedBots = botEntries.map((entry) => {
    const eng = entry.config.engine ?? {};
    const kind = String(eng.kind || "openai-api").toLowerCase();
    let ready = true;
    let note = "ok";
    if (["openai", "openai-api", "openai-compatible"].includes(kind)) {
      const hasKey = Boolean(eng.apiKey || process.env[eng.apiKeyEnv || "OPENAI_API_KEY"] || process.env.OPENAI_API_KEY);
      const isLocal = /^https?:\/\/(?:127\.0\.0\.1|localhost)/i.test(String(eng.baseUrl || ""));
      if (!hasKey && !isLocal) {
        ready = false;
        note = `missing API key (${eng.apiKeyEnv || "OPENAI_API_KEY"})`;
        warnings.push(`bot ${entry.id}: ${note}`);
      }
    }
    return {
      id: entry.id,
      displayName: entry.displayName,
      engine: kind,
      model: eng.model || "-",
      onebotMode: entry.config.onebot?.mode || "ws",
      ready,
      note,
    };
  });

  return {
    ok: true,
    configFile: manifest.hub.configFile,
    isExample: manifest.hub.isExample,
    hub: manifest.hub,
    bots: checkedBots,
    plugins: loadedPlugins.map((p) => ({ id: p.id, name: p.name, version: p.version })),
    failedPlugins: pluginManager.failed,
    warnings,
  };
}

/**
 * Boot the full QQ Agent Hub (or an in-process instance for integration tests).
 */
export async function startHub({
  configPath,
  only = null,
  dashboard = true,
  connect = true,
  claimLock = true,
  allowExampleFallback = false,
  backgroundIntervalMs = 15_000,
} = {}) {
  const { manifest, bots: botEntries } = loadHubConfigs(only, {
    configPath,
    createDirs: true,
    allowExampleFallback,
  });
  const hubDataDir = manifest.hub.dataDir;
  const log = createLogger(join(hubDataDir, "logs"), "hub.log", "[hub]");
  if (claimLock) claimInstance(hubDataDir, log, "hub.pid");

  const bus = new EventBus(log);
  const familyMemory = new FamilyMemory({
    hubDataDir,
    bots: botEntries.map((b) => ({ id: b.id, displayName: b.displayName })),
    ownerTitle: manifest.hub.ownerTitle,
    log,
  });
  const groupHistory = new GroupHistory(join(hubDataDir, "group-history.db"), log);
  const shield = new Shield({
    file: join(hubDataDir, "shared-shield.db"),
    owner: botEntries.map((b) => b.config.policy?.owner).find(Boolean) || "",
    botUins: () => botEntries.map((b) => b.config.policy?.selfId).filter(Boolean),
    log,
  });
  const visionInbox = new VisionInbox({ hubDataDir, log });

  const pluginManager = new PluginManager({
    pluginSpecs: manifest.plugins,
    baseDir: manifest.hub.baseDir,
    log,
  });

  const bots = [];
  const groupControl = new HubGroupControl({
    filePath: join(hubDataDir, "hub-groups.json"),
    bots,
    persistPolicyGroupsFn: (cfg) => persistPolicyGroups(cfg, log),
    log,
  });
  const privateControl = new HubPrivateControl({
    filePath: join(hubDataDir, "hub-private.json"),
    bots,
    familyFile: botEntries[0]?.config?.paths?.familyFile || "",
    log,
  });
  const groupDirector = new GroupDirector({
    bots,
    ownerUin: botEntries.map((b) => b.config.policy?.owner).find(Boolean) || "",
    groupControl,
    pluginManager,
    log,
  });

  const hubContext = {
    hubConfig: manifest,
    hubDataDir,
    bus,
    familyMemory,
    groupHistory,
    groupControl,
    privateControl,
    groupDirector,
    shield,
    visionInbox,
    pluginManager,
  };

  await pluginManager.loadAllHub({
    hub: hubContext,
    hubBots: bots,
    hubConfig: manifest,
    hubDataDir,
    bus,
    checkOnly: false,
  });

  for (const entry of botEntries) {
    const bot = new BotInstance({
      config: entry.config,
      configFile: entry.configFile,
      hub: hubContext,
      hubBots: bots,
      bus,
      pluginManager,
      familyMemory,
      groupHistory,
      groupDirector,
      groupControl,
      shield,
      visionInbox,
    });
    bots.push(bot);
  }
  groupDirector.setBots(bots);

  for (const bot of bots) {
    await bot.initPlugins();
  }
  await pluginManager.startHub();
  for (const bot of bots) {
    await bot.start({ connect });
  }

  let webDashboard = null;
  if (dashboard) {
    webDashboard = new WebDashboard({
      port: manifest.hub.dashboardPort,
      bots,
      familyMemory,
      groupControl,
      privateControl,
      pluginManager,
      hubConfigPath: manifest.hub.configFile,
      hubDataDir,
      bus,
      log,
    });
    await webDashboard.start();
  }

  const backgroundJobs = createBackgroundJobs({
    bots,
    pluginManager,
    intervalMs: backgroundIntervalMs,
    log,
  });
  backgroundJobs.start();

  const stop = async () => {
    backgroundJobs.stop();
    if (webDashboard) await webDashboard.stop();
    await Promise.allSettled(bots.map((b) => b.stop()));
    await pluginManager.stopHub();
    try { groupHistory.close?.(); } catch {}
    try { familyMemory.close?.(); } catch {}
    try { shield.close?.(); } catch {}
  };

  return {
    stop,
    hub: hubContext,
    bots,
    pluginManager,
    dashboard: webDashboard,
    backgroundJobs,
    bus,
    familyMemory,
    groupHistory,
    shield,
    groupControl,
    privateControl,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a.startsWith("--only="))?.slice(7);
  const only = onlyArg ? onlyArg.split(",").filter(Boolean) : null;
  if (args.includes("--check")) {
    const res = await checkHub({ only });
    console.log(JSON.stringify(res, null, 2));
  } else {
    const app = await startHub({ only });
    const shutdown = async () => {
      await app.stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  }
}
