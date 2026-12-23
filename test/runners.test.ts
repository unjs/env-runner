import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve, dirname, join } from "node:path";
import { describe, expect, it, afterEach, beforeAll, afterAll, vi } from "vitest";
import { toServerOptions, type EnvRunner } from "../src/index.ts";
import { kProxyHeaders } from "../src/common/runner-secret.ts";

function hasRuntime(cmd: string): boolean {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasBun = hasRuntime("bun");
const hasDeno = hasRuntime("deno");

import { NodeWorkerEnvRunner } from "../src/runners/node-worker/runner.ts";
import { NodeProcessEnvRunner } from "../src/runners/node-process/runner.ts";
import { BunProcessEnvRunner } from "../src/runners/bun-process/runner.ts";
import { DenoProcessEnvRunner } from "../src/runners/deno-process/runner.ts";
import { SelfEnvRunner } from "../src/runners/self/runner.ts";
import * as miniflare from "miniflare";
import { MiniflareEnvRunner } from "../src/runners/miniflare/runner.ts";
import { VercelEnvRunner } from "../src/runners/vercel/runner.ts";
import { NetlifyEnvRunner } from "../src/runners/netlify/runner.ts";

const _dir = dirname(fileURLToPath(import.meta.url));
const appEntry = resolve(_dir, "./fixtures/app.mjs");
const ipEntry = resolve(_dir, "./fixtures/app-ip.mjs");

const runners = [
  {
    name: "NodeWorkerEnvRunner",
    create: (opts: any) => new NodeWorkerEnvRunner(opts),
  },
  {
    name: "NodeProcessEnvRunner",
    create: (opts: any) => new NodeProcessEnvRunner(opts),
  },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasBun,
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasDeno,
  },
  {
    name: "SelfEnvRunner",
    create: (opts: any) => new SelfEnvRunner(opts),
  },
  {
    name: "MiniflareEnvRunner",
    create: (opts: any) => new MiniflareEnvRunner({ miniflare, ...opts }),
    skipWorkerEntry: true,
    extraOpts: {},
  },
  {
    name: "VercelEnvRunner",
    create: (opts: any) => new VercelEnvRunner(opts),
    // Fake unsigned JWT with a far-future `exp` to silence the Vercel OIDC token warning
    stubEnv: {
      VERCEL_OIDC_TOKEN:
        process.env.VERCEL_OIDC_TOKEN ||
        `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.x`,
    },
  },
  {
    name: "NetlifyEnvRunner",
    create: (opts: any) => new NetlifyEnvRunner(opts),
  },
];

