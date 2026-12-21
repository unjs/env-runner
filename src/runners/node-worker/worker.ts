import { parentPort, workerData } from "node:worker_threads";
import { serve, type Server } from "srvx";
// Runtime-selected adapter, matching srvx's native server when the host is Bun/Deno.
import { plugin as wsPlugin } from "crossws/server";
import {
  resolveEntry,
  reloadEntryModule,
  parseServerAddress,
  isVirtualEntry,
  toServerOptions,
  formatInitError,
  registerWorkerHooks,
  shutdownWorker,
  LISTEN_DATA_KEY,
  CLIENT_IP_DATA_KEY,
  PREWARM_DATA_KEY,
  type AppEntry,
} from "../../common/worker-utils.ts";
import { handleUpdateVirtualModules } from "../../common/virtual-modules.ts";
import { runnerSecretPlugin, SECRET_DATA_KEY } from "../../common/runner-secret.ts";

// A pre-started worker has its dependencies loaded (static imports above) and
// waits here for the runner that takes it over.
const data = workerData?.[PREWARM_DATA_KEY] ? await receiveInitData() : workerData || {};
const sendMessage = (message: unknown) => parentPort?.postMessage(message);

let unregisterHooks: () => void;
let entry: AppEntry;
let server: Server;
try {
  unregisterHooks = await registerWorkerHooks(data);
  // After registering: entry detection follows the live registrations.
  entry = await resolveEntry(data.entry, isVirtualEntry(data.entry));
  // The entry's own srvx options are forwarded, so `serve()` can throw on a
  // bad option — keep it inside the init-error path for an actionable message.
  server = serve({
    ...toServerOptions(entry, data[LISTEN_DATA_KEY], data[CLIENT_IP_DATA_KEY]),
    fetch: (request) => entry.fetch(request),
    plugins: [
      ...(entry.plugins || []),
      ...(entry.websocket ? [wsPlugin(entry.websocket)] : []),
      // Last, so it refuses requests without the runner's token before the others run.
      ...(data[SECRET_DATA_KEY] ? [runnerSecretPlugin(data[SECRET_DATA_KEY])] : []),
    ],
  });
  await server.ready();
} catch (error: any) {
  // Report a structured error before exiting so the runner closes with a
  // meaningful cause instead of an uncaught rejection + bare exit code.
  const message = formatInitError(error);
  sendMessage({ event: "init-error", error: message });
  console.error(`[env-runner] worker init failed: ${message}`);
  process.exit(1);
}

if (entry.upgrade) {
  server.node?.server?.on("upgrade", (req, socket, head) => {
    entry.upgrade!({ node: { req, socket, head } });
  });
}

if (entry.ipc) {
  await entry.ipc.onOpen?.({ sendMessage });
}

parentPort?.postMessage({
  address: parseServerAddress(server),
});

parentPort?.on("message", async (message) => {
  if (message?.event === "shutdown") {
    shutdownWorker(server, entry, message.timeout).then(() => {
      unregisterHooks();
      parentPort?.postMessage({ event: "exit" });
    });
    return;
  }

  if (message?.event === "reload-module") {
    try {
      entry = await reloadEntryModule(data.entry, entry, sendMessage, isVirtualEntry(data.entry));
      parentPort?.postMessage({ event: "module-reloaded" });
    } catch (error: any) {
      parentPort?.postMessage({ event: "module-reloaded", error: error?.message || String(error) });
    }
    return;
  }

  if (message?.event === "update-virtual-modules") {
    handleUpdateVirtualModules(message, sendMessage);
    return;
  }

  if (message?.type === "ping") {
    parentPort?.postMessage({ type: "pong", data: message.data });
    return;
  }

  entry.ipc?.onMessage?.(message);
});

function receiveInitData(): Promise<Record<string, any>> {
  return new Promise((resolve) => {
    parentPort!.once("message", (message) => {
      // The env when the runner took the worker over, not when it started.
      const env = message.env || {};
      for (const key of Object.keys(process.env)) {
        if (!(key in env)) {
          delete process.env[key];
        }
      }
      Object.assign(process.env, env);
      resolve(message.data || {});
    });
  });
}
