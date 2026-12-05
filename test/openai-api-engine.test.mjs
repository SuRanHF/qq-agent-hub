import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { OpenAiApiEngine } from "../packages/core/src/engines/openai-api-engine.mjs";

test("OpenAiApiEngine handles system persona, GROUP_POLICY, vision parts, and JSON session history", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-oai-"));
  const personaFile = join(tmp, "persona.md");
  writeFileSync(personaFile, "你是一位友善冷静的技术伙伴。", "utf8");

  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: "收到，测试回答" } }] }),
    };
  };

  try {
    const engine = new OpenAiApiEngine({
      displayName: "Bot1",
      engine: { kind: "openai-api", baseUrl: "https://example.invalid/v1", apiKey: "test-key", model: "gpt-4o-mini" },
      persona: { file: personaFile },
      paths: { dataDir: tmp },
    }, null, mockFetch);

    // 1. Restricted turn includes GROUP_POLICY + vision image_url
    const r1 = await engine.run({
      prompt: "帮我看看这张图",
      scope: "group:123456",
      tier: "chat_only",
      visionFiles: [{ mediaType: "image/png", data: "AAAA" }],
    });
    assert.equal(r1.exitCode, 0);
    assert.equal(r1.finalText, "收到，测试回答");
    assert.ok(r1.sessionId);
    assert.equal(calls[0].url, "https://example.invalid/v1/chat/completions");
    assert.match(calls[0].body.messages[0].content, /友善冷静的技术伙伴/);
    assert.match(calls[0].body.messages[0].content, /QQ 群聊/);
    assert.equal(calls[0].body.messages[1].content[1].type, "image_url");

    // 2. Owner turn with same sessionId replays persisted history
    const r2 = await engine.run({
      prompt: "下一句话",
      sessionId: r1.sessionId,
      scope: "group:123456",
      tier: "owner_full",
    });
    assert.equal(r2.exitCode, 0);
    assert.equal(calls[1].body.messages.length, 4); // system + user1 + assistant1 + user2
    assert.ok(!calls[1].body.messages[0].content.includes("这是 QQ 群聊"));

    const savedFile = join(tmp, "openai-sessions", "group_123456.json");
    assert.ok(existsSync(savedFile));
    const saved = JSON.parse(readFileSync(savedFile, "utf8"));
    assert.equal(saved.messages.length, 4);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("OpenAiApiEngine reports missing API key for remote URLs and supports HTTP errors & aborts", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-oai-err-"));
  try {
    const noKey = new OpenAiApiEngine({
      engine: { kind: "openai-api", baseUrl: "https://api.openai.com/v1", apiKey: "", apiKeyEnv: "UNSET_TEST_KEY_999" },
      paths: { dataDir: tmp },
    });
    const resMissing = await noKey.run({ prompt: "hi" });
    assert.equal(resMissing.exitCode, 1);
    assert.match(resMissing.stderr, /Missing API key/);

    // Localhost endpoint works without API key
    const localEng = new OpenAiApiEngine({
      engine: { kind: "openai-api", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "", model: "llama3" },
      paths: { dataDir: tmp },
    }, null, async () => ({ ok: false, status: 503, text: async () => "busy" }));
    const res503 = await localEng.run({ prompt: "hi" });
    assert.equal(res503.exitCode, 1);
    assert.match(res503.stderr, /HTTP 503/);

    const ctrl = new AbortController();
    const abortEng = new OpenAiApiEngine({
      engine: { kind: "openai-api", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "" },
      paths: { dataDir: tmp },
    }, null, async () => {
      ctrl.abort();
      throw new Error("aborted");
    });
    const resAbort = await abortEng.run({ prompt: "hi", signal: ctrl.signal });
    assert.equal(resAbort.reason?.kind, "aborted");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