for (const runnerDef of runners) {
  const { name, create, entry, skip, skipWorkerEntry, extraOpts, stubEnv } = {
    entry: appEntry,
    skip: false,
    skipWorkerEntry: false,
    extraOpts: {} as Record<string, unknown>,
    stubEnv: undefined as Record<string, string> | undefined,
    ...runnerDef,
  };
  describe.skipIf(skip)(name, () => {
    let runner: EnvRunner | undefined;

    if (stubEnv) {
      beforeAll(() => {
        for (const [key, value] of Object.entries(stubEnv)) vi.stubEnv(key, value);
      });
      afterAll(() => {
        vi.unstubAllEnvs();
      });
    }

    const opts = (testName: string, extra?: Record<string, unknown>) => ({
      name: testName,
      data: { entry },
      ...extraOpts,
      ...extra,
    });

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    it("starts and becomes ready", async () => {
      runner = create(opts("test"));
      await waitForReady(runner);
      expect(runner.ready).toBe(true);
      expect(runner.closed).toBe(false);
    });

    // Worker servers see the runner proxy's loopback socket (unjs/env-runner#113).
    it("sets `request.ip` to the client IP of a srvx request", async () => {
      runner = create(opts("client-ip", { data: { entry: ipEntry } }));
      await waitForReady(runner);
      const request = new Request("http://localhost/", {
        headers: { "x-env-runner-client-ip": "forged 203.0.113.9" },
      });
      Object.defineProperty(request, "ip", { value: "192.0.2.7" });
      const body = await (await runner.fetch(request)).json();
      expect(body.ip).toBe("192.0.2.7");
      if (name !== "MiniflareEnvRunner" && name !== "SelfEnvRunner") {
        expect(body.header).toBeNull();
        expect(body.nodeHeader).toBeNull();
      }
    });

    it("ignores a client-sent client IP header", async () => {
      runner = create(opts("client-ip-forged", { data: { entry: ipEntry } }));
      await waitForReady(runner);
      const body = await (
        await runner.fetch("http://localhost/", {
          headers: { "x-env-runner-client-ip": "forged 203.0.113.9" },
        })
      ).json();
      expect(body.ip).not.toBe("203.0.113.9");
      if (name !== "MiniflareEnvRunner" && name !== "SelfEnvRunner") {
        expect(body.header).toBeNull();
        expect(body.nodeHeader).toBeNull();
      }
    });

    it("fetches from runner", async () => {
      runner = create(opts("test-fetch"));
      await waitForReady(runner);

      const res = await runner.fetch("http://localhost/");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok");
    });

    it("fetches with a relative url", async () => {
      runner = create(opts("test-fetch-relative"));
      await waitForReady(runner);

      const res = await runner.fetch("/");
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("ok");
    });

    // Node's `http.request()` rejects over 16 KiB of response headers by default
    // (nitrojs/nitro#5337). Miniflare's own client has the same limit.
    it.skipIf(name === "MiniflareEnvRunner")("fetches a response with large headers", async () => {
      runner = create(opts("test-large-header"));
      await waitForReady(runner);

      const size = 512 * 1024;
      const res = await runner.fetch(`http://localhost/large-header?size=${size}`);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-large")).toHaveLength(size);
      expect(await res.text()).toBe("ok");
    });

    it("fetches with POST body", async () => {
      runner = create(opts("test-post"));
      await waitForReady(runner);

      const res = await runner.fetch("http://localhost/echo", {
        method: "POST",
        body: "hello",
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.method).toBe("POST");
      expect(data.body).toBe("hello");
    });

    it("forwards entry stdout and stderr to the host process", async () => {
      const marker = `${name}-${randomBytes(4).toString("hex")}`;
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const stdoutWrite = vi
        .spyOn(process.stdout, "write")
        .mockImplementation((chunk: string | Uint8Array) => {
          stdoutChunks.push(chunk.toString());
          return true;
        });
      const stderrWrite = vi
        .spyOn(process.stderr, "write")
        .mockImplementation((chunk: string | Uint8Array) => {
          stderrChunks.push(chunk.toString());
          return true;
        });
      // In-process runners (self, miniflare) log through the host console,
      // which vitest patches — capture that channel too
      const consoleLog = vi.spyOn(console, "log").mockImplementation((...args) => {
        stdoutChunks.push(args.join(" "));
      });
      const consoleError = vi.spyOn(console, "error").mockImplementation((...args) => {
        stderrChunks.push(args.join(" "));
      });

      try {
        runner = create(opts("test-stdio"));
        await waitForReady(runner);

        const res = await runner.fetch(`http://localhost/log?marker=${marker}`);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe("logged");

        await waitFor(() => stdoutChunks.join("").includes(`stdout:${marker}`), 5000);
        await waitFor(
          () => stdoutChunks.join("").includes(JSON.stringify({ stdout: marker })),
          5000,
        );
        await waitFor(() => stderrChunks.join("").includes(`stderr:${marker}`), 5000);
      } finally {
        stdoutWrite.mockRestore();
        stderrWrite.mockRestore();
        consoleLog.mockRestore();
        consoleError.mockRestore();
      }
    });

    it("sends and receives messages", async () => {
      runner = create(opts("test-msg"));
      await waitForReady(runner);

      const received = new Promise<unknown>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "pong") {
            resolve(msg);
          }
        });
      });

      runner.sendMessage({ type: "ping", data: "test-payload" });
      const msg: any = await received;
      expect(msg.type).toBe("pong");
      expect(msg.data).toBe("test-payload");
    });

    it("offMessage removes listener", async () => {
      runner = create(opts("test-off"));
      await waitForReady(runner);

      const messages: unknown[] = [];
      const listener = (msg: unknown) => messages.push(msg);

      runner.onMessage(listener);
      runner.offMessage(listener);

      runner.sendMessage({ type: "ping", data: "should-not-receive" });
      await new Promise((r) => setTimeout(r, 50));
      expect(messages.filter((m: any) => m?.type === "pong")).toHaveLength(0);
    });

    it("closes gracefully", async () => {
      runner = create(opts("test-close"));
      await waitForReady(runner);
      expect(runner.closed).toBe(false);

      await runner.close();
      expect(runner.closed).toBe(true);
      expect(runner.ready).toBe(false);
      runner = undefined;
    });

    it("closes via `await using` disposal", async () => {
      {
        await using r = create(opts("test-dispose"));
        runner = r;
        await waitForReady(r);
        expect(r.closed).toBe(false);
      }
      expect(runner.closed).toBe(true);
      runner = undefined;
    });

    it("calls onClose hook", async () => {
      let closeCalled = false;
      runner = create(
        opts("test-hooks", {
          hooks: {
            onClose: () => {
              closeCalled = true;
            },
          },
        }),
      );
      await waitForReady(runner);

      await runner.close();
      expect(closeCalled).toBe(true);
      runner = undefined;
    });

    it("calls onReady hook", async () => {
      const readyPromise = new Promise<void>((resolve) => {
        runner = create(
          opts("test-ready-hook", {
            hooks: {
              onReady: () => resolve(),
            },
          }),
        );
      });
      await readyPromise;
      expect(runner!.ready).toBe(true);
    });

    it.skipIf(skipWorkerEntry)("returns 503 when unavailable", async () => {
      runner = create({
        name: "test-unavailable",
        workerEntry: "/non/existent/path.js",
      });
      const res = await runner.fetch("http://localhost/");
      expect(res.status).toBe(503);
    });

    it("ipc.onOpen sends message on ready", async () => {
      runner = create(opts("test-ipc-open"));
      // Register listener before ready since onOpen fires before the address message
      const opened = new Promise<unknown>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "ipc:opened") {
            resolve(msg);
          }
        });
      });
      await waitForReady(runner!);
      const msg = await opened;
      expect(msg).toEqual({ type: "ipc:opened" });
    });

    it("ipc.onMessage receives and replies", async () => {
      runner = create(opts("test-ipc-msg"));
      // Register reply listener before ready to not miss any messages
      const reply = new Promise<unknown>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "echo-reply") {
            resolve(msg);
          }
        });
      });
      await waitForReady(runner!);

      runner!.sendMessage({ type: "echo", data: "hello-ipc" });
      const msg: any = await reply;
      expect(msg).toEqual({ type: "echo-reply", data: "hello-ipc" });
    });

    it("waitForReady resolves when runner becomes ready", async () => {
      runner = create(opts("test-wait-ready"));
      await runner.waitForReady();
      expect(runner.ready).toBe(true);
    });

    it("waitForReady resolves immediately if already ready", async () => {
      runner = create(opts("test-wait-ready-imm"));
      await waitForReady(runner);
      // Already ready — should resolve immediately
      await runner.waitForReady();
      expect(runner.ready).toBe(true);
    });

    // The waits below outlast the test timeout, so only a prompt rejection passes.
    // Miniflare is skipped: its async init doesn't stop when closed mid-start.
    it.skipIf(name === "MiniflareEnvRunner")(
      "waitForReady rejects promptly with the close cause when closed before ready",
      async () => {
        const r = create(opts("test-wait-ready-closed"));
        runner = r;
        const cause = new Error("closed early");
        const rejected = expect(r.waitForReady(60_000)).rejects.toMatchObject({
          message: "Runner closed before becoming ready: closed early",
          cause,
        });
        await r.close(cause);
        await rejected;
        // Later calls on the closed runner report the cause too.
        await expect(r.waitForReady()).rejects.toMatchObject({
          message: "Runner closed before becoming ready: closed early",
          cause,
        });
      },
    );

    // `self` closes without any worker message here (it used to time out).
    it("waitForReady rejects promptly with the entry error when the entry fails to load", async () => {
      runner = create(
        opts("test-wait-ready-bad-entry", {
          data: { entry: resolve(_dir, "./fixtures/does-not-exist.mjs") },
        }),
      );
      const error = await runner.waitForReady(60_000).catch((error) => error);
      expect(error?.message).toMatch(/^Runner closed before becoming ready: /);
      expect(error?.message).toContain("does-not-exist");
      expect(String(error?.cause?.message)).toContain("does-not-exist");
    });

    it("inspect returns formatted string", async () => {
      runner = create(opts("test-inspect"));
      const pending = inspect(runner);
      expect(pending).toContain("pending");

      await waitForReady(runner);
      const ready = inspect(runner);
      expect(ready).toContain("ready");

      await runner.close();
      const closed = inspect(runner);
      expect(closed).toContain("closed");
      runner = undefined;
    });
  });
}

