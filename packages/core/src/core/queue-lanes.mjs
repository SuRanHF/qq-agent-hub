/** Per-scope serial execution lane queue with abort and pending coalescing support. */
export class QueueLanes {
  constructor(log) {
    this.log = log;
    this.lanes = new Map();
    this.running = new Map();
    this.queued = new Map();
  }

  isBusy(key) { return this.running.has(key); }
  setPending(key, item) { this.queued.set(key, item); }
  takePending(key) { const item = this.queued.get(key) ?? null; if (item) this.queued.delete(key); return item; }
  clearPending(key) { this.queued.delete(key); }

  registerRun(key, ctrl) {
    this.running.set(key, ctrl);
    return () => { if (this.running.get(key) === ctrl) this.running.delete(key); };
  }

  abort(key) {
    this.clearPending(key);
    const ctrl = this.running.get(key);
    if (!ctrl) return false;
    try { ctrl.abort(); } catch {}
    return true;
  }

  abortAll() {
    this.queued.clear();
    for (const [, ctrl] of this.running) { try { ctrl.abort(); } catch {} }
  }

  enqueue(key, task) {
    const prev = this.lanes.get(key) ?? Promise.resolve();
    const next = prev.then(() => task()).catch((err) => { this.log?.error?.("lane error", key, String(err?.message ?? err)); return false; });
    this.lanes.set(key, next);
    return next;
  }

  async waitIdle(timeoutMs = 15_000) {
    const active = [...this.lanes.values()];
    if (active.length) await Promise.race([Promise.allSettled(active), new Promise((r) => setTimeout(r, timeoutMs))]);
  }
}
