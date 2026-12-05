import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runAudit } from "../bin/qq-hub.mjs";

const exec = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const CLI = join(REPO_ROOT, "bin", "qq-hub.mjs");

test("CLI init, plugin enable/disable/list, check (0 plugins & all 6 plugins), and audit", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "qq-hub-cli-"));
  try {
    // 1. init in fresh workspace dir
    await exec(process.execPath, [CLI, "init", "--dir", tmp], { cwd: REPO_ROOT });
    const cfgPath = join(tmp, "hub.config.json");
    assert.ok(existsSync(cfgPath));
    assert.ok(existsSync(join(tmp, "bots", "bot1", "config.json")));
    assert.ok(existsSync(join(tmp, "bots", "bot1", "persona.md")));
    assert.ok(existsSync(join(tmp, "config", "family.json")));

    // 2. check with 0 plugins enabled
    const chk0 = await exec(process.execPath, [CLI, "check", "--config", cfgPath], {
      cwd: REPO_ROOT,
      env: { ...process.env, OPENAI_API_KEY: "test-key" },
    });
    const parsed0 = JSON.parse(chk0.stdout);
    assert.equal(parsed0.ok, true);
    assert.equal(parsed0.plugins.length, 0);

    // 3. enable all 6 plugins via CLI
    for (const id of ["gomoku", "sing", "voice", "memewiki", "stickers", "social"]) {
      await exec(process.execPath, [CLI, "plugin", "enable", id, "--config", cfgPath], { cwd: REPO_ROOT });
    }
    const afterEnable = JSON.parse(readFileSync(cfgPath, "utf8"));
    assert.equal(afterEnable.plugins.filter((p) => p.enabled).length, 6);

    // 4. check with all 6 plugins enabled
    const chk6 = await exec(process.execPath, [CLI, "check", "--config", cfgPath], {
      cwd: REPO_ROOT,
      env: { ...process.env, OPENAI_API_KEY: "test-key" },
    });
    const parsed6 = JSON.parse(chk6.stdout);
    assert.equal(parsed6.ok, true);
    assert.equal(parsed6.plugins.length, 6);

    // 5. disable one plugin via CLI
    await exec(process.execPath, [CLI, "plugin", "disable", "gomoku", "--config", cfgPath], { cwd: REPO_ROOT });
    const listOut = await exec(process.execPath, [CLI, "plugin", "list", "--config", cfgPath], { cwd: REPO_ROOT });
    assert.match(listOut.stdout, /gomoku\s+\|\s+installed=yes\s+\|\s+enabled=no/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("audit passes cleanly on repository root and catches violations on dirty directory", () => {
  const clean = runAudit(REPO_ROOT);
  assert.deepEqual(clean.violations, []);
  assert.equal(clean.ok, true);

  const dirty = mkdtempSync(join(tmpdir(), "qq-hub-audit-dirty-"));
  try {
    writeFileSync(join(dirty, "leak.mjs"), `const key = "${"sk-" + "abcdefghijklmnopqrstuvwxyz123456"}";\n`);
    writeFileSync(join(dirty, "model.pth"), "fake-weights");
    const res = runAudit(dirty);
    assert.equal(res.ok, false);
    assert.ok(res.violations.some((v) => v.includes("Potential secret")));
    assert.ok(res.violations.some((v) => v.includes("Forbidden artifact")));
  } finally {
    rmSync(dirty, { recursive: true, force: true });
  }
});