// --- reloadModule tests ---

const reloadRunners = [
  { name: "NodeWorkerEnvRunner", create: (opts: any) => new NodeWorkerEnvRunner(opts) },
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasBun,
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasDeno,
  },
  // In-process: under vitest, the entry goes through vitest's module runner.
  { name: "SelfEnvRunner", create: (opts: any) => new SelfEnvRunner(opts) },
];

for (const { name, create, skip } of reloadRunners) {
  describe.skipIf(skip ?? false)(`${name} reloadModule`, () => {
    let runner: EnvRunner | undefined;
    let tmpDir: string | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
      if (tmpDir) {
        rmSync(tmpDir, { recursive: true, force: true });
        tmpDir = undefined;
      }
    });

    it("reloads entry module without restarting", async () => {
      tmpDir = mkdtempSync(join(_dir, ".tmp-reload-"));
      const entryPath = join(tmpDir, "app.mjs");

      writeFileSync(entryPath, `export default { fetch() { return new Response("v1"); } };`);

      runner = create({ name: "test-reload", data: { entry: entryPath } });
      await runner.waitForReady();

      const res1 = await runner.fetch("http://localhost/");
      expect(await res1.text()).toBe("v1");

      writeFileSync(entryPath, `export default { fetch() { return new Response("v2"); } };`);
      await runner.reloadModule!();

      const res2 = await runner.fetch("http://localhost/");
      expect(await res2.text()).toBe("v2");
    });

    // The entry is re-imported under its own file URL (plus a cache-busting
    // query), not as a `data:` URL, so its relative imports keep resolving.
    it("reloads an entry with relative imports, keeping its dependencies cached", async () => {
      tmpDir = mkdtempSync(join(_dir, ".tmp-reload-"));
      const entryPath = join(tmpDir, "app.mjs");
      const depPath = join(tmpDir, "dep.mjs");
      const makeEntry = (v: number) => `import { dep } from "./dep.mjs";
export default { fetch() { return new Response("v${v}:" + dep + ":" + (import.meta.dirname === ${JSON.stringify(tmpDir)})); } };`;

      writeFileSync(depPath, `export const dep = "dep1";`);
      writeFileSync(entryPath, makeEntry(1));
      runner = create({ name: "test-reload-relative", data: { entry: entryPath } });
      await runner.waitForReady();
      expect(await (await runner.fetch("http://localhost/")).text()).toBe("v1:dep1:true");

      for (const v of [2, 3]) {
        writeFileSync(entryPath, makeEntry(v));
        writeFileSync(depPath, `export const dep = "dep${v}";`);
        await runner.reloadModule!();
        // Fresh entry; its own (disk) dependency stays cached.
        expect(await (await runner.fetch("http://localhost/")).text()).toBe(`v${v}:dep1:true`);
      }
    });

    it("re-initializes IPC hooks after reload", async () => {
      tmpDir = mkdtempSync(join(_dir, ".tmp-reload-"));
      const entryPath = join(tmpDir, "app.mjs");

      const makeEntry = (v: number) => `
let send;
export default {
  fetch() { return new Response("v${v}"); },
  ipc: {
    onOpen(ctx) { send = ctx.sendMessage; send({ type: "ready", version: ${v} }); },
    onMessage(msg) { if (msg?.type === "echo") send?.({ type: "echo-reply", version: ${v} }); },
    onClose() { send = undefined; },
  },
};`;

      writeFileSync(entryPath, makeEntry(1));
      runner = create({ name: "test-reload-ipc", data: { entry: entryPath } });

      const readyV1 = new Promise<any>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "ready" && msg.version === 1) resolve(msg);
        });
      });
      await runner.waitForReady();
      await readyV1;

      writeFileSync(entryPath, makeEntry(2));

      const readyV2 = new Promise<any>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "ready" && msg.version === 2) resolve(msg);
        });
      });
      await runner.reloadModule!();
      await readyV2;

      const reply = new Promise<any>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "echo-reply") resolve(msg);
        });
      });
      runner.sendMessage({ type: "echo" });
      expect(await reply).toEqual({ type: "echo-reply", version: 2 });
    });
  });
}

