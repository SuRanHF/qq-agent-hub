import { checkAllBotsMuteWakes } from "../shared/mute-control.mjs";

/**
 * Hub & bot background scheduler.
 * Uses unref'd timers so `check` mode and tests exit cleanly.
 */
export function createBackgroundJobs({ bots = [], pluginManager = null, intervalMs = 15_000, log = null } = {}) {
  let timer = null;
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      await checkAllBotsMuteWakes(bots, now).catch(() => {});
      await pluginManager?.tickAll?.({ now });
    } catch (err) {
      log?.warn?.("background tick error:", String(err?.message ?? err).slice(0, 120));
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    stop() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
    tickOnce: tick,
  };
}
