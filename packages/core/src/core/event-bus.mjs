/** Lightweight asynchronous hub-level EventBus for decoupled core/plugin communication. */
export class EventBus {
  constructor(log) {
    this.log = log;
    this.handlers = new Map();
  }

  on(event, fn) {
    const list = this.handlers.get(event) ?? [];
    list.push(fn);
    this.handlers.set(event, list);
    return () => {
      const cur = this.handlers.get(event) ?? [];
      this.handlers.set(event, cur.filter((x) => x !== fn));
    };
  }

  async emit(event, payload) {
    const list = this.handlers.get(event) ?? [];
    for (const fn of list) {
      try { await fn(payload); }
      catch (err) { this.log?.warn?.(`eventbus "${event}" handler failed`, String(err?.message ?? err).slice(0, 120)); }
    }
  }
}