// --- upgrade tests ---

const appUpgradeEntry = resolve(_dir, "./fixtures/app-upgrade.mjs");

const upgradeRunners = [
  { name: "NodeWorkerEnvRunner", create: (opts: any) => new NodeWorkerEnvRunner(opts) },
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "SelfEnvRunner",
    create: (opts: any) => new SelfEnvRunner(opts),
    selfRunner: true,
  },
];

for (const { name, create, selfRunner } of upgradeRunners) {
  describe(`${name} upgrade`, () => {
    let runner: EnvRunner | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    if (selfRunner) {
      it("calls entry.upgrade directly", async () => {
        runner = create({ name: "test-upgrade", data: { entry: appUpgradeEntry } });
        await runner.waitForReady();

        // For SelfEnvRunner, verify upgrade is callable with mock objects
        const { PassThrough } = await import("node:stream");
        const socket = new PassThrough();
        const chunks: Buffer[] = [];
        socket.on("data", (chunk: Buffer) => chunks.push(chunk));

        const mockReq = {
          headers: { "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" },
        };

        runner.upgrade!({
          node: { req: mockReq as any, socket: socket as any, head: Buffer.alloc(0) },
        });

        await new Promise((r) => setTimeout(r, 50));
        const written = Buffer.concat(chunks).toString();
        expect(written).toContain("101 Switching Protocols");
      });
    } else {
      it("handles WebSocket upgrade via worker", async () => {
        let address: any;
        runner = create({
          name: "test-upgrade",
          data: { entry: appUpgradeEntry },
          hooks: {
            onReady: (_: any, addr: any) => {
              address = addr;
            },
          },
        });
        await runner.waitForReady();
        expect(address).toBeDefined();

        // Send an HTTP upgrade request to the worker's server directly
        const host = address.host || "127.0.0.1";
        const res = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
          const req = httpRequest({
            hostname: host,
            port: address.port,
            path: "/",
            headers: {
              // The worker only answers its runner.
              ...(runner as any)[kProxyHeaders](),
              "Sec-WebSocket-Version": "13",
              "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
              Connection: "Upgrade",
              Upgrade: "websocket",
            },
          });
          req.on("upgrade", (res) => resolve(res));
          req.on("error", reject);
          req.end();
          setTimeout(() => reject(new Error("Upgrade timeout")), 3000);
        });

        expect(res.headers["x-upgraded"]).toBe("true");
        res.socket?.destroy();
      });
    }
  });
}

