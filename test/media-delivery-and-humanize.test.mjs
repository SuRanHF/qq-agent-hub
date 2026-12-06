import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deliverModelReply } from "../packages/core/src/features/media-delivery-plugin.mjs";
import { createDigest } from "../packages/core/src/shared/digest.mjs";
import { humanizeBubbleText, splitHumanBubbles } from "../packages/core/src/shared/human-chat-format.mjs";
import { Mood, takeMoodMark } from "../packages/core/src/shared/mood.mjs";
import { MessageSender } from "../packages/core/src/transport/message-sender.mjs";

function localDateStr(d = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test("splitHumanBubbles and humanizeBubbleText split casual chat while preserving tokens, code blocks, and URLs", () => {
  const input = "今天写完代码超顺利的！@小明 效率提高了3.14倍...晚上去吃顿好的[表情:捂脸]";
  const bubbles = splitHumanBubbles(input, { max: 4, turnMode: "casual", botId: "bot1" });
  assert.ok(bubbles.length >= 2 && bubbles.length <= 4);
  const joined = bubbles.join(" ");
  assert.match(joined, /@小明/);
  assert.match(joined, /3\.14/);
  assert.match(joined, /\.\.\./);
  assert.match(joined, /\[表情:捂脸\]/);
  assert.equal(humanizeBubbleText("先试试看，然后再调！3.14 [表情:捂脸]"), "先试试看 然后再调 3.14 [表情:捂脸]");

  const codeReply = "请运行下面代码：\n```js\nconsole.log(\"hi\");\n```\n然后检查 https://example.com/docs";
  const codeBubbles = splitHumanBubbles(codeReply, { max: 4, turnMode: "casual", botId: "bot1" });
  assert.equal(codeBubbles.length, 1);
  assert.match(codeBubbles[0], /```js/);
  assert.match(codeBubbles[0], /https:\/\/example\.com\/docs/);
});

test("Mood 5-tier state machine tracks bounds, labels, takeMoodMark, and owner-only describe", () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-mood-"));
  try {
    const mood = new Mood({ dataDir: tmp });
    const key = "p:100000001";

    assert.equal(mood.read(key).value, 50);
    assert.equal(mood.label(50), "平常");
    assert.equal(mood.describe(key, "owner"), "");

    assert.equal(mood.label(15), "很难受");
    assert.equal(mood.label(35), "有点低落");
    assert.equal(mood.label(50), "平常");
    assert.equal(mood.label(70), "挺高兴");
    assert.equal(mood.label(95), "特别好");

    const marked = takeMoodMark("太棒了[心情:+6]");
    assert.equal(marked.text, "太棒了");
    assert.equal(marked.delta, 6);

    const next = mood.bump(key, 25, "测试开心");
    assert.equal(next, 60);
    assert.equal(mood.bump(key, 10, "继续加分"), 70);
    assert.equal(mood.label(70), "挺高兴");
    assert.match(mood.describe(key, "owner"), /挺高兴（因为继续加分）/);
    assert.equal(mood.describe(key, "group"), "");

    assert.equal(mood.set(key, 150, "封顶"), 100);
    assert.equal(mood.set(key, -20, "保底"), 0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("deliverModelReply handles inline tags, mood, stickers, big faces, humanized bubbles, and digest end-to-end", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-delivery-"));
  try {
    const stickerFile = join(tmp, "happy.png");
    writeFileSync(stickerFile, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const actions = [];
    let nextId = 500;
    const transport = {
      selfId: "100000002",
      async sendAction(action, params) {
        actions.push({ action, params });
        return { status: "ok", retcode: 0, data: { message_id: nextId++ } };
      },
    };

    const mood = new Mood({ dataDir: tmp });
    const digest = createDigest({ dir: join(tmp, "digest") });
    const key = "g:200000001";
    mood.set(key, 60, "初始好感");

    const pickerCalls = [];
    const deliveredNotifications = [];
    const pluginManager = {
      getServiceProvider(_botId, kind) {
        if (kind === "stickerPicker") {
          return {
            async pick(args) {
              pickerCalls.push(args);
              return { file: stickerFile };
            },
          };
        }
        return null;
      },
      async runAfterReply(_botId, _ctx, text) {
        return text;
      },
      async notifyReplyDelivered(_botId, _ctx, cleanText) {
        deliveredNotifications.push(cleanText);
      },
    };

    const sender = new MessageSender({
      config: { displayName: "Bot1", behavior: { chunkSize: 600 } },
      transport,
      log: { warn() {}, info() {} },
    });

    const bot = {
      id: "bot1",
      config: { behavior: { bubbleDelayMs: 0 }, engine: {}, voice: { mode: "off" } },
      mood,
      digest,
      sender,
      pluginManager,
      log: { warn() {}, info() {} },
    };

    const ctx = {
      target: { group_id: 200000001 },
      kind: "group",
      key,
      perm: { tier: "chat_only" },
      evt: { group_id: 200000001, user_id: 100000001, message_id: 9001 },
      quoteOk: true,
      replyToId: "9001",
    };

    const ok = await deliverModelReply({
      bot,
      ctx,
      rawReply: "[稍等:5][心情:+6][大表情:比心][表情包:开心]今天写完代码超顺利的！感觉整个人都轻松了，晚上去吃顿好的[表情:捂脸]",
      turnMode: "casual",
    });

    assert.equal(ok, true);
    assert.equal(mood.read(key).value, 66);
    assert.equal(mood.label(66), "挺高兴");

    assert.equal(pickerCalls.length, 1);
    assert.equal(pickerCalls[0].tag, "开心");
    assert.equal(pickerCalls[0].botId, "bot1");
    assert.equal(pickerCalls[0].mood?.label, "挺高兴");

    const groupMsgs = actions.filter((a) => a.action === "send_group_msg").map((a) => a.params.message);
    const bigFaceMsgs = groupMsgs.filter((segs) => segs.some((s) => s.type === "face" && s.data?.id === "319" && s.data?.large === true));
    assert.equal(bigFaceMsgs.length, 1);

    const imageMsgs = groupMsgs.filter((segs) => segs.some((s) => s.type === "image"));
    assert.equal(imageMsgs.length, 1);

    const textBubbleMsgs = groupMsgs.filter((segs) => segs.some((s) => s.type === "text"));
    assert.ok(textBubbleMsgs.length >= 2, `expected >= 2 text bubbles, got ${textBubbleMsgs.length}`);
    assert.ok(textBubbleMsgs.some((segs) => segs.some((s) => s.type === "face" && s.data?.id === "264")));

    // Only the first text bubble should quote replyToId when quoteOk is true
    assert.ok(textBubbleMsgs[0].some((s) => s.type === "reply" && s.data?.id === "9001"));
    for (const segs of textBubbleMsgs.slice(1)) {
      assert.equal(segs.some((s) => s.type === "reply"), false);
    }

    // Raw inline tags must be stripped from every sent text segment
    for (const segs of textBubbleMsgs) {
      const txt = segs.filter((s) => s.type === "text").map((s) => s.data.text).join("");
      assert.doesNotMatch(txt, /\[(?:稍等|心情|表情包|大表情)\s*[:：]/);
    }

    const digestEntries = digest.entries(key, localDateStr());
    assert.equal(digestEntries.length, 1);
    assert.equal(digestEntries[0].role, "assistant");
    assert.doesNotMatch(digestEntries[0].text, /\[(?:稍等|心情|表情包|大表情)\s*[:：]/);

    assert.equal(deliveredNotifications.length, 1);
    assert.match(deliveredNotifications[0], /今天写完代码超顺利的/);

    // [PASS] should suppress sending cleanly
    const countBeforePass = actions.length;
    const passResult = await deliverModelReply({ bot, ctx, rawReply: "[PASS]", turnMode: "casual" });
    assert.equal(passResult, false);
    assert.equal(actions.length, countBeforePass);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
