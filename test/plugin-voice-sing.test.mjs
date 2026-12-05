import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventBus } from "../packages/core/src/core/event-bus.mjs";
import { SessionManager } from "../packages/core/src/core/session-manager.mjs";
import singPlugin, { resolveSingVenvPython } from "../packages/plugin-sing/index.mjs";
import { extractRequestedSong, isSingAsk, takeSingCoverMark } from "../packages/plugin-sing/src/sing-social.mjs";
import voicePlugin, { stripTags } from "../packages/plugin-voice/index.mjs";

test("plugin-voice handles TTS/ASR providers cleanly and degrades gracefully without native ASR", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-voice-"));
  try {
    assert.equal(stripTags("[laughing] 你好呀 [笑]"), "你好呀");
    const store = new SessionManager(tmp);
    const bot = { id: "bot1", store, config: { voice: { mode: "off", provider: "qwen" } } };
    const hooks = await voicePlugin.setupBot({
      bot,
      config: { policy: { commandPrefix: "/" }, voice: { mode: "off", provider: "qwen" }, paths: { dataDir: tmp, hubDataDir: tmp } },
    });

    assert.ok(hooks.provideTts());
    const asr = hooks.provideAsr();
    assert.ok(asr);
    const missing = await asr.transcribe(join(tmp, "missing.wav"));
    assert.equal(missing.text, "");

    const replies = [];
    await hooks.commands.voice("on", { key: "p:1", isOwner: true, reply: (t) => replies.push(t) });
    assert.match(replies[0], /on/);
    await hooks.commands.dialect("sh", { key: "p:1", isOwner: true, reply: (t) => replies.push(t) });
    assert.match(replies[1], /sh/);

    const contrib = await hooks.collectPromptContributions({ key: "p:1" });
    assert.ok(contrib.hints.some((h) => h.includes("语音标记")));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("plugin-sing resolves cross-platform python paths, MCP server, and queue hooks", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-sing-"));
  const bus = new EventBus();
  const bot = {
    id: "bot1",
    displayName: "SingerBot",
    bus,
    transport: { connected: false },
    config: { paths: { dataDir: tmp, hubDataDir: tmp, dshQqRoot: tmp }, voice: { sing: { mode: "original" } } },
  };

  assert.match(resolveSingVenvPython("/app/sing", "win32"), /Scripts[\\/]python\.exe$/);
  assert.match(resolveSingVenvPython("/app/sing", "linux"), /bin[\\/]python$/);
  assert.equal(isSingAsk("给我唱一首《晴天》吧"), true);
  assert.equal(isSingAsk("别唱了"), false);
  assert.equal(extractRequestedSong("唱一首晴天"), "晴天");
  assert.deepEqual(takeSingCoverMark("等我一下[唱歌:晴天]"), { text: "等我一下", song: "晴天" });

  const hubHooks = await singPlugin.setupHub({ hubBots: [bot], hubDataDir: tmp, bus });
  const botHooks = await singPlugin.setupBot({ bot, hubPlugin: hubHooks, config: bot.config });
  try {
    const mcps = botHooks.getMcpServers();
    assert.ok(mcps.sing);
    assert.equal(mcps.sing.env.SING_CACHE_DIR, join(tmp, "sing-cache"));

    let statusJson = null;
    const handled = await hubHooks.handleDashboardRoute(
      { method: "GET" },
      {},
      new URL("http://127.0.0.1/api/sing"),
      { json: (code, d) => { statusJson = { code, d }; } }
    );
    assert.equal(handled, true);
    assert.equal(statusJson.code, 200);
    assert.equal(statusJson.d.queue.queued, 0);
  } finally {
    await hubHooks.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});