// --- RPC tests ---

const appRpcEntry = resolve(_dir, "./fixtures/app-rpc.mjs");

const rpcRunners = [
  { name: "NodeWorkerEnvRunner", create: (opts: any) => new NodeWorkerEnvRunner(opts) },
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasBun,
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasDeno,
  },
  {
    name: "SelfEnvRunner",
    create: (opts: any) => new SelfEnvRunner(opts),
  },
  {
    name: "MiniflareEnvRunner",
    create: (opts: any) => new MiniflareEnvRunner({ miniflare, ...opts }),
  },
];

for (const { name, create, skip } of rpcRunners) {
  describe.skipIf(skip ?? false)(`${name} rpc`, () => {
    let runner: EnvRunner | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    it("resolves with response data", async () => {
      runner = create({ name: "test-rpc", data: { entry: appRpcEntry } });
      await runner.waitForReady();

      const result = await runner.rpc<string>("greet", "world");
      expect(result).toBe("hello world");
    });

    it("rejects when worker returns an error", async () => {
      runner = create({ name: "test-rpc-error", data: { entry: appRpcEntry } });
      await runner.waitForReady();

      await expect(runner.rpc("fail")).rejects.toThrow("something went wrong");
    });

    it("rejects on timeout", async () => {
      runner = create({ name: "test-rpc-timeout", data: { entry: appRpcEntry } });
      await runner.waitForReady();

      // "slow" handler responds after 2s, so a 100ms timeout should fire first
      await expect(runner.rpc("slow", undefined, { timeout: 100 })).rejects.toThrow("timed out");
    });

    it("handles concurrent rpc calls", async () => {
      runner = create({ name: "test-rpc-concurrent", data: { entry: appRpcEntry } });
      await runner.waitForReady();

      const results = await Promise.all([
        runner.rpc<string>("greet", "a"),
        runner.rpc<string>("greet", "b"),
        runner.rpc<string>("greet", "c"),
      ]);
      expect(results).toEqual(["hello a", "hello b", "hello c"]);
    });
  });
}

