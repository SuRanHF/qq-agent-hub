import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HubPrivateControl, WebDashboard } from "../packages/core/src/index.mjs";
import { PermissionResolver } from "../packages/core/src/core/permission.mjs";
import { SessionManager } from "../packages/core/src/core/session-manager.mjs";
import { QueueLanes } from "../packages/core/src/core/queue-lanes.mjs";
import { DASHBOARD_HTML } from "../packages/core/src/hub/dashboard-ui.mjs";
import { isProactivePaused } from "../packages/core/src/shared/commands-ext.mjs";
import proactivePlugin from "../packages/core/src/shared/plugins/proactive.mjs";

const noopLog = { info() {}, warn() {}, error() {} };

function makeBot(dir, id, displayName, selfId, { owner = "10001", allowUsers = ["10001", "20001"], friends = [], proactiveTargets = [] } = {}) {
  const dataDir = join(dir, id);
  return {
    id,
    displayName,
    selfId,
    store: new SessionManager(dataDir, noopLog),
    lanes: new QueueLanes(noopLog),
    plugins: [],
    config: {
      botId: id,
      displayName,
      engine: { kind: "openai-api", model: "gpt-4o-mini", profile: "headless", chatProfile: "chat", groupProfile: "chat-media", guestProfile: "chat-media" },
      paths: { dataDir, hubDataDir: dir },
      policy: { owner, allowUsers, restrictedUsers: [] },
      plugins: [{ name: "proactive", enabled: true, options: { targets: proactiveTargets, familyFile: join(dir, "proactive-shared.json") } }],
    },
    transport: {
      connected: true,
      selfId,
      sendAction: async (action) => (action === "get_friend_list" ? { status: "ok", retcode: 0, data: friends } : { status: "ok", retcode: 0, data: {} }),
    },
  };
}

test("iOS 26 DASHBOARD_HTML compiles cleanly and contains zero emoji", () => {
  const m = DASHBOARD_HTML.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(m, "missing <script> in DASHBOARD_HTML");
  assert.doesNotThrow(() => new vm.Script(m[1]));
  assert.ok(DASHBOARD_HTML.includes("view-private"));
  assert.deepEqual(DASHBOARD_HTML.match(/\p{Extended_Pictographic}/gu) ?? [], [], "DASHBOARD_HTML must contain zero emoji");
});

test("HubPrivateControl enforces global/per-bot reply, tier, stranger default, proactive, mute, and /api/private", async () => {
  const dir = mkdtempSync(join(tmpdir(), "qq-hub-priv-"));
  try {
    const bot1 = makeBot(dir, "bot1", "Bot One", "90001", {
      friends: [
        { user_id: 10001, nickname: "Owner" },
        { user_id: 20001, nickname: "Friend A" },
        { user_id: 90002, nickname: "Bot Two" },
      ],
      proactiveTargets: ["p:10001"],
    });
    const bot2 = makeBot(dir, "bot2", "Bot Two", "90002", { proactiveTargets: ["p:10001"] });
    const pc = new HubPrivateControl({ filePath: join(dir, "hub-private.json"), bots: [bot1, bot2], log: noopLog });
    const hub = { privateControl: pc };
    bot1.hub = hub;
    bot2.hub = hub;

    const perm1 = new PermissionResolver({ config: bot1.config, dataDir: bot1.config.paths.dataDir, botId: "bot1", hub, log: noopLog });
    const perm2 = new PermissionResolver({ config: bot2.config, dataDir: bot2.config.paths.dataDir, botId: "bot2", hub, log: noopLog });

    // Stranger default toggle
    assert.equal(perm1.isUserAllowed({ user_id: 40001 }), false);
    pc.setStrangerDefault("chat_only");
    assert.equal(perm1.isUserAllowed({ user_id: 40001 }), true);
    assert.equal(perm1.resolve({ evt: { user_id: 40001 }, kind: "private", target: { user_id: 40001 } }).tier, "chat_only");

    // Global block + per-bot allow override
    pc.updateUser({ uin: "20001", reply: false, tier: "chat_only" });
    assert.equal(perm1.isUserAllowed({ user_id: 20001 }), false);
    assert.equal(perm2.isUserAllowed({ user_id: 20001 }), false);
    pc.updateUser({ uin: "20001", botId: "bot1", reply: true, tier: "owner_full" });
    assert.equal(perm1.isUserAllowed({ user_id: 20001 }), true);
    assert.equal(perm2.isUserAllowed({ user_id: 20001 }), false);
    assert.equal(perm1.resolve({ evt: { user_id: 20001 }, kind: "private", target: { user_id: 20001 } }).tier, "owner_full");

    // Owner protection guard
    const guard = pc.updateUser({ uin: "10001", reply: false, tier: "chat_only", proactive: false });
    assert.ok(guard.warning);
    assert.equal(perm1.isUserAllowed({ user_id: 10001 }), true);
    assert.equal(isProactivePaused(bot1, "p:10001"), true);

    // Proactive plugin integration
    const fired = [];
    const pro = proactivePlugin.setup({
      config: bot1.config,
      log: noopLog,
      options: {
        targets: ["p:10001"],
        windowStart: 0,
        windowEnd: 24,
        idleHours: 0,
        minGapHours: 0,
        jitterMin: 0,
        checkEveryMin: 0,
        familyGapMin: 0,
        afterglow: { enabled: false },
        familyFile: join(dir, "proactive-shared.json"),
      },
      run: async ({ key }) => { fired.push(key); return true; },
      paceOf: () => "default",
      ownerPresenceOf: () => null,
      privateControlOf: () => pc,
    });
    bot1.plugins.push({ name: "proactive", hooks: pro });
    pc.updateUser({ uin: "20001", botId: "bot1", proactive: true });
    await pro.tick({ now: Date.now() + 60_000 });
    assert.deepEqual(fired, ["p:20001"]);

    // HTTP API verification
    const dash = new WebDashboard({ port: 0, bots: [bot1, bot2], privateControl: pc, log: noopLog });
    const port = await dash.start();
    try {
      const base = `http://127.0.0.1:${port}`;
      const listRes = await (await fetch(`${base}/api/private?refresh=1`)).json();
      assert.equal(listRes.strangerDefault, "chat_only");
      assert.equal(listRes.items[0].isOwner, true);
      assert.equal(listRes.items.some((x) => x.uin === "90002"), false);

      const addRes = await (await fetch(`${base}/api/private`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "add_user", uin: "55667788" }),
      })).json();
      assert.equal(addRes.ok, true);
      assert.ok(addRes.items.some((x) => x.uin === "55667788"));

      await fetch(`${base}/api/private`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "mute", uin: "10001", botId: "bot1", minutes: 60 }),
      });
      assert.equal(bot1.store.isMuted("p:10001"), true);
      assert.equal(bot2.store.isMuted("p:10001"), false);

      const stateFile = join(bot1.config.paths.dataDir, "proactive", "state.json");
      writeFileSync(stateFile, JSON.stringify({ "p:10001": { lastSentAt: Date.now(), passStreak: 3, unanswered: 2 } }), "utf8");
      await fetch(`${base}/api/private`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "reset_proactive", uin: "10001", botId: "bot1" }),
      });
      assert.equal(JSON.parse(readFileSync(stateFile, "utf8"))["p:10001"].lastSentAt, 0);
    } finally {
      await dash.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
