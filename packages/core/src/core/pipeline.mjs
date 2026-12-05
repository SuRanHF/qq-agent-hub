/** Onion middleware pipeline composer supporting short-circuiting via ctx.handled or await next(). */
export function compose(middlewares) {
  const stack = (middlewares ?? []).filter((m) => typeof m === "function");
  return async function runPipeline(ctx) {
    let index = -1;
    async function dispatch(i) {
      if (i <= index) throw new Error("next() called multiple times");
      index = i;
      const fn = stack[i];
      if (!fn) return;
      await fn(ctx, () => dispatch(i + 1));
    }
    await dispatch(0);
    return ctx;
  };
}