// --- srvx server options forwarding (#49) ---

const appServerOptionsEntry = resolve(_dir, "./fixtures/app-server-options.mjs");

const serverOptionsRunners = [
  { name: "NodeWorkerEnvRunner", create: (opts: any) => new NodeWorkerEnvRunner(opts) },
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasBun,
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasDeno,
  },
];

for (const { name, create, skip } of serverOptionsRunners) {
  describe.skipIf(skip)(`${name} server options`, () => {
    let runner: EnvRunner | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    it("forwards srvx options from the entry to serve()", async () => {
      runner = create({ name: "server-options", data: { entry: appServerOptionsEntry } });
      await waitForReady(runner);

      // `error` handler
      const errRes = await runner.fetch("/throw");
      expect(errRes.status).toBe(599);
      expect(await errRes.text()).toBe("handled: boom");

      // `maxRequestBodySize`
      const okRes = await runner.fetch("/", { method: "POST", body: "x".repeat(16) });
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe("ok:16");
      const tooLarge = await runner.fetch("/", { method: "POST", body: "x".repeat(17) });
      // Bun enforces the limit natively (empty 413 body); Node/Deno reject the
      // body read and route through the entry's `error` handler.
      expect(tooLarge.status).toBe(413);

      // `trustProxy`
      const ipRes = await runner.fetch("/ip", { headers: { "x-forwarded-for": "198.51.100.7" } });
      expect(await ipRes.text()).toBe("198.51.100.7");
    });

    it("ignores worker-owned listener options (top-level and node/bun/deno)", async () => {
      runner = create({ name: "server-options", data: { entry: appServerOptionsEntry } });
      await waitForReady(runner);
      expect(runner.address).toMatchObject({ host: "127.0.0.1" });
      expect(runner.address?.port).not.toBe(1);
      expect(runner.address?.port).toBeGreaterThan(0);
    });
  });
}

describe("toServerOptions() bun idleTimeout", () => {
  const fetch = () => new Response("ok");

  it("disables Bun's idle timeout behind the proxy unless the entry sets one", () => {
    expect(toServerOptions({ fetch }).bun).toEqual({ idleTimeout: 0 });
    expect(toServerOptions({ fetch, bun: { idleTimeout: 30 } }).bun).toEqual({ idleTimeout: 30 });
  });

  it("keeps Bun's default on a public `listen` address", () => {
    expect(toServerOptions({ fetch }, { port: 3000 }).bun).toBeUndefined();
  });
});

describe("toServerOptions() node keepAliveTimeout", () => {
  const fetch = () => new Response("ok");

  it("disables Node's keep-alive timeout behind the proxy unless the entry sets one", () => {
    expect(toServerOptions({ fetch }).node).toEqual({ keepAliveTimeout: 0 });
    expect(
      toServerOptions({ fetch, node: { keepAliveTimeout: 1000, noDelay: true } }).node,
    ).toEqual({ keepAliveTimeout: 1000, noDelay: true });
  });

  it("keeps Node's default on a public `listen` address", () => {
    expect(toServerOptions({ fetch }, { port: 3000 }).node).toBeUndefined();
  });
});

// The worker closed connections idle for Node's 5s keep-alive timeout while
// the host could be reusing them: `ECONNRESET` (nitrojs/nitro#4693).
describe.concurrent("idle pooled connections", () => {
  const appClientPortEntry = resolve(_dir, "./fixtures/app-client-port.mjs");

  for (const { name, create, skip } of runners.filter((r) =>
    ["NodeWorkerEnvRunner", "NodeProcessEnvRunner", "DenoProcessEnvRunner"].includes(r.name),
  )) {
    it.skipIf(skip ?? false)(
      `${name} keeps them open past Node's keep-alive timeout`,
      { timeout: 30_000 },
      async () => {
        const runner = create({ name: "idle", data: { entry: appClientPortEntry } });
        try {
          await waitForReady(runner);
          const port = await (await runner.fetch("/")).text();
          // Node closes idle connections after `keepAliveTimeout` (5s) plus 1s.
          await new Promise((resolve) => setTimeout(resolve, 7000));
          expect(await (await runner.fetch("/")).text()).toBe(port);
        } finally {
          await runner.close();
        }
      },
    );
  }
});

