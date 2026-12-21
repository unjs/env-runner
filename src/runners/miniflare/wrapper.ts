import type { WorkerExportType } from "./exports.ts";
import { generateExportStubs } from "./exports.ts";

const IPC_PATH = "/__env_runner_ipc";

/** Service binding name used for cross-request IPC (worker → runner). */
export const IPC_BINDING = "__ENV_RUNNER_IPC";

/** Binding name for workerd's `UnsafeEval` API (used to import the entry). */
export const UNSAFE_EVAL_BINDING = "__ENV_RUNNER_UNSAFE_EVAL__";

/**
 * Text binding with the token the runner sends (`x-env-runner-secret`) on the
 * wrapper's IPC requests: workerd's sockets answer any local process.
 */
export const IPC_TOKEN_BINDING = "__ENV_RUNNER_IPC_TOKEN";

/** Request header carrying the IPC token (same as the worker secret header). */
export const IPC_TOKEN_HEADER = "x-env-runner-secret";

/**
 * Wrapper module around the user entry. Requests are handled like
 * `srvx/cloudflare`; `fetch` also receives `(request, env, ctx)`. IPC uses a
 * persistent WebSocket pair, plus `__ENV_RUNNER_IPC` for worker → host messages
 * once a user request was seen (workerd forbids cross-request I/O on the socket).
 */
