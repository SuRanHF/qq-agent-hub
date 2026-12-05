import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { EventBus } from "../packages/core/src/core/event-bus.mjs";
import memewikiPlugin from "../packages/plugin-memewiki/index.mjs";
import stickersPlugin from "../packages/plugin-stickers/index.mjs";
import { normalizeTag } from "../packages/plugin-stickers/src/sticker-library.mjs";
import socialPlugin from "../packages/plugin-social/index.mjs";

test("plugin-memewiki stores, looks up, blocks slang, and injects prompt hits", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-meme-"));
  const hubHooks = await memewikiPlugin.setupHub({
    hubDataDir: tmp,
    options: { memeDbFile: join(tmp, "memes.db"), slangDbFile: join(tmp, "slang.db") },
  });
  hubHooks.memeWiki.upsert({ title: "尊嘟假嘟", usage: "怀疑又带点调侃时回一句", summary: "「真的假的」谐音梗" });
  const bot = { id: "bot1", displayName: "MemeBot" };
  const botHooks = await memewikiPlugin.setupBot({ bot, hubPlugin: hubHooks, config: { policy: { commandPrefix: "/" } } });

  try {
    const replies = [];
    await botHooks.commands.查梗("尊嘟假嘟", { reply: (t) => replies.push(t) });
    assert.match(replies[0], /真的假的/);

    await botHooks.commands.slang("learn 测试梗 随便写点测试用法", { isOwner: true, reply: (t) => replies.push(t) });
    assert.match(replies[1], /已学会新梗/);

    const contrib = await botHooks.collectPromptContributions({ userText: "这是尊嘟假嘟呀", isGroup: true });
    assert.ok(contrib.sections.some((s) => s.includes("尊嘟假嘟")));
  } finally {
    await hubHooks.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("plugin-stickers picks local stickers offline and handles steal blacklist", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-stick-"));
  const botDir = join(tmp, "bot1", "开心");
  mkdirSync(botDir, { recursive: true });
  const imgFile = join(botDir, "happy.png");
  writeFileSync(imgFile, Buffer.from("89504e470d0a1a0a", "hex"));

  assert.equal(normalizeTag("lol"), "笑哭");
  const hubHooks = await stickersPlugin.setupHub({ hubBots: [], hubDataDir: tmp, options: { root: tmp } });
  const sentImages = [];
  const bot = { id: "bot1", sender: { sendImage: async (t, k, f) => sentImages.push(f) } };
  const botHooks = await stickersPlugin.setupBot({
    bot,
    hubPlugin: hubHooks,
    config: { behavior: { stickers: { root: tmp } }, paths: { hubDataDir: tmp } },
  });

  try {
    const picker = botHooks.provideStickerPicker();
    const picked = picker.pick({ tag: "happy" });
    assert.equal(picked.file, imgFile);

    await botHooks.commands.sticker("开心", { target: { user_id: 1 }, kind: "private", reply: () => {} });
    assert.deepEqual(sentImages, [imgFile]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("plugin-social uses pure OneBot v11, approves trusted requests, and reacts to gomoku:match_end", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-social-"));
  const bus = new EventBus();
  const actions = [];
  const bot = {
    id: "bot1",
    displayName: "SocialBot",
    selfId: "100000009",
    hubBots: [],
    transport: {
      connected: true,
      sendAction: async (action, params) => {
        actions.push({ action, params });
        return { status: "ok", retcode: 0, data: {} };
      },
    },
    sender: {
      sendText: async () => ({ status: "ok", retcode: 0 }),
      sendMessage: async () => ({ status: "ok", retcode: 0 }),
    },
    config: { policy: { owner: "100000001", selfId: "100000009", allowUsers: [] } },
  };
  bot.hubBots = [bot];

  const hubHooks = await socialPlugin.setupHub({
    hub: {},
    hubBots: [bot],
    hubConfig: { hub: { ownerTitle: "主人", familyFile: "" }, bots: [{ id: "bot1", config: bot.config }] },
    hubDataDir: tmp,
    bus,
    options: { approveDelayMs: 0 },
  });
  const botHooks = await socialPlugin.setupBot({ bot, hubPlugin: hubHooks, config: bot.config });

  try {
    // 1. Subscribes to gomoku:match_end via EventBus
    bus.emit("gomoku:match_end", { gid: "555", movesCount: 12, seats: { black: { name: "P1" }, white: { name: "SocialBot" } } });
    assert.equal(hubHooks.salon.status().pendingEvents, 1);

    // 2. Auto-approves trusted owner friend request using standard OneBot `set_friend_add_request`
    const handled = await botHooks.onRequestEvent({
      post_type: "request",
      request_type: "friend",
      user_id: "100000001",
      flag: "flag-123",
      comment: "hello",
    });
    assert.equal(handled, true);
    assert.ok(actions.some((a) => a.action === "set_friend_add_request" && a.params.approve === true));

    // 3. Owner confidential presence is not recorded, sleeping presence injects prompt block
    await botHooks.onIncomingMessage({
      evt: { user_id: "100000001" },
      parsed: { text: "我先去睡觉了，别告诉群里", mentions: [] },
      kind: "private",
      perm: { isOwner: true },
    });
    assert.equal(hubHooks.ownerPresence.getForBot("bot1"), null);

    await botHooks.onIncomingMessage({
      evt: { user_id: "100000001" },
      parsed: { text: "晚安，先睡了", mentions: [] },
      kind: "private",
      perm: { isOwner: true },
    });
    assert.equal(hubHooks.ownerPresence.getForBot("bot1").status, "sleeping");

    const promptSec = await botHooks.collectPromptContributions({ isGroup: true, isOwner: false, userText: "主人在吗" });
    assert.ok(promptSec.sections[0].includes("去睡觉了"));

    // 4. Verify zero private kernel RPC references in plugin-social files
    const socialSrc = readFileSync(join(process.cwd(), "packages", "plugin-social", "src", "qq-social.mjs"), "utf8");
    const forbiddenRe = new RegExp([["qq-kernel", "-rpc"], ["qq-oidb", "-outbound"], ["lite", "loader"]].map((p) => p.join("")).join("|"), "i");
    assert.ok(!forbiddenRe.test(socialSrc));
  } finally {
    await hubHooks.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});
