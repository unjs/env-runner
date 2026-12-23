import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import * as miniflare from "miniflare";
import type { EnvRunner, ListenOptions } from "../src/index.ts";
import { EnvServer, RunnerManager, toServerOptions } from "../src/index.ts";
import { NodeWorkerEnvRunner } from "../src/runners/node-worker/runner.ts";
import { NodeProcessEnvRunner } from "../src/runners/node-process/runner.ts";
import { BunProcessEnvRunner } from "../src/runners/bun-process/runner.ts";
import { DenoProcessEnvRunner } from "../src/runners/deno-process/runner.ts";
import { SelfEnvRunner } from "../src/runners/self/runner.ts";
import { MiniflareEnvRunner } from "../src/runners/miniflare/runner.ts";

function hasCommand(cmd: string, args = ["--version"]): boolean {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasBun = hasCommand("bun");
const hasDeno = hasCommand("deno");
const hasOpenSSL = hasCommand("openssl", ["version"]);

const _dir = dirname(fileURLToPath(import.meta.url));
const appEntry = resolve(_dir, "./fixtures/app.mjs");
const appShutdownEntry = resolve(_dir, "./fixtures/app-shutdown.mjs");
const appWebSocketEntry = resolve(_dir, "./fixtures/app-websocket.mjs");
const appShutdownWSEntry = resolve(_dir, "./fixtures/app-shutdown-ws.mjs");
const appServerOptionsEntry = resolve(_dir, "./fixtures/app-server-options.mjs");

const runners = [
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
  { name: "SelfEnvRunner", create: (opts: any) => new SelfEnvRunner(opts) },
];

// A self-signed certificate for `127.0.0.1`.
let tls: { cert: string; key: string } | undefined;
let tlsDir: string | undefined;
beforeAll(() => {
  if (!hasOpenSSL) {
    return;
  }
  tlsDir = mkdtempSync(join(tmpdir(), "env-runner-tls-"));
  const cert = join(tlsDir, "cert.pem");
  const key = join(tlsDir, "key.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  tls = { cert: readFileSync(cert, "utf8"), key: readFileSync(key, "utf8") };
});
afterAll(() => {
  if (tlsDir) {
    rmSync(tlsDir, { recursive: true, force: true });
  }
});

for (const { name, create, skip } of runners) {
  describe.skipIf(skip ?? false)(`${name} listen`, () => {
    let runner: EnvRunner | undefined;

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    it("serves on the public address, and through the host", async () => {
      runner = create({
        name: "listen",
        data: { entry: appEntry },
        listen: { port: 0, hostname: "127.0.0.1" },
      });
      await runner.waitForReady();
      const { host, port, protocol } = runner.address!;
      expect(host).toBe("127.0.0.1");
      expect(port).toBeGreaterThan(0);
      expect(protocol).toBeUndefined();

      const res = await fetch(`http://127.0.0.1:${port}/`);
      expect(await res.text()).toBe("ok");
      expect(await (await runner.fetch("/")).text()).toBe("ok");
    });

    it("reports a wildcard hostname as loopback", async () => {
      runner = create({
        name: "listen-wildcard",
        data: { entry: appEntry },
        listen: { port: 0, hostname: "0.0.0.0" },
      });
      await runner.waitForReady();
      expect(runner.address?.host).toBe("127.0.0.1");
      expect(await (await runner.fetch("/")).text()).toBe("ok");
    });

    it("listens on the `PORT` env var by default", async () => {
      // Unset `PORT` in the test env would mean 3000, which may be taken.
      const port = await freePort();
      const previous = process.env.PORT;
      process.env.PORT = String(port);
      try {
        runner = create({ name: "listen-env", data: { entry: appEntry }, listen: {} });
        await runner.waitForReady();
      } finally {
        if (previous === undefined) {
          delete process.env.PORT;
        } else {
          process.env.PORT = previous;
        }
      }
      expect(runner.address?.port).toBe(port);
      expect(await (await fetch(`http://localhost:${port}/`)).text()).toBe("ok");
    });

    it("starts with an empty `HOST`, and with an empty entry `hostname`", async () => {
      await withEnv({ HOST: "" }, async () => {
        const dir = mkdtempSync(join(tmpdir(), "env-runner-empty-host-"));
        onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
        const emptyEntry = join(dir, "app.mjs");
        writeFileSync(
          emptyEntry,
          `export default { hostname: "", fetch: () => new Response("ok") };`,
        );
        for (const [entry, entryOptions] of [
          [appEntry, false],
          [emptyEntry, true],
        ] as const) {
          await runner?.close();
          runner = create({
            name: "listen-empty",
            data: { entry },
            listen: { port: 0, entryOptions },
          });
          await runner!.waitForReady();
          expect(await (await runner!.fetch("/")).text()).toBe("ok");
        }
      });
    });

    it("listens on all interfaces with `hostname: true`, also when `HOST` is set", async () => {
      // An address no local interface has: binding it would fail.
      const previous = process.env.HOST;
      process.env.HOST = "203.0.113.1";
      try {
        runner = create({
          name: "listen-all",
          data: { entry: appEntry },
          listen: { port: 0, hostname: true },
        });
        await runner.waitForReady();
      } finally {
        if (previous === undefined) {
          delete process.env.HOST;
        } else {
          process.env.HOST = previous;
        }
      }
      const { host, port } = runner.address!;
      expect(["127.0.0.1", "::1"]).toContain(host);
      expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("ok");
      expect(await (await runner.fetch("/")).text()).toBe("ok");
    });

    it("uses the entry's `port` with `entryOptions`, after `listen` and before `PORT`", async () => {
      const [entryPort, envPort] = [await freePort(), await freePort()];
      // A file: Vitest would resolve a virtual entry of the self runner itself.
      const dir = mkdtempSync(join(tmpdir(), "env-runner-entry-options-"));
      onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
      const data = { entry: join(dir, "app.mjs") };
      writeFileSync(
        data.entry,
        `export default {
          port: Number("${entryPort}"),
          hostname: "127.0.0.1",
          fetch: () => new Response("ok"),
        };`,
      );
      const start = async (listen: object, env: Record<string, string | undefined>) => {
        await runner?.close();
        await withEnv({ PORT: undefined, HOST: undefined, ...env }, async () => {
          runner = create({ name: "listen-entry-options", data, listen });
          await runner!.waitForReady();
        });
        return runner!.address!;
      };
      expect(await start({ entryOptions: true }, {})).toMatchObject({
        host: "127.0.0.1",
        port: entryPort,
      });
      expect(await (await fetch(`http://127.0.0.1:${entryPort}/`)).text()).toBe("ok");
      expect((await start({ entryOptions: true }, { PORT: String(envPort) })).port).toBe(entryPort);
      const { port } = await start({ entryOptions: true, port: 0 }, { PORT: String(envPort) });
      expect([0, entryPort, envPort]).not.toContain(port);
      expect((await start({}, { PORT: String(envPort) })).port).toBe(envPort);
    });

    it("upgrades WebSockets on the public address", async () => {
      runner = create({
        name: "listen-ws",
        data: { entry: appWebSocketEntry },
        listen: { port: 0, hostname: "127.0.0.1" },
      });
      await runner.waitForReady();
      const ws = new WebSocket(`ws://127.0.0.1:${runner.address!.port}/_ws`);
      const message = await new Promise<string>((resolve, reject) => {
        ws.addEventListener("message", (event) => resolve(String(event.data)));
        ws.addEventListener("error", () => reject(new Error("WebSocket error")));
      });
      ws.close();
      expect(message).toBe("welcome");
    });

    it.skipIf(!hasOpenSSL)("serves HTTPS with `tls`, also through the host", async () => {
      runner = create({
        name: "listen-tls",
        data: { entry: appEntry },
        listen: { port: 0, hostname: "127.0.0.1", tls },
      });
      await runner.waitForReady();
      const { port, protocol } = runner.address!;
      expect(protocol).toBe("https");

      const body = await new Promise<string>((resolve, reject) => {
        httpsRequest({ host: "127.0.0.1", port, path: "/", rejectUnauthorized: false }, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.on("end", () => resolve(data));
        })
          .on("error", reject)
          .end();
      });
      expect(body).toBe("ok");
      expect(await (await runner.fetch("/")).text()).toBe("ok");
      const large = await runner.fetch("/large-header?size=20000");
      expect(large.headers.get("x-large")).toHaveLength(20_000);
    });

    it("closes with the listen error when the port is taken", async () => {
      const server = createServer();
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        let cause: unknown;
        runner = create({
          name: "listen-in-use",
          data: { entry: appEntry },
          listen: { port, hostname: "127.0.0.1" },
          hooks: {
            onClose: (_runner: EnvRunner, closeCause: unknown) => {
              cause = closeCause;
            },
          },
        });
        await expect(runner.waitForReady()).rejects.toThrow("Runner closed before becoming ready");
        // Node.js: `EADDRINUSE: address already in use`, Bun: `Is port ... in use?`,
        // Deno: `Address already in use`.
        expect(String((cause as Error)?.message)).toMatch(/in use/i);
      } finally {
        server.close();
      }
    });

    it("shutdown() waits for in-flight requests, then runs ipc.onClose", async () => {
      runner = create({
        name: "listen-shutdown",
        data: { entry: appShutdownEntry },
        listen: { port: 0, hostname: "127.0.0.1" },
      });
      const messages: string[] = [];
      runner.onMessage((message: any) => {
        if (typeof message?.type === "string" && message.type !== "pong") {
          messages.push(message.type);
        }
      });
      await runner.waitForReady();
      const started = new Promise<void>((resolve) => {
        runner!.onMessage((message: any) => message?.type === "slow-started" && resolve());
      });
      const slow = fetch(`http://127.0.0.1:${runner.address!.port}/slow`);
      await started;

      await runner.shutdown!();
      expect(runner.closed).toBe(true);
      expect(await (await slow).text()).toBe("slow");
      expect(messages).toEqual(["slow-started", "slow-responded", "ipc-closed"]);
    });

    it("shutdown() runs ipc.onClose with a WebSocket still open", async () => {
      runner = create({
        name: "listen-shutdown-ws",
        data: { entry: appShutdownWSEntry },
        listen: { port: 0, hostname: "127.0.0.1" },
      });
      const closed = new Promise<void>((resolve) => {
        runner!.onMessage((message: any) => message?.type === "ipc-closed" && resolve());
      });
      await runner.waitForReady();
      const ws = new WebSocket(`ws://127.0.0.1:${runner.address!.port}/`);
      await new Promise((resolve, reject) => {
        ws.addEventListener("message", resolve);
        ws.addEventListener("error", () => reject(new Error("WebSocket error")));
      });

      let ipcClosed = false;
      closed.then(() => (ipcClosed = true));
      await runner.shutdown!(2000);
      ws.close();
      expect(ipcClosed).toBe(true);
    });

    it("RunnerManager.shutdown() shuts the active runner down", async () => {
      runner = create({ name: "manager-shutdown", data: { entry: appShutdownEntry } });
      const manager = new RunnerManager(runner);
      // Through the manager: its listeners stay attached until the runner closed.
      const messages: string[] = [];
      manager.onMessage((message: any) => message?.type && messages.push(message.type));
      await manager.waitForReady();
      await manager.shutdown();
      expect(messages).toContain("ipc-closed");
      expect(manager.closed).toBe(true);
      expect(runner.closed).toBe(true);
    });

    it("RunnerManager.close() during shutdown() closes the runner", async () => {
      runner = create({ name: "manager-shutdown-close", data: { entry: appShutdownWSEntry } });
      const manager = new RunnerManager(runner);
      await manager.waitForReady();
      const shutdown = manager.shutdown(60_000);
      await manager.close();
      expect(runner.closed).toBe(true);
      await shutdown;
    });
  });
}

