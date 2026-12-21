import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import { describe, expect, it, afterEach, vi } from "vitest";

import type { EnvRunner } from "../src/index.ts";
import { NodeWorkerEnvRunner } from "../src/runners/node-worker/runner.ts";

const _dir = dirname(fileURLToPath(import.meta.url));
const appEntry = resolve(_dir, "./fixtures/app-prewarm.mjs");

interface AppInfo {
  startedAt: number;
  env: string | null;
  removed: string | null;
  transformed: string;
  virtual: string | null;
}

// Time for the spare a ready `prewarm` runner starts to load (a build, in a dev server).
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

async function start(opts: Partial<ConstructorParameters<typeof NodeWorkerEnvRunner>[0]> = {}) {
  const startedAt = performance.timeOrigin + performance.now();
  const runner = new NodeWorkerEnvRunner({ name: "prewarm", data: { entry: appEntry }, ...opts });
  await runner.waitForReady();
  if (opts.prewarm !== false) {
    await settle();
  }
  const info: AppInfo = await (await runner.fetch("/")).json();
  // A pre-started thread is older than its runner.
  return { runner, info, prestarted: info.startedAt < startedAt };
}

describe("node-worker prewarm", () => {
  const runners: EnvRunner[] = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(runners.splice(0).map((runner) => runner.close()));
    // Take any spare left over so the next test starts without one.
    const { runner } = await start({ prewarm: false });
    await runner.close();
  });

  // First: counts on this being the first runner of the process.
  it("starts one by default from the second runner on", async () => {
    const first = await start();
    runners.push(first.runner);
    expect(first.prestarted).toBe(false);

    // The first runner started no spare.
    const second = await start();
    runners.push(second.runner);
    expect(second.prestarted).toBe(false);

    const third = await start();
    runners.push(third.runner);
    expect(third.prestarted).toBe(true);
  });

  it("starts none by default with `listen`", async () => {
    const listen = await start({ listen: { hostname: "127.0.0.1", port: 0 } });
    runners.push(listen.runner);

    const next = await start({ prewarm: false });
    runners.push(next.runner);
    expect(next.prestarted).toBe(false);
  });

  it("starts the next runner on a pre-started worker", async () => {
    const first = await start({ prewarm: true });
    runners.push(first.runner);
    expect(first.prestarted).toBe(false);

    const second = await start({ prewarm: true });
    runners.push(second.runner);
    expect(second.prestarted).toBe(true);

    // `prewarm: false` takes it, but starts no other one.
    const third = await start({ prewarm: false });
    runners.push(third.runner);
    expect(third.prestarted).toBe(true);
    await settle();

    const fourth = await start({ prewarm: false });
    runners.push(fourth.runner);
    expect(fourth.prestarted).toBe(false);
  });

  it("gives the worker the env of the runner that takes it", async () => {
    vi.stubEnv("ENV_RUNNER_PREWARM_REMOVED", "before");
    const first = await start({ prewarm: true });
    runners.push(first.runner);
    expect(first.info.removed).toBe("before");

    vi.stubEnv("ENV_RUNNER_PREWARM_TEST", "after");
    delete process.env.ENV_RUNNER_PREWARM_REMOVED;
    const second = await start({ prewarm: false });
    runners.push(second.runner);
    expect(second.prestarted).toBe(true);
    expect(second.info.env).toBe("after");
    expect(second.info.removed).toBe(null);
  });

  it("passes virtual modules and plugins to a pre-started worker", async () => {
    const first = await start({ prewarm: true });
    runners.push(first.runner);

    const second = await start({
      prewarm: false,
      data: { entry: appEntry, virtual: { "virtual:prewarm": "export default 'virtual'" } },
      plugins: [
        {
          name: "prewarm",
          transform: {
            filter: { id: /app-prewarm/ },
            handler: (code) => code.replace("__PREWARM_PLUGIN__", "transformed"),
          },
        },
      ],
    });
    runners.push(second.runner);
    expect(second.prestarted).toBe(true);
    expect(second.info.virtual).toBe("virtual");
    expect(second.info.transformed).toBe("transformed");
  });

  it("does not use the pre-started worker for a custom `workerEntry`", async () => {
    const first = await start({ prewarm: true });
    runners.push(first.runner);

    const custom = await start({
      workerEntry: resolve(_dir, "../src/runners/node-worker/worker.ts"),
      prewarm: true,
    });
    runners.push(custom.runner);
    expect(custom.prestarted).toBe(false);

    // Still there for the built-in worker.
    const second = await start({ prewarm: false });
    runners.push(second.runner);
    expect(second.prestarted).toBe(true);
  });

  it("does not keep the host alive", () => {
    const runnerUrl = pathToFileURL(resolve(_dir, "../dist/runners/node-worker/runner.mjs")).href;
    const script = `
      import { NodeWorkerEnvRunner } from ${JSON.stringify(runnerUrl)};
      const runner = new NodeWorkerEnvRunner({ name: "exit", data: { entry: ${JSON.stringify(appEntry)} }, prewarm: true });
      await runner.waitForReady();
      // Let the spare finish loading.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await runner.close();
      console.log("closed");
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(result.stderr).toBe("");
    expect(result.stdout.trim()).toBe("closed");
    expect(result.status).toBe(0);
  });
});
