import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const PROMPT_FAREWELL =
  "你要暂时离开一下，马上回来。用你自己的口气跟对方说一句道别的话，" +
  "一句就够，别解释技术细节，别说「重启」「进程」这种词，也别用固定台词。只输出这一句。";

const PROMPT_WELCOME =
  "你刚回来，用你自己的口气跟对方说一句我回来了的话，一两句，随意一点，" +
  "别提「重启」「进程」「服务」这种词。只输出这句话，不要解释。";

export function createLifecycle({ dataDir, log }) {
  const dir = join(dataDir, "lifecycle");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "lines.json");
  const stateFile = join(dir, "session.json");
  const savedSession = () => { try { return JSON.parse(readFileSync(stateFile, "utf8")).sessionId ?? undefined; } catch { return undefined; } };
  const rememberSession = (id) => { if (id) try { writeFileSync(stateFile, JSON.stringify({ sessionId: id }), "utf8"); } catch {} };

  const load = () => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return {}; } };
  const save = (o) => { try { writeFileSync(file, JSON.stringify(o, null, 2), "utf8"); } catch {} };

  async function topUpFarewells(runner, profile, want = 3) {
    const all = load();
    all.farewells = all.farewells ?? [];
    if (all.farewells.length >= want) return all.farewells;
    try {
      const res = await runner.run({ sessionId: savedSession(), prompt: PROMPT_FAREWELL, profile, scope: "lifecycle", ownerly: false });
      rememberSession(res?.sessionId);
      const line = String(res?.finalText ?? "").trim().split("\n")[0].slice(0, 40);
      if (line && !all.farewells.includes(line)) { all.farewells.push(line); save(all); }
      log?.info?.("lifecycle farewell cached: " + line.slice(0, 20));
    } catch (err) {
      log?.warn?.("lifecycle farewell failed: " + String(err?.message ?? err).slice(0, 80));
    }
    return all.farewells;
  }

  function takeFarewell() {
    const all = load();
    const pool = all.farewells ?? [];
    if (!pool.length) return null;
    const line = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
    all.farewells = pool;
    save(all);
    return line;
  }

  async function welcome(runner, profile) {
    try {
      const res = await runner.run({ sessionId: savedSession(), prompt: PROMPT_WELCOME, profile, scope: "lifecycle", ownerly: false });
      rememberSession(res?.sessionId);
      const line = String(res?.finalText ?? "").trim().split("\n")[0].slice(0, 60);
      if (line) return line;
    } catch (err) {
      log?.warn?.("lifecycle welcome failed: " + String(err?.message ?? err).slice(0, 80));
    }
    return "我上线回来啦。";
  }

  return { topUpFarewells, takeFarewell, welcome };
}