describe("toServerOptions() with listen", () => {
  const fetch = () => new Response("ok");

  it("uses the listen address instead of the loopback one", () => {
    expect(
      toServerOptions({ fetch, port: 1, hostname: "203.0.113.1" }, { port: 3000 }),
    ).toMatchObject({ port: 3000, hostname: undefined, silent: true, gracefulShutdown: false });
  });

  it("binds all interfaces with `hostname: true`, ignoring `HOST`", () => {
    const options = toServerOptions(
      { fetch, node: { host: "::1", ipv6Only: true }, bun: { hostname: "::1" } },
      { port: 3000, hostname: true },
    );
    expect(options.hostname).toBeUndefined();
    // Set but undefined: spread over srvx's `HOST` fallback.
    expect(options.node).toStrictEqual({ ipv6Only: true, host: undefined });
    expect(options.bun).toStrictEqual({ hostname: undefined });
    expect(options.deno).toStrictEqual({ hostname: undefined });
    expect(toServerOptions({ fetch }, { port: 3000, hostname: "::" }).node).toBeUndefined();
  });

  it("treats an empty `PORT` as unset", () => {
    withEnv({ PORT: "" }, () => {
      expect(toServerOptions({ fetch }, {}).port).toBe(3000);
      expect(toServerOptions({ fetch }, { port: "" }).port).toBe(3000);
      expect(toServerOptions({ fetch }, { port: 0 }).port).toBe(0);
    });
    withEnv({ PORT: "4000" }, () => {
      expect(toServerOptions({ fetch }, { port: "" }).port).toBe("4000");
    });
  });

  it("binds all interfaces with an empty `HOST` or `hostname`", () => {
    const allInterfaces = { hostname: undefined, node: { host: undefined } };
    withEnv({ HOST: "" }, () => {
      const options = toServerOptions({ fetch }, { port: 0 });
      expect(options).toMatchObject(allInterfaces);
      expect(options.node).toHaveProperty("host");
      expect(toServerOptions({ fetch }, { port: 0, hostname: "::1" }).hostname).toBe("::1");
    });
    withEnv({ HOST: "127.0.0.1" }, () => {
      const options = toServerOptions({ fetch }, { port: 0, hostname: "" });
      expect(options).toMatchObject(allInterfaces);
      expect(options.node).toHaveProperty("host");
    });
  });

  it("ignores the entry's `node.fd` and `node.handle`", () => {
    const node = { fd: 3, handle: {}, ipv6Only: true } as any;
    expect(toServerOptions({ fetch, node }, { port: 0 }).node).toStrictEqual({ ipv6Only: true });
    expect(toServerOptions({ fetch, node }).node).toStrictEqual({
      ipv6Only: true,
      keepAliveTimeout: 0,
    });
  });

  it("keeps the entry's `reusePort` unless listen sets it", () => {
    expect(toServerOptions({ fetch, reusePort: true }, { port: 3000 }).reusePort).toBe(true);
    expect(
      toServerOptions({ fetch, reusePort: true }, { port: 3000, reusePort: false }).reusePort,
    ).toBe(false);
  });
});

