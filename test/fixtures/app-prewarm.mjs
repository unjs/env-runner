export default {
  async fetch() {
    const virtual = await import("virtual:prewarm").then(
      (m) => m.default,
      () => null,
    );
    return Response.json({
      // When this thread started (worker threads share the host's time origin)
      startedAt: performance.timeOrigin + performance.nodeTiming.bootstrapComplete,
      env: process.env.ENV_RUNNER_PREWARM_TEST ?? null,
      removed: process.env.ENV_RUNNER_PREWARM_REMOVED ?? null,
      transformed: "__PREWARM_PLUGIN__",
      virtual,
    });
  },
};
