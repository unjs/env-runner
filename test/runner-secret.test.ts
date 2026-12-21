import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import { RunnerManager, type EnvRunner } from "../src/index.ts";
import { kProxyHeaders, SECRET_HEADER, withRunnerHeaders } from "../src/common/runner-secret.ts";
import { CLIENT_IP_HEADER } from "../src/common/client-ip.ts";
import { NodeWorkerEnvRunner } from "../src/runners/node-worker/runner.ts";
import { NodeProcessEnvRunner } from "../src/runners/node-process/runner.ts";
import { BunProcessEnvRunner } from "../src/runners/bun-process/runner.ts";
import { DenoProcessEnvRunner } from "../src/runners/deno-process/runner.ts";
import { SelfEnvRunner } from "../src/runners/self/runner.ts";
import { VercelEnvRunner } from "../src/runners/vercel/runner.ts";
import { NetlifyEnvRunner } from "../src/runners/netlify/runner.ts";

function hasRuntime(cmd: string): boolean {
  try {
    execFileSync(cmd, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const _dir = dirname(fileURLToPath(import.meta.url));
const clientEntry = resolve(_dir, "./fixtures/app-client.mjs");
const headersEntry = resolve(_dir, "./fixtures/app-headers.mjs");

/** A srvx-like request: a `Request` with the client address as `ip`. */
function clientRequest(url: string, ip: string, init?: RequestInit): Request {
  const request = new Request(url, init);
  Object.defineProperty(request, "ip", { value: ip, enumerable: true });
  return request;
}

const runners = [
  { name: "NodeWorkerEnvRunner", create: (opts: any) => new NodeWorkerEnvRunner(opts) },
  { name: "NodeProcessEnvRunner", create: (opts: any) => new NodeProcessEnvRunner(opts) },
  {
    name: "BunProcessEnvRunner",
    create: (opts: any) => new BunProcessEnvRunner(opts),
    skip: !hasRuntime("bun"),
  },
  {
    name: "DenoProcessEnvRunner",
    create: (opts: any) => new DenoProcessEnvRunner(opts),
    skip: !hasRuntime("deno"),
  },
];

for (const { name, create, skip } of runners) {
  describe.skipIf(skip ?? false)(`${name} worker secret`, () => {
    let runner: EnvRunner | undefined;
    let front: Server | undefined;

    afterEach(async () => {
      await new Promise((r) => (front ? front.close(r) : r(undefined)));
      front = undefined;
      await runner?.close();
      runner = undefined;
    });

    async function start(): Promise<{ url: string; headers: Record<string, string> }> {
      runner = create({ name: "secret", data: { entry: clientEntry } });
      await runner.waitForReady();
      const { host, port } = runner.address!;
      return {
        url: `http://${host || "127.0.0.1"}:${port}/`,
        headers: runner.proxyHeaders!()!,
      };
    }

    it("returns the proxy headers from `proxyHeaders()` (also on the manager)", async () => {
      const { headers } = await start();
      expect(headers).toEqual({ [SECRET_HEADER]: expect.stringMatching(/^[\da-f-]{36}$/) });
      const token = headers[SECRET_HEADER];
      expect(runner!.proxyHeaders!("203.0.113.7")).toEqual({
        [SECRET_HEADER]: token,
        [CLIENT_IP_HEADER]: `${token} 203.0.113.7`,
      });
      // The symbol stays an alias.
      expect((runner as any)[kProxyHeaders]("203.0.113.7")).toEqual(
        runner!.proxyHeaders!("203.0.113.7"),
      );
      const manager = new RunnerManager(runner);
      expect(manager.proxyHeaders("203.0.113.7")).toEqual(runner!.proxyHeaders!("203.0.113.7"));
      expect(new RunnerManager().proxyHeaders()).toBeUndefined();
    });

    it("refuses requests without the runner's secret", async () => {
      const { url, headers } = await start();
      expect(headers[SECRET_HEADER]).toMatch(/^[\da-f-]{36}$/);

      const direct = await fetch(url);
      expect(direct.status).toBe(403);
      const wrong = await fetch(url, { headers: { [SECRET_HEADER]: "0".repeat(36) } });
      expect(wrong.status).toBe(403);
      const multibyte = await fetch(url, {
        headers: { [SECRET_HEADER]: encodeURIComponent("é".repeat(43)) },
      });
      expect(multibyte.status).toBe(403);

      const allowed = await fetch(url, { headers });
      expect(allowed.status).toBe(200);
    });

    it("proxies with the secret and strips the runner headers", async () => {
      await start();
      const res = await runner!.fetch("http://localhost/");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ secret: null, clientIp: null });
      // No client address given: the proxy's (loopback).
      expect(body.ip).toMatch(/127\.0\.0\.1|::1/);
    });

    it("sets `request.ip` to the client address of a srvx request", async () => {
      await start();
      const res = await runner!.fetch(clientRequest("http://localhost/", "203.0.113.7"));
      expect(await res.json()).toEqual({ ip: "203.0.113.7", secret: null, clientIp: null });
    });

    it("ignores a client-sent client address", async () => {
      await start();
      const spoofed = { [CLIENT_IP_HEADER]: "198.51.100.1" };
      const plain = await (await runner!.fetch("http://localhost/", { headers: spoofed })).json();
      expect(plain.ip).not.toBe("198.51.100.1");
      const withIp = await runner!.fetch(
        clientRequest("http://localhost/", "203.0.113.7", { headers: spoofed }),
      );
      expect((await withIp.json()).ip).toBe("203.0.113.7");
    });

    it("refuses WebSocket upgrades without the secret", async () => {
      const { url } = await start();
      const ws = new WebSocket(url.replace("http", "ws"));
      const result = await new Promise<string>((resolve) => {
        ws.addEventListener("open", () => resolve("open"));
        ws.addEventListener("error", () => resolve("error"));
      });
      expect(result).toBe("error");
    });

    it("proxies upgrades with the secret and the client address", async () => {
      await start();
      front = createServer((_req, res) => res.end());
      front.on("upgrade", (req, socket, head) => {
        // Stand in for a remote client.
        Object.defineProperty(req.socket, "remoteAddress", { value: "203.0.113.9" });
        req.headers[CLIENT_IP_HEADER] = "198.51.100.1";
        runner!.upgrade!({ node: { req, socket: socket as Socket, head } });
      });
      await new Promise<void>((r) => front!.listen(0, "127.0.0.1", r));
      const { port } = front.address() as AddressInfo;

      const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
      const message = await new Promise<string>((resolve, reject) => {
        ws.addEventListener("message", (event) => resolve(String(event.data)));
        ws.addEventListener("error", () => reject(new Error("WebSocket error")));
      });
      ws.close();
      const peer = JSON.parse(message);
      expect(peer.secret).toBeNull();
      // Node.js: crossws's peer request has no `ip`, its socket's address is
      // the client's. Bun/Deno: the peer's `request.ip`.
      if (name.startsWith("Node")) {
        expect(peer.remoteAddress).toBe("203.0.113.9");
      } else {
        expect(peer.ip).toBe("203.0.113.9");
      }
    });
  });
}

describe("worker secret: runners without one", () => {
  let runner: EnvRunner | undefined;

  afterEach(async () => {
    await runner?.close();
    runner = undefined;
  });

  it("has no secret with `listen` (the worker is the public server)", async () => {
    runner = new NodeWorkerEnvRunner({
      name: "secret-listen",
      data: { entry: clientEntry },
      listen: { port: 0, hostname: "127.0.0.1" },
    });
    await runner.waitForReady();
    expect(runner.proxyHeaders!()).toBeUndefined();
    const res = await fetch(`http://127.0.0.1:${runner.address!.port}/`, {
      headers: { [CLIENT_IP_HEADER]: "198.51.100.1" },
    });
    expect(res.status).toBe(200);
    // Not trusted without the runner's token, and removed.
    expect(await res.json()).toMatchObject({ ip: "127.0.0.1", clientIp: null });
    // Through the host: the client IP (with the token).
    const proxied = await runner.fetch(clientRequest("http://localhost/", "203.0.113.7"));
    expect(await proxied.json()).toEqual({ ip: "203.0.113.7", secret: null, clientIp: null });
  });

  it("self runner keeps the request's own `ip`", async () => {
    runner = new SelfEnvRunner({ name: "secret-self", data: { entry: clientEntry } });
    await runner.waitForReady();
    expect(runner.proxyHeaders!()).toBeUndefined();
    const res = await runner.fetch(clientRequest("http://localhost/", "203.0.113.7"));
    expect(await res.json()).toEqual({ ip: "203.0.113.7", secret: null, clientIp: null });
  });
});

describe("worker secret: Vercel and Netlify runners", () => {
  let runner: EnvRunner | undefined;

  afterEach(async () => {
    await runner?.close();
    runner = undefined;
  });

  for (const [name, create, header] of [
    ["VercelEnvRunner", (opts: any) => new VercelEnvRunner(opts), "x-vercel-forwarded-for"],
    ["NetlifyEnvRunner", (opts: any) => new NetlifyEnvRunner(opts), "x-nf-client-connection-ip"],
  ] as const) {
    it(`${name}: client address in \`request.ip\` and the platform headers`, async () => {
      runner = create({ name: "secret-platform", data: { entry: clientEntry } });
      await runner.waitForReady();
      const res = await runner.fetch(clientRequest("http://localhost/", "203.0.113.7"));
      expect(await res.json()).toEqual({ ip: "203.0.113.7", secret: null, clientIp: null });
      await runner.close();

      runner = create({ name: "secret-platform-headers", data: { entry: headersEntry } });
      await runner.waitForReady();
      const headers = await (
        await runner.fetch(clientRequest("http://localhost/", "203.0.113.7"))
      ).json();
      expect(headers).toMatchObject({ [header]: "203.0.113.7", "x-real-ip": "203.0.113.7" });
      expect(headers[SECRET_HEADER]).toBeUndefined();
    });
  }
});

describe("withRunnerHeaders()", () => {
  it("uses `init.headers` over the request's, like the proxy", () => {
    const request = clientRequest("http://localhost/", "203.0.113.7", { headers: { a: "1" } });
    const headers = withRunnerHeaders(request, { headers: { b: "2" } }, "s");
    expect(headers.get("a")).toBeNull();
    expect(headers.get("b")).toBe("2");
    expect(headers.get(SECRET_HEADER)).toBe("s");
    expect(headers.get(CLIENT_IP_HEADER)).toBe("s 203.0.113.7");
  });

  it("removes a client-sent address without a client address", () => {
    const headers = withRunnerHeaders(
      "http://localhost/",
      { headers: { [CLIENT_IP_HEADER]: "198.51.100.1" } },
      "s",
    );
    expect(headers.has(CLIENT_IP_HEADER)).toBe(false);
  });
});
