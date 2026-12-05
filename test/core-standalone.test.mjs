import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadHubConfigs,
  OpenAiApiEngine,
  PluginManager,
  startHub,
  WebDashboard,
} from "../packages/core/src/index.mjs";
import { compose } from "../packages/core/src/core/pipeline.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");

function walkFiles(dir, out = []) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else if (/\.(mjs|js)$/.test(ent.name)) out.push(p);
  }
  return out;
}

test("packages/core has zero static imports of optional plugins", () => {
  const files = walkFiles(join(REPO_ROOT, "packages", "core", "src"));
  const bad = [];
  const re = /from\s+["'](?:@qq-agent-hub\/plugin-|\.\.?\/[^"']*plugin-(?!manager\.mjs)[^"']+)["']/;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (re.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, []);
});

test("template config loads cleanly with openai-api default and 0 plugins", async () => {
  const { manifest, bots } = loadHubConfigs(null, { allowExampleFallback: true, createDirs: false });
  assert.equal(bots.length, 1);
  assert.equal(bots[0].id, "bot1");
  assert.equal(bots[0].config.engine.kind, "openai-api");

  const pm = new PluginManager({ pluginSpecs: manifest.plugins });
  const loaded = await pm.loadAllHub({ checkOnly: true });
  assert.equal(loaded.length, 0);
});

test("compose middleware pipeline runs in order and supports short-circuit", async () => {
  const trace = [];
  const fn = compose([
    async (ctx, next) => { trace.push("m1:before"); await next(); trace.push("m1:after"); },
    async (ctx, next) => { trace.push("m2"); if (!ctx.stop) await next(); },
    async () => { trace.push("leaf"); },
  ]);
  await fn({ stop: false });
  assert.deepEqual(trace, ["m1:before", "m2", "leaf", "m1:after"]);

  trace.length = 0;
  await fn({ stop: true });
  assert.deepEqual(trace, ["m1:before", "m2", "m1:after"]);
});

test("WebDashboard starts on ephemeral port and serves core APIs with 0 plugins", async () => {
  const pm = new PluginManager({ pluginSpecs: [] });
  await pm.loadAllHub({ checkOnly: true });
  const dash = new WebDashboard({
    port: 0,
    bots: [{ id: "bot1", displayName: "Bot One", selfId: "100000001", transport: { connected: false }, config: { engine: { kind: "openai-api", model: "gpt-4o-mini" } }, store: { all: () => [] } }],
    pluginManager: pm,
    hubConfigPath: join(REPO_ROOT, "templates", "hub.config.example.json"),
  });
  const port = await dash.start();
  assert.ok(port > 0);
  try {
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /QQ Agent Hub/);
    const status = await (await fetch(`http://127.0.0.1:${port}/api/status`)).json();
    assert.equal(status.bots.length, 1);
    assert.equal(status.bots[0].engine, "openai-api");
    const meta = await (await fetch(`http://127.0.0.1:${port}/api/dashboard-meta`)).json();
    assert.equal(meta.plugins.length, 0);
    assert.ok(Array.isArray(meta.catalog));
  } finally {
    await dash.stop();
  }
});

test("full Hub boots and shuts down cleanly offline with 0 plugins enabled", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-standalone-"));
  const cfgPath = join(tmp, "hub.config.json");
  writeFileSync(cfgPath, JSON.stringify({
    hub: { dataDir: join(tmp, "data"), dashboardPort: 0 },
    bots: [{
      id: "bot1",
      displayName: "Assistant",
      enabled: true,
      config: {
        onebot: { mode: "ws", wsUrl: "ws://127.0.0.1:19999" },
        engine: { kind: "openai-api", model: "gpt-4o-mini", apiKey: "test-key" },
        policy: { owner: "100000001", allowUsers: ["100000001"], selfId: "100000002" },
      },
    }],
    plugins: [],
  }, null, 2));

  const app = await startHub({ configPath: cfgPath, dashboard: true, connect: false, claimLock: true });
  try {
    assert.equal(app.bots.length, 1);
    assert.ok(app.bots[0].runner instanceof OpenAiApiEngine);
    assert.equal(app.pluginManager.listLoaded().length, 0);
    assert.ok(app.dashboard.port > 0);
  } finally {
    await app.stop();
    rmSync(tmp, { recursive: true, force: true });
  }
});