export function generateWrapper(
  entryPath: string,
  opts?: {
    dynamicOnly?: boolean;
    captureErrors?: boolean;
    /** Worker exports, as stubs resolving the entry's classes on use, or a module specifier re-exported with `export *`. */
    exports?: Record<string, WorkerExportType> | string;
    /** Stub names the config declares (default: all); the others get a deploy hint. */
    configuredExports?: string[];
    /** Import `node:process` as the `process` global (needs `nodejs_compat`). Default: `true`. */
    nodeCompat?: boolean;
    /** `crossws/server` (`workerd` condition), resolved from env-runner (not the entry). Default: the bare specifier. */
    crosswsServer?: string;
    /** crossws Cloudflare options set under the entry's `websocket.options.cloudflare` (which wins). */
    crossws?: { bindingName?: string; instanceName?: string };
  },
): string {
  // Without `nodejs_compat` (`no_nodejs_compat`), `node:process` can't resolve
  // and would stop workerd from starting.
  const processShim =
    opts?.nodeCompat === false
      ? ""
      : `import __process from "node:process";
if (!globalThis.process) { globalThis.process = __process; }`;
  // Static `export *` would make ModuleLocator walk the entry's imports at startup.
  const staticReExport = opts?.dynamicOnly ? "" : `export * from ${JSON.stringify(entryPath)};`;

  // workerd requires DO/Entrypoint classes as static named exports: re-export a
  // separate exports module wholesale, or stubs resolving the entry's classes.
  const workerExports =
    typeof opts?.exports === "string"
      ? `export * from ${JSON.stringify(opts.exports)};\nconst __checkExports = async () => undefined;\nconst __exportTypes = async () => undefined;`
      : generateExportStubs(opts?.exports || {}, opts?.configuredExports);

  const captureErrors = opts?.captureErrors ?? true;

  // Defined values only; none leaves the entry's `websocket` as is.
  const crosswsEntries = Object.entries(opts?.crossws || {}).filter(([, v]) => v !== undefined);
  const crossws = crosswsEntries.length > 0 ? Object.fromEntries(crosswsEntries) : null;

  const fetchBody = captureErrors
    ? /* js */ `try {
      return await __server.fetch(request, env, ctx);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      const body = JSON.stringify({
        error: error.message,
        stack: error.stack,
        name: error.constructor?.name || "Error",
      });
      return new Response(body, {
        status: 500,
        headers: { "Content-Type": "application/json", "X-Env-Runner-Error": "1" },
      });
    }`
    : `return __server.fetch(request, env, ctx);`;

  return /* js */ `${processShim}
import { waitUntil as __waitUntil } from "cloudflare:workers";
${staticReExport}
${workerExports}

const __IPC_PATH = "${IPC_PATH}";
const __IPC_BINDING = "${IPC_BINDING}";
const __UNSAFE_EVAL_BINDING = "${UNSAFE_EVAL_BINDING}";
const __IPC_TOKEN_BINDING = "${IPC_TOKEN_BINDING}";
const __IPC_TOKEN_HEADER = "${IPC_TOKEN_HEADER}";
const __entryPath = ${JSON.stringify(entryPath)};
const __crosswsServerPath = ${JSON.stringify(opts?.crosswsServer || "crossws/server")};
const __crosswsCloudflare = ${JSON.stringify(crossws)};
let __entryModule;
let __userEntry;
let __entryLoading;
let __server;
let __ipcInitialized = false;
let __serverWs;
// Raw env of the latest user request. Kept after the request ends: requests
// overlap and streamed bodies outlive fetch(), and unlike \`__serverWs\` the
// IPC binding works from any request context.
let __ipcEnv;
// \`crossws/server\`'s plugin, loaded with the first entry that has \`websocket\`.
let __crosswsPlugin;

const __userEnvs = new WeakMap();

// \`env\` without env-runner's internal bindings (cached per env object).
function __userEnv(env) {
  let userEnv = __userEnvs.get(env);
  if (!userEnv) {
    userEnv = { ...env };
    delete userEnv[__IPC_BINDING];
    delete userEnv[__UNSAFE_EVAL_BINDING];
    delete userEnv[__IPC_TOKEN_BINDING];
    __userEnvs.set(env, userEnv);
  }
  return userEnv;
}

// The entry's \`websocket\` with the runner's \`crossws\` option under its own
// \`options.cloudflare\` (its defined values win). Only \`options\` is shadowed,
// so hooks on a prototype (or getters) stay visible to crossws.
function __websocketOptions(websocket) {
  if (!__crosswsCloudflare) return websocket;
  const cloudflare = { ...__crosswsCloudflare };
  for (const [key, value] of Object.entries(websocket.options?.cloudflare || {})) {
    if (value !== undefined) cloudflare[key] = value;
  }
  return Object.create(websocket, {
    options: { value: { ...websocket.options, cloudflare }, enumerable: true },
  });
}

// Mirrors srvx's CloudflareServer (srvx/cloudflare): plugins, then the
// \`error\` handler as the outermost middleware, then the middleware chain.
function __createServer(entry) {
  const server = {
    runtime: "cloudflare",
    options: {
      ...entry,
      middleware: [...(entry.middleware || [])],
      fetch: entry.fetch
        ? (request) =>
            entry.fetch(request, request.runtime?.cloudflare?.env, request.runtime?.cloudflare?.context)
        : () => new Response("No fetch handler exported", { status: 500 }),
    },
    serve() {},
    ready: () => Promise.resolve(server),
    close: () => Promise.resolve(),
  };
  // \`websocket\` as in the other runners: crossws's plugin, with the entry's
  // \`websocket\` as its options (hooks, or \`resolve\`).
  const plugins = [
    ...(entry.plugins || []),
    ...(entry.websocket ? [__crosswsPlugin(__websocketOptions(entry.websocket))] : []),
  ];
  for (const plugin of plugins) {
    plugin(server);
  }
  const errorHandler = server.options.error;
  if (errorHandler) {
    server.options.middleware.unshift((_request, next) => {
      try {
        const res = next();
        return typeof res?.then === "function" ? res.then(undefined, (error) => errorHandler(error)) : res;
      } catch (error) {
        return errorHandler(error);
      }
    });
  }
  let handler = server.options.fetch;
  const middleware = server.options.middleware;
  for (let i = middleware.length - 1; i >= 0; i--) {
    const mw = middleware[i];
    const next = handler;
    handler = (request) => mw(request, () => next(request));
  }
  server.fetch = (request, env, context) => {
    const userEnv = __userEnv(env);
    Object.defineProperties(request, {
      waitUntil: { value: context.waitUntil.bind(context) },
      runtime: {
        enumerable: true,
        value: { name: "cloudflare", cloudflare: { env: userEnv, context } },
      },
      ip: {
        enumerable: true,
        configurable: true,
        get() {
          return request.headers.get("cf-connecting-ip");
        },
      },
    });
    return handler(request);
  };
  return server;
}

async function __loadEntry(env, path) {
  globalThis.__ENV_RUNNER_UNSAFE_EVAL__ = env.__ENV_RUNNER_UNSAFE_EVAL__;
  const importFn = env.__ENV_RUNNER_UNSAFE_EVAL__.newAsyncFunction(
    "return await import(path)",
    "loadEntry",
    "path"
  );
  const mod = await importFn(path);
  if ((mod.default || mod).websocket && !__crosswsPlugin) {
    const crossws = await importFn(__crosswsServerPath);
    __crosswsPlugin = crossws.plugin;
  }
  return mod;
}

function __setEntry(mod) {
  const entry = mod.default || mod;
  __server = __createServer(entry);
  __entryModule = mod;
  __userEntry = entry;
}

// Loads the entry once, for the IPC init request or an export stub used first.
async function __ensureEntry(env) {
  if (__userEntry) return;
  __entryLoading ||= __loadEntry(env, __entryPath)
    .then(__setEntry)
    .finally(() => {
      __entryLoading = undefined;
    });
  await __entryLoading;
}

// Where the Worker's classes come from: the entry's \`resolveExports()\` hook, or its namespace.
async function __entryExports() {
  return __userEntry?.resolveExports ? await __userEntry.resolveExports() : __entryModule;
}

// Where an entry load error was thrown (first stack frame), so one thrown by a
// virtual module names its key (\`#config:2:7\`). workerd's messages don't.
function __errorLocation(e) {
  const location = /\\n\\s+at (?:async )?(?:.* \\()?([^\\n()]+:\\d+:\\d+)\\)?/.exec(String(e?.stack))?.[1];
  return location ? " (at " + location + ")" : "";
}

// Whether an IPC request comes from the runner: its token, compared in
// constant time (no Node.js built-ins, which need \`nodejs_compat\`).
function __isRunner(request, env) {
  const expected = env[__IPC_TOKEN_BINDING];
  const actual = request.headers.get(__IPC_TOKEN_HEADER);
  if (typeof expected !== "string" || !expected || typeof actual !== "string" || actual.length !== expected.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

function __sendMessage(message) {
  const payload = JSON.stringify(message);
  const env = __ipcEnv;
  if (env && env[__IPC_BINDING]) {
    const sent = env[__IPC_BINDING].fetch("http://localhost/__ipc", {
      method: "POST",
      body: payload,
    }).catch(() => {});
    // Keep the send alive past the current request: workerd cancels pending
    // subrequests once a response is returned.
    try {
      __waitUntil(sent);
    } catch {}
    return;
  }
  if (__serverWs) {
    __serverWs.send(payload);
  }
}

async function __handleWsMessage(env, data) {
  let msg;
  try { msg = JSON.parse(data); } catch { return; }

  if (msg.type === "message") {
    if (__userEntry?.ipc?.onMessage) {
      __userEntry.ipc.onMessage(msg.data);
    }
    return;
  }

  if (msg.type === "reload" && env.__ENV_RUNNER_UNSAFE_EVAL__) {
    const version = msg.version || 0;
    try {
      const newModule = await __loadEntry(env, __entryPath + "?__envRunnerReload=" + version);
      const newEntry = newModule.default || newModule;
      const newServer = __createServer(newEntry);
      if (__userEntry?.ipc?.onClose) {
        await __userEntry.ipc.onClose();
      }
      __entryModule = newModule;
      __userEntry = newEntry;
      __server = newServer;
      __ipcInitialized = false;
      if (__userEntry.ipc?.onOpen) {
        __ipcInitialized = true;
        await __userEntry.ipc.onOpen({ sendMessage: __sendMessage });
      }
      // The host restarts with new stubs when these changed, else asks for the check.
      const exportTypes = await __exportTypes().catch(() => undefined);
      __sendMessage({ event: "module-reloaded", exportTypes });
    } catch (e) {
      __sendMessage({ event: "module-reloaded", error: String(e) });
    }
    return;
  }

  if (msg.type === "check-exports") {
    __runExportsCheck();
    return;
  }

  if (msg.type === "shutdown") {
    if (__userEntry?.ipc?.onClose) {
      await __userEntry.ipc.onClose();
    }
    return;
  }
}

// The host warns (deduped across restarts). \`withTypes\`: also report the
// entry's classes, which the host restarts for when they change the stubs.
function __runExportsCheck(withTypes) {
  Promise.all([__checkExports(), withTypes ? __exportTypes() : undefined]).then(
    ([warnings, exportTypes]) =>
      (warnings || exportTypes) && __sendMessage({ event: "worker-exports", warnings, exportTypes }),
    () => {},
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // IPC: a plain request loads the entry (its export types, or a 500 with the
    // error), then the WebSocket upgrade opens the channel.
    if (url.pathname === __IPC_PATH) {
      // workerd's sockets answer any local process: only the runner may
      // load the entry or open (and take over) the IPC channel.
      if (!__isRunner(request, env)) {
        return new Response("Forbidden", { status: 403 });
      }
      try {
        await __ensureEntry(env);
      } catch (e) {
        const message = "Failed to load entry: " + String(e) + __errorLocation(e);
        return new Response(message, { status: 500 });
      }
      // A \`resolveExports()\` hook may need the IPC channel (host data sent once
      // ready), so its classes are reported after the channel opens.
      if (request.headers.get("upgrade") !== "websocket") {
        const exportTypes = __userEntry.resolveExports
          ? undefined
          : await __exportTypes().catch(() => undefined);
        return Response.json({ exportTypes });
      }

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];
      server.accept();
      __serverWs = server;

      server.addEventListener("message", (event) => {
        __handleWsMessage(env, event.data);
      });

      // Initialize IPC hooks
      if (!__ipcInitialized && __userEntry.ipc) {
        __ipcInitialized = true;
        if (__userEntry.ipc.onOpen) {
          await __userEntry.ipc.onOpen({ sendMessage: __sendMessage });
        }
      }

      // In the socket's request context, which outlives the check.
      __runExportsCheck(Boolean(__userEntry.resolveExports));

      return new Response(null, { status: 101, webSocket: client });
    }

    if (!__userEntry) {
      return new Response("Worker not initialized", { status: 503 });
    }

    __ipcEnv = env;

    ${fetchBody}
  }
};
`;
}
