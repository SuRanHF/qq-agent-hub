import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DshGuiEngine } from "../packages/core/src/engines/dsh-gui-engine.mjs";

test("DshGuiEngine sends Bearer token from endpoint file and stays backward-compatible without token", async () => {
  const prevEndpoint = process.env.DSH_GUI_TURN_ENDPOINT;
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-dsh-gui-"));
  const epPath = join(tmp, "gui-turn.endpoint.json");
  process.env.DSH_GUI_TURN_ENDPOINT = epPath;

  const seenHeaders = [];
  const server = http.createServer((req, res) => {
    seenHeaders.push(req.headers.authorization ?? null);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, value: { sessionId: "s-gui-1", finalText: "gui-ok" } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  try {
    writeFileSync(epPath, JSON.stringify({ origin, token: "secret-gui-token" }), "utf8");
    const engine = new DshGuiEngine({ engine: { kind: "dsh", cwd: tmp }, paths: { homeDir: tmp, dataDir: tmp } });
    assert.deepEqual(engine.resolveEndpoint(), { origin, token: "secret-gui-token" });
    assert.equal(engine.resolveOrigin(), origin);

    const r1 = await engine.run({ prompt: "hello", benchmark: true });
    assert.equal(r1.exitCode, 0);
    assert.equal(r1.finalText, "gui-ok");
    assert.equal(seenHeaders[0], "Bearer secret-gui-token");

    // Legacy v1.0.0 endpoint file without token
    writeFileSync(epPath, JSON.stringify({ origin }), "utf8");
    const r2 = await engine.run({ prompt: "hello again", benchmark: true });
    assert.equal(r2.exitCode, 0);
    assert.equal(seenHeaders[1], null);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevEndpoint === undefined) delete process.env.DSH_GUI_TURN_ENDPOINT;
    else process.env.DSH_GUI_TURN_ENDPOINT = prevEndpoint;
    rmSync(tmp, { recursive: true, force: true });
  }
});
