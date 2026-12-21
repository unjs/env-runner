import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import type { ServerPlugin, ServerRequest } from "srvx";
import { timingSafeEqual } from "node:crypto";
import { applyClientIP, CLIENT_IP_HEADER, parseClientIP, requestIP } from "./client-ip.ts";

/**
 * Workers behind the runner proxy only answer their runner: the host adds its
 * per-runner token (the client IP token, `data[CLIENT_IP_DATA_KEY]`) to every
 * request and upgrade it proxies, and the worker refuses requests without it.
 * With the `listen` option the worker is the public server, so there is no
 * check (`data[SECRET_DATA_KEY]` is unset).
 */

/** Runner data key set (to the runner's token) when the worker must check it. */
export const SECRET_DATA_KEY = "__envRunnerSecret";

/** Request header carrying the runner's token (stripped by the worker). */
export const SECRET_HEADER = "x-env-runner-secret";

/**
 * Runner method returning the headers to add to a request proxied to its
 * worker (`undefined`: none), e.g. by the Bun/Deno WebSocket bridge. Kept as
 * an alias of the public `proxyHeaders()` method.
 */
export const kProxyHeaders: unique symbol = Symbol.for("env-runner.proxyHeaders");

export interface ProxyHeadersProvider {
  proxyHeaders?: (clientIp?: string) => Record<string, string> | undefined;
  [kProxyHeaders]?: (clientIp?: string) => Record<string, string> | undefined;
}

/** A runner's proxy headers: its `proxyHeaders()` method, else the `kProxyHeaders` one. */
export function getProxyHeaders(
  runner: ProxyHeadersProvider | undefined,
  clientIp?: string,
): Record<string, string> | undefined {
  if (typeof runner?.proxyHeaders === "function") {
    return runner.proxyHeaders(clientIp);
  }
  return runner?.[kProxyHeaders]?.(clientIp);
}

/** The headers a host adds to a request proxied to a worker that checks the token. */
export function runnerProxyHeaders(token: string, clientIp?: string): Record<string, string> {
  return clientIp
    ? { [SECRET_HEADER]: token, [CLIENT_IP_HEADER]: `${token} ${clientIp}` }
    : { [SECRET_HEADER]: token };
}

/**
 * `fetch()` headers for a worker that checks the token: the input's (or
 * `init`'s, which win as in the proxy) with the token and the client IP of a
 * srvx request (`request.ip`), without a client-sent client IP.
 */
export function withRunnerHeaders(
  input: string | URL | Request,
  init: RequestInit | undefined,
  token: string,
): Headers {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.delete(CLIENT_IP_HEADER);
  for (const [name, value] of Object.entries(runnerProxyHeaders(token, requestIP(input)))) {
    headers.set(name, value);
  }
  return headers;
}

/**
 * Worker side: refuse requests and upgrades without the runner's token (403),
 * strip it, and apply the client IP (also to upgrades, which bypass
 * `clientIPMiddleware()` on Bun/Deno; on Node.js the upgrade socket's
 * `remoteAddress`). Must be the last plugin, so its middleware runs before
 * the others' (crossws's Bun/Deno upgrade handling included).
 */
export function runnerSecretPlugin(token: string): ServerPlugin {
  const expected = Buffer.from(token);
  const verify = (value: unknown): boolean => {
    if (typeof value !== "string") {
      return false;
    }
    const actual = Buffer.from(value);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };

  return (server) => {
    server.options.middleware.unshift((request, next) => {
      const nodeReq = (request as ServerRequest).runtime?.node?.req as IncomingMessage | undefined;
      const value = nodeReq ? _takeNodeHeader(nodeReq, SECRET_HEADER) : _takeHeader(request);
      if (!verify(value)) {
        return new Response("Forbidden", { status: 403 });
      }
      applyClientIP(request, token);
      return next();
    });

    // Node.js: crossws and `entry.upgrade` listen to the server's `upgrade`
    // event, not the middleware. The http server is created after plugins run.
    const serve = server.serve;
    server.serve = function (this: typeof server) {
      const httpServer = server.node?.server;
      if (httpServer) {
        _guardUpgrades(httpServer, verify, token);
      }
      return serve.call(this);
    } as typeof server.serve;
  };
}

const _guarded = new WeakSet<object>();

function _guardUpgrades(
  httpServer: { emit: (event: string | symbol, ...args: any[]) => boolean },
  verify: (value: unknown) => boolean,
  token: string,
): void {
  if (_guarded.has(httpServer)) {
    return;
  }
  _guarded.add(httpServer);
  const emit = httpServer.emit;
  httpServer.emit = function (event: string | symbol, ...args: any[]) {
    if (event === "upgrade") {
      const [req, socket] = args as [IncomingMessage, Socket];
      if (!verify(_takeNodeHeader(req, SECRET_HEADER))) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return true;
      }
      const clientIp = parseClientIP(_takeNodeHeader(req, CLIENT_IP_HEADER), token);
      if (clientIp) {
        // After an upgrade the http server hands the socket over for good, so
        // this connection (crossws `peer.remoteAddress`) never serves another
        // client. crossws's Node.js peer request has no `ip`.
        Object.defineProperty(socket, "remoteAddress", { value: clientIp, configurable: true });
      }
    }
    return emit.call(this, event, ...args);
  };
}

/** Read and remove a header of a Node.js request (before srvx reads it). */
function _takeNodeHeader(req: IncomingMessage, name: string): unknown {
  const value = req.headers[name];
  if (value === undefined) {
    return undefined;
  }
  delete req.headers[name];
  const raw = req.rawHeaders;
  for (let i = raw.length - 2; i >= 0; i -= 2) {
    if (raw[i]!.toLowerCase() === name) {
      raw.splice(i, 2);
    }
  }
  return value;
}

/**
 * Read and remove the token header of a native request. Deno's incoming
 * request headers are immutable, so they are replaced by a filtered copy there
 * (the request itself stays, as `Deno.upgradeWebSocket()` needs it).
 */
function _takeHeader(request: Request): string | undefined {
  const value = request.headers.get(SECRET_HEADER);
  if (value === null) {
    return undefined;
  }
  try {
    request.headers.delete(SECRET_HEADER);
  } catch {
    const headers = new Headers(request.headers);
    headers.delete(SECRET_HEADER);
    Object.defineProperty(request, "headers", { value: headers, configurable: true });
  }
  return value;
}
