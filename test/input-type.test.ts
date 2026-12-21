import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve, dirname } from "node:path";
import { describe, expect, it } from "vitest";

const _dir = dirname(fileURLToPath(import.meta.url));
const runnerUrl = pathToFileURL(resolve(_dir, "../src/runners/node-worker/runner.ts")).href;

const script = `(async () => {
  const { NodeWorkerEnvRunner } = await import(${JSON.stringify(runnerUrl)});
  const runner = new NodeWorkerEnvRunner({ name: "input-type", data: { entry: process.env.TEST_ENTRY } });
  try {
    await runner.waitForReady(5000);
    const res = await runner.fetch("http://localhost/");
    console.log(await res.text());
  } catch (error) {
    console.log(JSON.stringify({ error: error.message }));
  } finally {
    await runner.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});`;

async function runParent(execArgv: string[], entry: string) {
  const { stdout } = await promisify(execFile)(process.execPath, [...execArgv, "-e", script], {
    env: { ...process.env, TEST_ENTRY: resolve(_dir, "fixtures", entry) },
    timeout: 15_000,
  });
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

describe("NodeWorkerEnvRunner with a parent started with --input-type", () => {
  it("runs a module entry", { timeout: 20_000 }, async () => {
    const result = await runParent(["--input-type=module"], "app-runtime.mjs");
    expect(result.format).toBe("module");
  });

  it("runs a CommonJS entry", { timeout: 20_000 }, async () => {
    const result = await runParent(["--input-type=module"], "app-runtime.cjs");
    expect(result.format).toBe("commonjs");
  });

  it("runs an entry from a CommonJS parent", { timeout: 20_000 }, async () => {
    const result = await runParent(["--input-type", "commonjs"], "app-runtime.mjs");
    expect(result.format).toBe("module");
  });

  it("keeps inherited V8 flags", { timeout: 20_000 }, async () => {
    const result = await runParent(
      ["--max-old-space-size=256", "--input-type=module"],
      "app-runtime.mjs",
    );
    expect(result.execArgv).toContain("--max-old-space-size=256");
    expect(result.heapSizeLimit).toBeLessThan(1024 * 1024 * 1024);
  });

  it(
    "closes with a worker startup error under --unhandled-rejections=warn",
    { timeout: 20_000 },
    async () => {
      const result = await runParent(
        ["--unhandled-rejections=warn", "--input-type=module"],
        "app-ipc-open-error.mjs",
      );
      expect(result.error).toContain("ipc open failed");
    },
  );
});