// Bun's default `idleTimeout` (10s) closed slow responses (nitrojs/nitro#4874).
describe.skipIf(!hasBun)("BunProcessEnvRunner slow response", () => {
  const appSlowResponseEntry = resolve(_dir, "./fixtures/app-slow-response.mjs");
  let runner: EnvRunner | undefined;

  afterEach(async () => {
    await runner?.close();
    runner = undefined;
  });

  it("keeps the connection open past Bun's default idle timeout", { timeout: 30_000 }, async () => {
    runner = new BunProcessEnvRunner({ name: "slow", data: { entry: appSlowResponseEntry } });
    await waitForReady(runner);
    const res = await runner.fetch("/?delay=14000");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok after 14000ms");
  });
});

// Bun's `node:http` client rejected with `EPIPE` instead of returning an early
// response to a streamed body over a unix socket (unjs/env-runner#97).
describe.skipIf(!hasBun)("NodeWorkerEnvRunner unix socket worker (Bun host)", () => {
  it("returns the worker's early response to a streamed body", { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "env-runner-unix-"));
    try {
      const out = execFileSync(
        "bun",
        [resolve(_dir, "./fixtures/bun-unix-host.mjs"), join(dir, "worker.sock")],
        { encoding: "utf8", timeout: 20_000 },
      );
      expect(out).toContain("STATUS 413 200");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- process runner data (IPC handshake instead of the size-limited env) ---

const appIpcLogEntry = resolve(_dir, "./fixtures/app-ipc-log.mjs");

const processRunners = [
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasBun,
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasDeno,
  },
];

for (const { name, create, skip } of processRunners) {
  describe.skipIf(skip ?? false)(`${name} runner data`, () => {
    let runner: EnvRunner | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    it("keeps the init-data handshake out of ipc.onMessage and host listeners", async () => {
      runner = create({ name: "test-data-handshake", data: { entry: appIpcLogEntry } });
      const hostMessages: unknown[] = [];
      runner.onMessage((msg) => hostMessages.push(msg));
      await runner.waitForReady();

      const reply = new Promise<any>((resolve) => {
        runner!.onMessage((msg: any) => {
          if (msg?.type === "ipc-log-reply") resolve(msg);
        });
      });
      runner.sendMessage({ type: "ipc-log" });
      expect((await reply).received).toEqual([{ type: "ipc-log" }]);
      expect(hostMessages).not.toContainEqual({ event: "request-init-data" });
    });

    it("delivers data too large for an env var to the built-in worker", async () => {
      // A single env string is capped at 128 KiB on Linux (`spawn E2BIG`).
      runner = create({
        name: "test-data-large",
        data: { entry: appEntry, blob: "x".repeat(256 * 1024) },
      });
      await runner.waitForReady();
      expect(await (await runner.fetch("/")).text()).toBe("ok");
    });

    it("throws a clear error for data that isn't JSON-serializable", () => {
      expect(() =>
        create({ name: "test-data-bigint", data: { entry: appEntry, big: 1n } }),
      ).toThrow("Runner data must be JSON-serializable");
    });

    it("closes with that error (no unhandled rejection) after async virtual factories", async () => {
      let closeCause: unknown;
      runner = create({
        name: "test-data-bigint-factory",
        hooks: {
          onClose: (_runner: EnvRunner, cause: unknown) => {
            closeCause = cause;
          },
        },
        data: {
          entry: "#entry",
          big: 1n,
          virtual: { "#entry": async () => `export default { fetch: () => new Response("") };` },
        },
      });
      await waitFor(() => runner!.closed);
      expect(String((closeCause as Error)?.message)).toContain(
        "Runner data must be JSON-serializable",
      );
    });
  });
}

// --- Helpers ---

function waitForReady(runner: EnvRunner, timeout = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (runner.ready) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error("Runner did not become ready")), timeout);
    runner.onMessage(() => {
      if (runner.ready) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
}

async function waitFor(predicate: () => boolean, timeout = 1000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for condition");
}