describe("toServerOptions() with listen.entryOptions", () => {
  const fetch = () => new Response("ok");
  const entry = {
    fetch,
    port: 8080,
    hostname: "127.0.0.1",
    protocol: "http" as const,
    tls: { cert: "entry-cert", key: "entry-key" },
    silent: false,
    node: { http2: false, path: "/tmp/entry.sock", port: 1 },
  };
  const resolveOptions = (
    listen?: ListenOptions,
    env: Record<string, string | undefined> = {},
    overrides: object = {},
  ) =>
    withEnv({ PORT: undefined, HOST: undefined, ...env }, () =>
      toServerOptions({ ...entry, ...overrides }, listen),
    );

  it("falls back to the entry's options", () => {
    const options = resolveOptions({ entryOptions: true });
    expect(options).toMatchObject({
      port: 8080,
      hostname: "127.0.0.1",
      protocol: "http",
      tls: entry.tls,
      silent: false,
      gracefulShutdown: false,
    });
    // Nested listener options stay ignored.
    expect(options.node).toStrictEqual({ http2: false });
    expect(options).not.toHaveProperty("entryOptions");
  });

  it("prefers `listen`, then the entry over `PORT`/`HOST`", () => {
    const env = { PORT: "0", HOST: "::1" };
    expect(resolveOptions({ entryOptions: true }, env)).toMatchObject({
      port: 8080,
      hostname: "127.0.0.1",
    });
    // Only the env sets them (`HOST` is read by srvx).
    expect(
      resolveOptions({ entryOptions: true }, env, { port: undefined, hostname: undefined }),
    ).toMatchObject({ port: "0", hostname: undefined });
    const tls = { cert: "cert", key: "key" };
    expect(
      resolveOptions(
        { entryOptions: true, port: 0, hostname: "localhost", tls, silent: true },
        env,
      ),
    ).toMatchObject({ port: 0, hostname: "localhost", protocol: undefined, tls, silent: true });
    expect(resolveOptions({ entryOptions: true }, {}, { port: 0 }).port).toBe(0);
  });

  it("treats empty values as unset", () => {
    const listen = { entryOptions: true, port: "", hostname: "", tls: {} };
    expect(resolveOptions(listen)).toMatchObject({
      port: 8080,
      hostname: "127.0.0.1",
      tls: entry.tls,
      protocol: "http",
    });
    const options = resolveOptions(
      listen,
      { PORT: "4000", HOST: "::1" },
      { port: "", hostname: "", node: undefined },
    );
    // `hostname` and `node.host` unset: srvx reads `HOST`.
    expect(options).toMatchObject({ port: "4000", hostname: undefined });
    expect(options.node).toBeUndefined();
  });

  it("binds all interfaces with `hostname: true`, ignoring the entry's", () => {
    const options = resolveOptions({ entryOptions: true, hostname: true }, { HOST: "::1" });
    expect(options.hostname).toBeUndefined();
    expect(options.node).toStrictEqual({ http2: false, host: undefined });
  });

  it("ignores the entry's options by default, and without `listen`", () => {
    const options = resolveOptions({});
    expect(options).toMatchObject({
      port: 3000,
      hostname: undefined,
      protocol: undefined,
      tls: undefined,
      silent: true,
    });
    expect(options.node).toStrictEqual({});
    expect(resolveOptions()).toMatchObject({ port: 0, hostname: "127.0.0.1", silent: true });
  });
});

