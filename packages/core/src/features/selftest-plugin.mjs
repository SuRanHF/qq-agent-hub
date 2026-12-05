import { createBenchmarkTargetFactory } from "../shared/benchmark-targets.mjs";
import { capturePrivateBenchmarkContext } from "../shared/benchmark-context.mjs";
import { formatSelfTestReport, parseSelfTestCommand, runSelfTest } from "../shared/self-test.mjs";

/**
 * Built-in owner `/selftest` (`/自测`) middleware (order: 25).
 */
export function createSelfTestMiddleware({ bot }) {
  return {
    id: "selftest",
    order: 25,
    async fn(ctx, next) {
      const { parsed, perm, target, kind } = ctx;
      if (!perm?.isOwner || kind !== "private") return next();
      const spec = parseSelfTestCommand(String(parsed?.text ?? ""));
      if (!spec) return next();

      await bot.sender.sendText(target, kind, "🧪 收到自测指令，正在拉取测试题并评测，请稍候...", { __ignoreShield: true });
      const ctrl = new AbortController();
      try {
        const context = capturePrivateBenchmarkContext({
          config: bot.config,
          configDir: bot.config.paths?.homeDir,
          ownerUin: bot.perm.ownerUin(),
        });
        const targets = createBenchmarkTargetFactory({
          config: bot.config,
          configFile: bot.config.file,
          hubBots: bot.hubBots,
        });
        const report = await runSelfTest({
          mode: spec.mode || "single",
          context,
          targets,
          signal: ctrl.signal,
        });
        await bot.sender.sendText(target, kind, formatSelfTestReport(report), { __ignoreShield: true });
      } catch (err) {
        await bot.sender.sendText(target, kind, `自测运行失败：${String(err?.message ?? err).slice(0, 180)}`, { __ignoreShield: true });
      }
      return;
    },
  };
}
