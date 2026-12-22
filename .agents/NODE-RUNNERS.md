# Node / Bun / Deno Runners (+ Self)

Built-in srvx-worker runners (node-worker, node-process, bun-process, deno-process) and the in-process `self` runner. Shared lifecycle: [`ARCHITECTURE.md`](ARCHITECTURE.md). Virtual modules: [`VIRTUAL-MODULES.md`](VIRTUAL-MODULES.md).

## node-worker

- `worker_threads.Worker`; data via `workerData`, IPC via `parentPort`. No `execArgv` option
- `env: hostEnv()` gives the thread its own `process.env` copy, so worker-side env writes (e.g. vercel's defaults) don't leak to the host
- When the host has `--input-type` (e.g. `node --input-type=module -e ...`), the worker is an `eval` worker running `import(<entry URL>)`: threads inherit the host's exec arguments, and Node rejects `--input-type` for a file entry point (`ERR_INPUT_TYPE_NOT_ALLOWED`) but not for a dynamic import. Other inherited flags, including V8 flags such as `--max-old-space-size`, keep applying
- **`prewarm`** — one module-level spare (`_spare`), spawned with `workerData: { [PREWARM_DATA_KEY]: true }` in a `setImmediate()` after a runner that should prewarm handled its `address` (`#shouldPrewarm()`: `prewarm`, else by default once `_started` — built-in-entry runners spawned in the process — is above 1 and without `listen`) (not at spawn: it would compete with that runner's startup), `unref()`'d while idle. The worker's static imports (srvx, crossws, env-runner) run, then top-level `await` waits for `{ event: "init-data", data, env }` (`parentPort.once`, so it never reaches `ipc.onMessage`). Any built-in-entry runner takes it (`takeSpare()`: skips one with `threadId === -1`, removes the spare's listeners, `ref()`), posting the `workerData` it would have spawned with (plugin `MessagePort` in the transfer list) plus `hostEnv()`, which replaces the thread's `process.env` (keys deleted on the host are removed). Messages posted before the worker listens are queued, so a spare still loading is fine. A spare that errors or exits is dropped. Custom `workerEntry` (vercel/netlify too) never takes or makes one: their workers read `workerData` at the top. Tests (`test/prewarm.test.ts`; the default-behavior test must stay first, since `_started` is per process) tell a taken spare by `performance.nodeTiming.bootstrapComplete` (per thread, on the host's time origin) being before the runner was created, after giving the spare 500 ms to load

## Runner data (node-process, bun-process, deno-process)

