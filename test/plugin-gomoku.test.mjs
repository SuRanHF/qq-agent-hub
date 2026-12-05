import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventBus } from "../packages/core/src/core/event-bus.mjs";
import gomokuPlugin from "../packages/plugin-gomoku/index.mjs";
import { chooseMove, emptyBoard } from "../packages/plugin-gomoku/src/gomoku-engine.mjs";

test("pure JS gomoku search picks valid moves without Rapfi binary", () => {
  const b = emptyBoard();
  const move = chooseMove(b, "black", { difficulty: "normal" });
  assert.match(move, /^[A-O](?:1[0-5]|[1-9])$/);
});

test("plugin-gomoku plays local group match without Rapfi and emits gomoku:match_end", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-gomoku-"));
  const bus = new EventBus();
  const endedEvents = [];
  bus.on("gomoku:match_end", (ev) => endedEvents.push(ev));

  const sentTexts = [];
  const sentBoards = [];
  const fakeBot = {
    id: "bot1",
    displayName: "ChessBot",
    selfId: "100000009",
    bus,
    sender: {
      sendText: async (target, kind, text) => { sentTexts.push(text); return { status: "ok", retcode: 0 }; },
      sendImageBuffer: async (target, kind, buf) => { sentBoards.push(buf.length); return { status: "ok", retcode: 0 }; },
    },
  };

  const hubHooks = await gomokuPlugin.setupHub({ hubDataDir: tmp, bus, options: {} });
  const botHooks = await gomokuPlugin.setupBot({
    bot: fakeBot,
    hubBots: [fakeBot],
    hubPlugin: hubHooks,
    config: { engine: { kind: "openai-api" }, policy: { selfId: "100000009", commandPrefix: "/" } },
    options: { offlineOnly: true, useModelThink: false, cadenceMs: 0 },
  });
  await botHooks.onBotStart();

  try {
    const mkCtx = (text) => ({
      kind: "group",
      target: { group_id: 777001 },
      evt: { group_id: 777001, user_id: 100000001, sender: { nickname: "Player1" }, message_id: Date.now() },
      parsed: { text },
      perm: { isOwner: true },
    });

    // Start game via preDispatch middleware
    let fellThrough = false;
    await botHooks.onPreDispatch(mkCtx("/五子棋 开局 人机 普通"), () => { fellThrough = true; });
    assert.equal(fellThrough, false);
    assert.ok(sentTexts.some((t) => /执黑/.test(t)));

    // Verify floor & proactive hooks lock while match is active
    const floorHint = botHooks.checkGroupFloor(mkCtx("hello"));
    assert.equal(floorHint.forceAllow, true);
    assert.equal(botHooks.canProactiveSpeak({ key: "g:777001" }), false);

    // Player plays H8, triggers move + AI tick/response
    await botHooks.onPreDispatch(mkCtx("H8"), () => {});
    assert.ok(sentTexts.some((t) => /H8/.test(t)));
    assert.ok(sentBoards.length > 0);

    // Wait briefly for AI reply or let controller tick compute next move
    await botHooks.controller.tick();
    await botHooks.onPreDispatch(mkCtx("/五子棋 认输"), () => {});
    assert.ok(sentTexts.some((t) => /认输|获胜/.test(t)));
    assert.equal(endedEvents.length, 1);
    assert.equal(endedEvents[0].botId, "bot1");
  } finally {
    await botHooks.onBotStop();
    await hubHooks.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});
