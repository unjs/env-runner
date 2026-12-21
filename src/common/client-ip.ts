import type { ServerMiddleware, ServerRequest } from "srvx";

/**
 * Carries the client IP from the runner to its worker server, as
 * `<token> <ip>`. The worker only trusts it with its runner's token (a client
 * can send the header too) and always removes it.
 */
export const CLIENT_IP_HEADER = "x-env-runner-client-ip";

/** Runner data key of the runner's client IP token. */
export const CLIENT_IP_DATA_KEY = "__envRunnerClientIP";

/** The client IP of a fetch input (a srvx request's `ip`). */
export function requestIP(input: unknown): string | undefined {
  const ip = (input as { ip?: unknown } | null | undefined)?.ip;
  return typeof ip === "string" && ip ? ip : undefined;
}

/**
 * Headers for the worker request when the client IP is known: the request's
 * (`init.headers` win, as in the proxy) with {@link CLIENT_IP_HEADER} set.
 * Without it, a client-sent header reaches the worker, which drops it.
 */
export function withClientIPHeader(
  input: string | URL | Request,
  init: RequestInit | undefined,
  token: string,
): Headers | undefined {
  const ip = requestIP(input);
  if (!ip) {
    return undefined;
  }
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set(CLIENT_IP_HEADER, `${token} ${ip}`);
  return headers;
}

/**
 * Worker middleware: sets `request.ip` from {@link CLIENT_IP_HEADER} when it
 * has the runner's `token`, and removes the header from every request.
 */
export function clientIPMiddleware(token: string): ServerMiddleware {
  return (request, next) => {
    applyClientIP(request, token);
    return next();
  };
}

/**
 * Set `request.ip` from {@link CLIENT_IP_HEADER} when it has the runner's
 * `token`, and remove the header (see {@link clientIPMiddleware}).
 */
export function applyClientIP(request: ServerRequest, token: string): void {
  const value = request.headers.get(CLIENT_IP_HEADER);
  if (value !== null) {
    _removeHeader(request);
    const ip = parseClientIP(value, token);
    if (ip) {
      Object.defineProperty(request, "ip", { value: ip, enumerable: true, configurable: true });
    }
  }
}

/** The IP of a {@link CLIENT_IP_HEADER} value with the runner's `token`. */
export function parseClientIP(value: unknown, token: string): string | undefined {
  const prefix = `${token} `;
  return typeof value === "string" && value.startsWith(prefix)
    ? value.slice(prefix.length).trim() || undefined
    : undefined;
}

function _removeHeader(request: ServerRequest) {
  try {
    request.headers.delete(CLIENT_IP_HEADER);
  } catch {
    // Immutable (Deno): shadow them with a copy.
    const headers = new Headers(request.headers);
    headers.delete(CLIENT_IP_HEADER);
    Object.defineProperty(request, "headers", { value: headers, configurable: true });
  }
  // The Node.js request, for code reading it directly.
  const req = request.runtime?.node?.req;
  if (req) {
    delete req.headers[CLIENT_IP_HEADER];
    const raw = req.rawHeaders;
    for (let i = raw.length - 2; i >= 0; i -= 2) {
      if (raw[i]!.toLowerCase() === CLIENT_IP_HEADER) {
        raw.splice(i, 2);
      }
    }
  }
}