- Delivered over **IPC, not the env**: Linux caps one env string at 128 KiB (`spawn E2BIG`), Windows the whole env block at ~32K chars, and `data.virtual` sources easily exceed both. Protocol in `src/common/process-data.ts`:
  1. worker attaches its `message` listener, **then** sends `{ event: "request-init-data" }` (so the reply can't arrive unobserved)
  2. host (`_handleProcessMessage()`) replies `{ event: "init-data", data: "<JSON>" }`; the request is internal, never forwarded to `onMessage` listeners
  3. worker removes its listener before importing the entry, so `init-data` never reaches `ipc.onMessage`. Readiness is still only the `{ address }` message
- `data` travels as a **JSON string** so every channel (Node/Deno `json`, Bun `advanced`) keeps the old `JSON.stringify()` semantics (functions dropped, `Date` → string). Raw IPC verified with 16–64 MiB messages to Node/Bun/Deno children from Node and Bun hosts
- `_processEnv()` snapshots `data` as JSON at spawn, with `data.virtual` bytes base64-encoded (`encodeVirtualModules()`, decoded by the worker's `registerVirtualModules()`; see [`VIRTUAL-MODULES.md`](VIRTUAL-MODULES.md#transport-bytes)); the reply sends that snapshot. There is no `ENV_RUNNER_DATA` env var, so custom `workerEntry` process workers must do the handshake too
- **Failures**: non-JSON-serializable data throws `Runner data must be JSON-serializable: ...` at spawn (constructor, or `close(cause)` after async virtual factories — `_initWithVirtualData()` routes deferred spawn errors to `close()`). A failing IPC reply logs `[env-runner] Failed to send runner data ...` and closes the runner with it as cause

## node-process

- `fork()` with `execArgv` (e.g. `--inspect`); runner data over IPC (above); child stdout/stderr piped to the host
- **Orphan protection** — the worker registers `process.on("disconnect", () => process.exit(0))` **before** the data handshake and entry import, so a supervisor SIGKILL/crash during a slow entry import (e.g. opening DB pools) still can't leave an orphan serving HTTP

## bun-process

- Always spawns the **Bun binary** (`~/.bun/bin/bun`, then `which bun`, then bare `bun`); only the spawn API depends on the host: `Bun.spawn({ ipc })` under Bun, Node `spawn()` with an `"ipc"` stdio slot under Node (not `fork()`, which would run Node)
- Same worker shape and orphan protection as node-process; `disconnect` relies on Bun's Node-compat layer (verified empirically on both hosts)

## deno-process

- `deno run -A --node-modules-dir=auto --no-lock <execArgv> <worker>` via Node `spawn()` with an `"ipc"` stdio slot and `serialization: "json"` — Deno implements Node's IPC channel (`NODE_CHANNEL_FD`, JSON only; verified on Deno 2.9), so messages must be JSON-serializable
- Same worker shape and orphan protection (`disconnect`) as node-process/bun-process; stdout/stderr are plain logs piped to the host

## Public listener (`listen`)

Runner option of node-worker, node-process, bun-process and deno-process (vercel/netlify inherit it untyped through node-worker's worker), and of self (below). User docs: README "Public listener (`listen`)".

- Sent as `data[LISTEN_DATA_KEY]` (`__envRunnerListen`); the worker passes it to `toServerOptions(entry, listen)`, which then uses its `port`/`hostname`/`protocol`/`tls`/`reusePort` (default: the entry's)/`silent` (default `true`) instead of `127.0.0.1:0`. Entry listener options stay ignored unless `listen.entryOptions` (below), `gracefulShutdown` stays `false` (the host owns signals: `shutdown()`). Omitted `port`/`hostname` fall back to the worker's env (`PORT` → 3000, `HOST` → all interfaces); empty env vars count as unset (srvx throws for `PORT=`, Deno for `HOST=`: handled as `hostname: true`). `hostname: true` is all interfaces ignoring `HOST`: `hostname` unset plus `node.host`/`bun.hostname`/`deno.hostname` set to `undefined` (srvx spreads the runtime options over its `HOST` fallback, so the runtime default applies; `::` fails without IPv6, `""` on Deno)
- `parseServerAddress()` reports where the host reaches it: brackets stripped (`::1`), wildcards as loopback (`0.0.0.0` → `127.0.0.1`, `::` → `::1`; Node binds `::` dual-stack only when IPv6 exists), the default port when the URL has none, `protocol: "https"` for TLS. The Bun/Deno WS bridge re-brackets IPv6 hosts
- Host `fetch()`/`upgrade()` still proxy to that address (HTTPS without certificate verification)
- `entryOptions: true`: `toServerOptions()` first fills `listen` from the entry (`withEntryListenOptions()`): `listen` > entry > `PORT`/`HOST` (less explicit) > default. Empty strings count as unset at each level, and so does a `listen.tls` without `cert`/`key`. The entry's `protocol` is dropped with `listen.tls` (`http` would disable it); `node.http2` only passes as `false` (`true` is the TLS default, and throws without TLS). Unix sockets stay ignored: srvx resolves host/port separately, so an entry path would beat a CLI/env port. Not reported to the host without `listen`: an entry can send its options from `ipc.onOpen` (runs before ready and again on each reload)
- A listen failure (`EADDRINUSE`; Bun: `Is port ... in use?`, Deno: `Address already in use`) is a `serve()`/`ready()` error, so it goes through `init-error` and closes the runner with it as cause
- Restart on crash is up to the caller (`RunnerManager.onClose()` + `reload()`, README example)

## self

- Imports the entry into the host process and calls `entry.fetch()` directly: no worker, no proxy, no server; readiness is a dummy `127.0.0.1:0` address
- `listen`: `#serve()` starts srvx `serve(toServerOptions(entry, listen))` in the host process (lazy `srvx`/`crossws/server` imports) after the entry import, before `ipc.onOpen`, as the workers do, and reports `parseServerAddress()`. Its `fetch` (and a wired `entry.upgrade`) reads `this.#entry`, so reloads follow; other options and `websocket` are fixed at start. `runner.fetch()` goes through `server.fetch` (middleware, plugins, `error`); `runner.upgrade()` keeps its own crossws adapter. `shutdown(timeout)`: `closeServerGracefully()` for `timeout / 2`, then `close()` (`ipc.onClose`). `_closeRuntime()`: `server.close(true)` and destroys the tracked `connection` sockets (Node.js `closeAllConnections()` skips upgraded ones, and `server.close()` waits for them). A listen error closes the runner with it as cause
- Entry → host messages go through `queueMicrotask()` to avoid synchronous re-entrancy; `ping` is answered internally
- WebSockets: `entry.websocket` via a lazily created crossws Node adapter (closed with 1001 on reload/close), else `entry.upgrade`. A throwing upgrade destroys the socket itself (no upstream to settle it)
- `data.virtual`: registered in the host process before the entry import (`registerOwnedVirtualModules()`, after factories resolve); updates apply in-process via `_applyVirtualUpdates()` (no IPC), to that runner's registration only; `close()` unregisters. Hooks are process-global, Bun's plugin stays installed, and the module cache only grows. See [`VIRTUAL-MODULES.md`](VIRTUAL-MODULES.md#self-runner-host-process)
- `plugins`: synchronous handlers only. The host registers the plugin loader hooks (`registerPluginHooks()` with `createDirectTransformClient()` → `pipeline.sync`) before its virtual modules (Bun: after), unregistered on `close()`; an async handler on an import or disk module fails it (`returned a Promise from ...`), virtual module transforms stay async. Hooks see every import in the process, and already loaded modules stay cached untransformed. See [`PLUGINS.md`](PLUGINS.md#per-runtime)
- An entry an earlier self runner in the process imported is imported fresh (`importFreshEntry()`), so it gets its own instance
- A close while the entry is still importing skips `ipc.onOpen` (the runtime is already torn down, so `onClose` would never run)
- `reloadModule()` uses the shared `reloadEntryModule()` in the host process (after pending virtual updates). So a reload imports through the host's loader (vitest's module runner under test, unless imported from `dist`), with the same cache-busting query as the workers

## Testing

- `test/runners.test.ts` covers all of these (see `AGENTS.md` Testing)
- `test/runners.test.ts` "reloadModule" (node-worker, node-process, bun-process, deno-process, self): fresh entry content, IPC re-init, and an entry with a relative import whose dependency stays cached
- `test/runners.test.ts` "runner data" (process runners) — handshake kept out of `ipc.onMessage`/host listeners, data > 128 KiB, serialization errors. `test/virtual.test.ts` serves a 1 MiB virtual module on every runner
- `test/listen.test.ts` — `listen` on node-worker, node-process, bun-process, deno-process, self: direct and proxied fetch, wildcard → loopback, `PORT` default, WebSocket on the public address, TLS (a self-signed cert from `openssl`, skipped without it), port in use, `shutdown()` order (in-flight `/slow` responds before `ipc.onClose`), `ipc.onClose` with a WebSocket still open, `RunnerManager.shutdown()` (messages reach manager listeners, a `close()` meanwhile), `hostname: true` with an unbindable `HOST`, `toServerOptions()` with `listen`, `entryOptions` precedence, `EnvServer.shutdown()` while starting ; "SelfEnvRunner listen": entry srvx options on the public address and `runner.fetch()`, reload on the public address, `close()` with an open WebSocket; miniflare rejects `listen`
- `test/input-type.test.ts`: node-worker from a `node --input-type=... -e` parent with module and CommonJS entries, a CommonJS parent, and `--max-old-space-size` still applying in the worker
- `test/host-env.test.ts` — `hostEnv()` precedence plus `FORCE_COLOR`/`COLUMNS` reaching node-worker/node-process workers
- `test/orphan.test.ts` — SIGKILLs a supervisor subprocess (node-process, bun-process on Node and Bun hosts, deno-process on a Node host), including mid-import via a slow-import entry with marker files. Probes the worker's **port**, not its pid: a killed-but-unreaped zombie still passes `kill(pid, 0)`
