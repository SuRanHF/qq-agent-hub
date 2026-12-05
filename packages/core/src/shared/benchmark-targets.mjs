import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { capturePrivateBenchmarkContext } from "./benchmark-context.mjs";
import { createRunner } from "./runner.mjs";
import { createMemoryConversation } from "./self-test.mjs";

const RUNNER_FIELDS = [
  "kind", "transport", "baseUrl", "apiKey", "apiKeyEnv", "temperature", "maxTokens",
  "profile", "chatProfile", "groupProfile", "guestProfile", "model",
  "reasoningEffort", "effort", "serviceTier", "exe", "cliScript", "cmdScript", "codexExe", "codexProvider",
  "claudeExe", "claudeEffort", "claudeSettingSources", "claudeEnv", "geminiEngine", "geminiScript", "geminiBin",
  "geminiEnv", "agyExe", "agyAgent", "agyGroupAgent", "timeoutMs", "idleTimeoutMs", "groupTimeoutMs", "guiTimeoutMs",
];
const quietLog = { info() {}, warn() {}, error() {} };

function runnerFor(sourceCfg, dir, configDir) {
  const dsh = sourceCfg.engine ?? sourceCfg.dsh ?? {};
  const configured = Object.fromEntries(RUNNER_FIELDS.flatMap((key) => dsh[key] === undefined ? [] : [[key, dsh[key]]]));
  const gui = String(configured.transport ?? "").toLowerCase() === "gui";
  const kind = String(configured.kind ?? "openai-api").toLowerCase();
  if (!gui && !["codex", "claude", "gemini", "agy", "openai", "openai-api", "openai-compatible"].includes(kind)) {
    throw new Error("This runner has no isolated self-test mode");
  }
  const sourceCwd = resolve(configDir, dsh.cwd ?? ".");
  if (gui && (!dsh.cwd || !statSync(sourceCwd).isDirectory())) {
    throw new Error("The desktop bot workspace is unavailable");
  }
  mkdirSync(dir, { recursive: true });
  const personaSource = sourceCfg.persona?.file || dsh.personaFile;
  if (personaSource) {
    try {
      const persona = readFileSync(resolve(sourceCwd, personaSource), "utf8");
      configured.personaFile = join(dir, "persona.md");
      writeFileSync(configured.personaFile, persona, { flag: "wx" });
    } catch {}
  }
  configured.cwd = gui ? sourceCwd : dir;
  configured.groupRuntimeDir = join(dir, "restricted");
  configured.geminiHome = join(dir, "gemini-home");
  return createRunner({ engine: configured, dsh: configured, paths: { dataDir: join(dir, "data") } }, quietLog);
}

function privateMessage(text) { return String(text).replace(/^user:[ \t]*/u, ""); }

function dialogue(history, prompt, context) {
  const priorTurns = Array.isArray(history) ? history : [];
  const previous = priorTurns.filter((turn) => turn.response !== null).map((turn) => {
    const message = context ? privateMessage(turn.prompt) : String(turn.prompt);
    return `对方：${message.slice(0, 2000)}\n你：${String(turn.response).slice(0, 2500)}`;
  });
  if (context) return [context, ...previous, `【现在这条】\n${prompt}`].join("\n\n");
  return previous.length ? [...previous, "对方：" + prompt].join("\n\n") : prompt;
}

export function createBenchmarkTargetFactory({ config, configFile, hubBots = [] }) {
  return async (scope, { context, ownerUin } = {}) => {
    const tempRoot = realpathSync(tmpdir());
    const runDir = mkdtempSync(join(tempRoot, "qq-selftest-"));
    const runners = [];
    const now = new Date();
    const entries = hubBots.length
      ? hubBots.map((b) => ({ name: b.displayName || b.id, cfg: b.config, file: b.config?.file || configFile }))
      : [{ name: config.displayName || config.botId || "本号", cfg: config, file: configFile }];
    const current = entries.find((e) => e.cfg?.botId === config.botId) ?? entries[0];
    const wanted = scope === "all" ? entries : [current];

    const targets = wanted.map(({ name, cfg: source, file }, i) => {
      try {
        const configDir = file ? dirname(file) : process.cwd();
        const snapshot = context === "private" ? capturePrivateBenchmarkContext({ config: source, configDir, ownerUin, now }) : undefined;
        const eng = source.engine ?? source.dsh ?? {};
        const runner = runnerFor(source, join(runDir, String(i)), configDir);
        runners.push(runner);
        const run = ({ history, prompt, signal, phase }) => {
          const message = snapshot && phase === "blind" ? privateMessage(prompt) : prompt;
          const ctxText = snapshot?.text || undefined;
          return runner.run({
            sessionId: undefined, prompt: dialogue(history, message, ctxText), profile: eng.profile,
            signal, ownerly: false, benchmark: true,
          });
        };
        const contextStats = snapshot && { recentCount: snapshot.recentCount, memoryCount: snapshot.memoryCount };
        return { name, run, openConversation: () => createMemoryConversation(run), contextStats };
      } catch {
        const run = async () => ({ finalText: "", exitCode: 1 });
        return { name, run, openConversation: () => createMemoryConversation(run) };
      }
    });

    return {
      targets,
      async close() {
        await Promise.allSettled(runners.map(async (runner) => runner.stop?.()));
        try {
          const actual = realpathSync(runDir);
          if (dirname(actual) === tempRoot && actual === runDir) rmSync(actual, { recursive: true, force: true });
        } catch {}
      },
    };
  };
}
