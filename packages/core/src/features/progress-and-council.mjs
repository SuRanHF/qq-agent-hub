/**
 * Progress heartbeat helper for slow LLM turns.
 * Sends a single lightweight status notice if a turn exceeds `delayMs` (disabled by default for casual chats).
 */
export function startProgressHeartbeat({ bot, target, kind, delayMs = 25_000, message = "还在想，稍微等我一下..." } = {}) {
  if (!delayMs || delayMs <= 0) return () => {};
  let done = false;
  const timer = setTimeout(() => {
    if (done) return;
    bot?.sender?.sendText?.(target, kind, message, { silentError: true }).catch(() => {});
  }, delayMs);
  timer.unref?.();
  return () => {
    done = true;
    clearTimeout(timer);
  };
}