describe("EnvServer shutdown", () => {
  it("doesn't attach a runner (or watch) when shut down while starting", async () => {
    const server = new EnvServer({ entry: appEntry, watch: true });
    const started = server.start();
    await server.shutdown();
    await started;
    expect(server.ready).toBe(false);
    expect(server.runner?.closed).toBe(true);
    expect((server as any)._watchers).toHaveLength(0);
    expect((await server.fetch("/")).status).toBe(503);
  });
});

describe("SelfEnvRunner listen", () => {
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

  it("applies the entry's srvx options, also to runner.fetch()", async () => {
    runner = new SelfEnvRunner({
      name: "self-listen-options",
      data: { entry: appServerOptionsEntry },
      listen: { port: 0, hostname: "127.0.0.1" },
    });
    await runner.waitForReady();
    const { port } = runner.address!;
    // The entry's own `port`/`hostname` are ignored.
    expect(port).not.toBe(1);
    expect(await (await fetch(`http://127.0.0.1:${port}/throw`)).text()).toBe("handled: boom");
    expect(await (await runner.fetch("/throw")).text()).toBe("handled: boom");
  });

  it("serves the reloaded entry on the public address", async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "env-runner-self-listen-"));
    const entry = join(tmpDir, "app.mjs");
    writeFileSync(entry, `export default { fetch: () => new Response("v1") };`);
    runner = new SelfEnvRunner({
      name: "self-listen-reload",
      data: { entry },
      listen: { port: 0, hostname: "127.0.0.1" },
    });
    await runner.waitForReady();
    const url = `http://127.0.0.1:${runner.address!.port}/`;
    expect(await (await fetch(url)).text()).toBe("v1");
    writeFileSync(entry, `export default { fetch: () => new Response("v2") };`);
    await runner.reloadModule!();
    expect(await (await fetch(url)).text()).toBe("v2");
  });

  it("close() drops open WebSockets and stops listening", async () => {
    runner = new SelfEnvRunner({
      name: "self-listen-close-ws",
      data: { entry: appShutdownWSEntry },
      listen: { port: 0, hostname: "127.0.0.1" },
    });
    await runner.waitForReady();
    const { port } = runner.address!;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
    await new Promise((resolve, reject) => {
      ws.addEventListener("message", resolve);
      ws.addEventListener("error", () => reject(new Error("WebSocket error")));
    });
    const wsClosed = new Promise((resolve) => ws.addEventListener("close", resolve));
    await runner.close();
    await wsClosed;
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });
});

describe("listen on runners without a worker server", () => {
  it("MiniflareEnvRunner closes with an error", async () => {
    const runner = new MiniflareEnvRunner({
      miniflare,
      name: "miniflare-listen",
      data: { entry: appEntry },
      listen: { port: 0 },
    } as any);
    await expect(runner.waitForReady()).rejects.toMatchObject({
      cause: { message: "Cannot use listen: the miniflare runner does not support it" },
    });
  });
});

/** Run `fn` with env vars set (`undefined`: unset), restored once it settles. */
function withEnv<T>(env: Record<string, string | undefined>, fn: () => T): T {
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  const apply = (values: Record<string, string | undefined>) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
  apply(env);
  let result: T;
  try {
    result = fn();
  } catch (error) {
    apply(previous);
    throw error;
  }
  if (result instanceof Promise) {
    return result.finally(() => apply(previous)) as T;
  }
  apply(previous);
  return result;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => resolve(port));
    });
  });
}
