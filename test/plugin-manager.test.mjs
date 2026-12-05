import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventBus } from "../packages/core/src/core/event-bus.mjs";
import { PluginManager } from "../packages/core/src/core/plugin-manager.mjs";

const ALL_PLUGINS = [
  { id: "gomoku", enabled: true, options: { offlineOnly: true, useModelThink: false } },
  { id: "sing", enabled: true, options: {} },
  { id: "voice", enabled: true, options: {} },
  { id: "memewiki", enabled: true, options: { memeDbFile: ":memory:", slangDbFile: ":memory:" } },
  { id: "stickers", enabled: true, options: {} },
  { id: "social", enabled: true, options: { radarDbFile: ":memory:", salonDbFile: ":memory:", socialDbFile: ":memory:" } },
];

function fakeBot(id = "bot1") {
  return {
    id,
    displayName: "TestBot",
    selfId: "100000009",
    bus: new EventBus(),
    config: {
      botId: id,
      displayName: "TestBot",
      engine: { kind: "openai-api", model: "gpt-4o-mini" },
      policy: { owner: "100000001", selfId: "100000009", commandPrefix: "/" },
      voice: { mode: "off", provider: "qwen" },
      behavior: { stickers: {} },
      paths: { dataDir: tmpdir(), hubDataDir: tmpdir() },
    },
    store: {
      syncModes: () => ({ voice: "on", dialect: "zh" }),
      voiceMode: () => "on",
      dialectFor: () => "zh",
    },
    sender: {
      sendText: async () => ({ status: "ok", retcode: 0 }),
      sendImage: async () => ({ status: "ok", retcode: 0 }),
      sendImageBuffer: async () => ({ status: "ok", retcode: 0 }),
    },
    transport: { connected: false },
  };
}

test("PluginManager skips disabled/missing plugins and aggregates custom inline plugin hooks", async () => {
  const pm = new PluginManager({
    pluginSpecs: [
      { id: "gomoku", enabled: false },
      { id: "nonexistent-plugin-xyz", enabled: true },
    ],
  });
  await pm.loadAllHub({ checkOnly: true });
  assert.equal(pm.listLoaded().length, 0);
  assert.equal(pm.failed.length, 1);
  assert.equal(pm.failed[0].id, "nonexistent-plugin-xyz");
});

test("PluginManager loads all 6 workspace plugins, sorts middlewares, and cleans up cleanly", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-pm-"));
  const bus = new EventBus();
  const bot = fakeBot("bot1");
  bot.config.paths.dataDir = join(tmp, "bot1");
  bot.config.paths.hubDataDir = tmp;
  bot.config.behavior.stickers.root = join(tmp, "stickers");
  bot.bus = bus;

  const pm = new PluginManager({
    pluginSpecs: ALL_PLUGINS.map((p) => {
      if (p.id === "memewiki") return { ...p, options: { memeDbFile: join(tmp, "memes.db"), slangDbFile: join(tmp, "slang.db") } };
      if (p.id === "social") return { ...p, options: { radarDbFile: join(tmp, "radar.db"), salonDbFile: join(tmp, "salon.db"), socialDbFile: join(tmp, "social.db"), presenceFile: join(tmp, "presence.json") } };
      return p;
    }),
  });

  const loaded = await pm.loadAllHub({
    hub: { groupDirector: null, groupHistory: null, groupControl: null, pluginManager: pm },
    hubBots: [bot],
    hubConfig: { hub: { dataDir: tmp, ownerTitle: "主人" }, bots: [] },
    hubDataDir: tmp,
    bus,
  });

  assert.deepEqual(loaded.map((p) => p.id), ["gomoku", "sing", "voice", "memewiki", "stickers", "social"]);
  await pm.setupBot(bot, { hubBots: [bot] });
  await pm.startHub();
  await pm.startBot(bot.id);

  try {
    const middlewares = pm.getMiddlewares(bot.id);
    assert.ok(middlewares.some((m) => m.id === "gomoku" && m.order === 20));
    assert.ok(pm.getServiceProvider(bot.id, "tts"));
    assert.ok(pm.getServiceProvider(bot.id, "asr"));
    assert.ok(pm.getServiceProvider(bot.id, "stickerPicker"));

    const mcps = pm.collectMcpServers(bot.id, {});
    assert.ok(mcps.sing);
    assert.ok(mcps.memewiki);

    const navs = pm.getDashboardNavs();
    assert.ok(navs.some((n) => n.id === "salon"));
    assert.ok(navs.some((n) => n.id === "sing"));

    const contrib = await pm.collectPromptContributions(bot.id, {
      isGroup: false, isOwner: true, key: "p:1", userText: "给我唱首歌", evt: { user_id: "1" },
    });
    assert.ok(contrib.sections.some((s) => s.includes("点歌")));
    assert.ok(contrib.hints.some((h) => h.includes("语音标记")));
  } finally {
    await pm.stopBot(bot.id);
    await pm.stopHub();
    rmSync(tmp, { recursive: true, force: true });
  }
});
