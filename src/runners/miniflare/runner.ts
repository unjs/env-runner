import type { WorkerHooks } from "../../types.ts";

import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveModulePath } from "exsolve";
import { init as initCjsLexer, parse as parseCjs } from "cjs-module-lexer";
import { init as initEsmLexer, parse as parseEsm } from "es-module-lexer";
import { proxyUpgrade } from "httpxy";
import { BaseEnvRunner } from "../../common/base-runner.ts";
import type { EnvRunnerData, EnvRunnerPluginOption } from "../../common/base-runner.ts";
import { resolveRuntimeDep } from "../../common/runtime-deps.ts";
import { requestIP } from "../../common/client-ip.ts";
import {
  queryOf,
  restoreInternalQuery,
  stripInternalQuery,
  stripQuery,
} from "../../plugin/filter.ts";
import { jsonModuleCode, transformedFormat } from "../../plugin/hooks.ts";
import type { PluginTransformOutput } from "../../plugin/pipeline.ts";
import type { RuntimeDep } from "../../common/runtime-deps.ts";
import {
  encodeVirtualModules,
  expandVirtualInvalidation,
  stripVirtualTypeScript,
  unsupportedVirtualJSXError,
  virtualModuleCode,
  virtualModuleCodeSource,
  virtualModuleFormat,
} from "../../virtual-loader.ts";
import type { ResolvedVirtualModule, VirtualModule } from "../../virtual-loader.ts";
import {
  generateWrapper,
  IPC_BINDING,
  IPC_TOKEN_BINDING,
  IPC_TOKEN_HEADER,
  UNSAFE_EVAL_BINDING,
} from "./wrapper.ts";
import { isPlainObject, loadWranglerConfig } from "./wrangler.ts";
import { declaredWorkerExports, isWorkerExportType, localClassName } from "./exports.ts";
import type { WorkerExportType } from "./exports.ts";
import type { WranglerInlineConfig, WranglerModule } from "./wrangler.ts";

export type { WranglerInlineConfig, WranglerModule } from "./wrangler.ts";
import type { IncomingMessage } from "node:http";
import type { Socket } from "node:net";

export type { EnvRunnerData as MiniflareEnvRunnerData } from "../../common/base-runner.ts";

/** Result from a module transform (compatible with Vite's `TransformResult`). */
export interface TransformResult {
  code: string;
}

/** Declared export, a Durable Object unless typed otherwise. */
export interface MiniflareExportInfo {
  /** `"class"` is deprecated (same as no `type`). */
  type?: "DurableObject" | "WorkerEntrypoint" | "WorkflowEntrypoint" | "class";
}

/** The `miniflare` package namespace (v4 or v5), as imported by the app. */
export interface MiniflareModule {
  Miniflare: new (options: any) => any;
  /** Newest date the installed `workerd` supports, clamped to today (v4 only). */
  supportedCompatibilityDate?: string;
  /** Converts v4 options, which the runner builds, to the v5 format (v5 only). */
  convertV4MiniflareOptions?: (options: any) => any;
  [key: string]: unknown;
}

/** crossws Cloudflare adapter options (`websocket.options.cloudflare`) the runner sets. */
export interface MiniflareCrosswsOptions {
  /** Durable Object binding handling WebSocket upgrades. crossws default: `"$DurableObject"`. */
  bindingName?: string;
  /** Durable Object instance name. crossws default: `"crossws"`. */
  instanceName?: string;
}

export interface MiniflareEnvRunnerOptions {
  name: string;
  hooks?: WorkerHooks;
  data?: EnvRunnerData;
  /** Host-side transform plugins (see `EnvRunnerPluginOption`). */
  plugins?: EnvRunnerPluginOption[];
  /**
   * The `miniflare` package (`import * as miniflare from "miniflare"`) or a
   * specifier resolved from cwd. Omitted: imported optionally.
   */
  miniflare?: RuntimeDep<MiniflareModule>;
  /** Options passed directly to the Miniflare constructor. */
  miniflareOptions?: Record<string, unknown>;
  /**
   * `"latest"` uses the installed workerd's newest date. Precedence:
   * `miniflareOptions` > this > wrangler config > newest supported. Dates newer
   * than workerd supports fall back with a warning (workerd refuses them).
   */
  compatibilityDate?: "latest" | (string & {});
  /**
   * Transform modules served by the fallback service (e.g. Vite's
   * `environment.transformRequest`). `id` is an absolute path; return nullish to
   * read from disk.
   */
  transformRequest?: (id: string) => Promise<TransformResult | null | undefined>;
  /**
   * Named exports (Durable Objects, WorkerEntrypoints, Workflows) of the Worker.
   *
   * - Classes the config declares (local Durable Object and Workflow bindings,
   *   the wrangler config's `exports`, entries of this record) are exported as
   *   stubs resolving the class from the entry (or its `resolveExports()` hook)
   *   on use, so they follow `reloadModule()`.
   * - The entry's own classes are added: detected in its source at startup
   *   (default, or `true`), and read from the loaded module after its first
   *   load and each reload, restarting Miniflare when they change the
   *   exports; `false` disables both.
   * - Untyped entries of this record and the entry's classes not extending
   *   `WorkerEntrypoint`/`WorkflowEntrypoint` (or a built-in like `Error`) are
   *   Durable Objects, bound as `SCREAMING_SNAKE_CASE` when they have no
   *   binding. The entry's are only bound when the config declares no
   *   classes; otherwise they get a namespace without a binding (`ctx.exports`).
   * - A module specifier (absolute path or `data.virtual` key; relative paths
   *   resolve from the entry's directory) is re-exported with `export *`
   *   instead: nothing is stubbed, detected or bound, and it loads at startup,
   *   so changes need a new runner.
   *
   * A warning lists declared classes the entry lacks and exported ones the config doesn't declare.
   */
  exports?: Record<string, MiniflareExportInfo> | boolean | string;
  /** Reuse the Miniflare instance across runner swaps; only `dispose()` destroys it. */
  persistent?: boolean;
  /** Wrap the user's `fetch` in a try/catch that returns structured JSON error responses. Default: `true`. */
  captureErrors?: boolean;
  /**
   * crossws Cloudflare adapter options for the entry's `websocket` (e.g. the
   * Durable Object instance upgrades go to). The entry's own
   * `websocket.options.cloudflare` values take precedence.
   */
  crossws?: MiniflareCrosswsOptions;
  /**
   * Export conditions for the fallback service (default `["workerd", "worker"]`),
   * plus `import` or `require` matching how the module is loaded.
   */
  exportConditions?: string[];
  /**
   * Load a wrangler config into Miniflare options (compat date/flags, bindings).
   *
   * - `true` — auto-discover `wrangler.{json,jsonc,toml}` near the entry or cwd
   * - `string` — config file path
   * - `object` — inline raw config merged over the file config (inline wins per
   *   key, binding records merge, flags union); its top level is used when it
   *   lacks the selected env
   *
   * Options a single dev worker can't run (`assets`, services, queue consumers,
   * tails, other-script Durable Objects and Workflows) are dropped with a warning.
   * `defaultPersistRoot` (v5: `resourcePersistencePath`) defaults to
   * `.wrangler/state/v3` next to the config (else cwd), shared with
   * `wrangler dev`. The `wrangler` package gives full fidelity (and may run its
   * npm update check); without it only plain JSON is read. `miniflareOptions`
   * always win.
   */
  wrangler?: boolean | string | WranglerInlineConfig;
  /**
   * Config file instead of auto-discovery when `wrangler` is `true` or inline
   * (resolved from cwd). Ignored when `wrangler` is a path.
   */
  wranglerConfigPath?: string;
  /** Wrangler `--env` to select (default: `CLOUDFLARE_ENV`). */
  wranglerEnv?: string;
  /**
   * `.env` files for dev vars (like `getPlatformProxy({ envFiles })`), resolved
   * from the config dir; later files win. Non-empty skips `.dev.vars`; `[]`
   * reads only `.dev.vars`. Requires the `wrangler` package.
   */
  wranglerEnvFiles?: string[];
  /**
   * The `wrangler` package for full-fidelity config parsing. Omitted: imported
   * optionally. `false`: always use the minimal JSON reader.
   */
  wranglerModule?: RuntimeDep<WranglerModule>;
}

const IPC_PATH = "/__env_runner_ipc";

/**
 * Virtual modules an instance's fallback service serves, read live (so
 * updates need no restart) and adopted by the runners attaching to it.
 */
interface MiniflareVirtualModules {
  /** Served modules (see {@link ServedVirtualModule}). */
  sources: Record<string, ServedVirtualModule>;
  /**
   * Removed keys: their importers keep versioning the import, so a re-served
   * importer misses workerd's cache and the fallback serves the real module.
   */
  removed: Set<string>;
  versions: Map<string, number>;
  /** Last version handed out (unique, so no two instances share a name). */
  version: number;
  /** Import specifier → served key. */
  keyOf: VirtualKeyResolver;
  /** Import specifier → served or removed key, for versioning imports. */
  versionedKeyOf: VirtualKeyResolver;
}

/** A module as the fallback serves it: TypeScript stripped, format explicit. */
type ServedVirtualModule = Required<VirtualModule> & {
  format: "module" | "commonjs" | "json" | "text" | "bytes" | "wasm";
};

/**
 * The Worker's export stubs: the config's classes plus the entry's (detected
 * in its source at startup, then read from the loaded module after each load).
 */
interface MiniflareWorkerExports {
  stubs: Record<string, WorkerExportType>;
  /** Miniflare options for the module's classes, if they change the stubs (then applied). */
  update(moduleTypes: Record<string, WorkerExportType>): Record<string, unknown> | undefined;
  /** Last warnings of the entry's export check (warned on change). */
  warnings: string;
}

interface MiniflareCacheEntry {
  mf: InstanceType<any>;
  refCount: number;
  virtual: MiniflareVirtualModules;
  // Receiver of the instance's `__ENV_RUNNER_IPC` binding; retargeted to the
  // runner that attaches last (like the IPC WebSocket).
  ipc: { runner: MiniflareEnvRunner };
  // The wrapper's IPC token (`__ENV_RUNNER_IPC_TOKEN`), adopted with the instance.
  ipcToken: string;
  workerExports?: MiniflareWorkerExports;
}

// Module-level cache for persistent Miniflare instances
const _miniflareCache = new Map<string, MiniflareCacheEntry>();

export class MiniflareEnvRunner extends BaseEnvRunner {
  #miniflare?: InstanceType<any>;
  #miniflareOptions: Record<string, unknown>;
  #transformRequest?: (id: string) => Promise<TransformResult | null | undefined>;
  #reloadCounter = 0;
  #virtual?: MiniflareVirtualModules;
  #workerExports?: MiniflareWorkerExports;
  // Options of a restart for changed exports that failed (retried by `reloadModule()`).
  #pendingRestart?: Record<string, unknown>;
  // Restart for the classes a `resolveExports()` hook reports once IPC is open.
  #restarting?: Promise<void>;
  #cacheEntry?: MiniflareCacheEntry;
  #ws?: { send(data: string): void; close(): void };
  #persistent: boolean;
  #cacheKey?: string;
  #exports: Record<string, MiniflareExportInfo> | boolean | string;
  #captureErrors: boolean;
  #crossws?: MiniflareCrosswsOptions;
  #exportConditions: string[];
  #wrangler: boolean | string | WranglerInlineConfig;
  #wranglerEnv?: string;
  #wranglerConfigPath?: string;
  #wranglerEnvFiles?: string[];
  #compatibilityDate?: string;
  #wranglerModule?: RuntimeDep<WranglerModule>;
  #miniflareModule?: RuntimeDep<MiniflareModule>;
  // Sent on the wrapper's IPC requests (the instance's, when adopted from the cache).
  #ipcToken: string = this._clientIPToken;

  constructor(opts: MiniflareEnvRunnerOptions) {
    super({ ...opts, workerEntry: "" });
    // The wrapper only checks the token on its IPC path: workerd's own calls
    // to the Worker (service bindings, `ctx.exports`) carry none.
    this._requireToken = false;
    this.#miniflareModule = opts.miniflare;
    this.#miniflareOptions = opts.miniflareOptions || {};
    this.#transformRequest = opts.transformRequest;
    this.#persistent = opts.persistent ?? false;
    this.#exports = opts.exports ?? {};
    this.#captureErrors = opts.captureErrors ?? true;
    this.#crossws = opts.crossws;
    this.#exportConditions = opts.exportConditions ?? ["workerd", "worker"];
    this.#wrangler = opts.wrangler ?? false;
    // Default the wrangler `--env` to the `CLOUDFLARE_ENV` variable.
    this.#wranglerEnv = opts.wranglerEnv ?? process.env.CLOUDFLARE_ENV;
    this.#wranglerModule = opts.wranglerModule;
    this.#wranglerConfigPath = opts.wranglerConfigPath;
    this.#wranglerEnvFiles = opts.wranglerEnvFiles;
    this.#compatibilityDate = opts.compatibilityDate;
    // Requests go through Miniflare's own server.
    if (this._rejectListen()) {
      return;
    }
    this._initWithVirtualData(() => this.#init());
  }

  /** Same as `close()`, which asks the wrapper to run `ipc.onClose`. */
  override async shutdown(): Promise<void> {
    await this.close();
  }

  /** Dispose all persistent Miniflare instances from the cache. */
  static async disposeAll() {
    const entries = [..._miniflareCache.values()];
    _miniflareCache.clear();
    for (const entry of entries) {
      await entry.mf.dispose().catch(() => {});
    }
  }

  /** Fully dispose the Miniflare instance (even if persistent). */
  async dispose() {
    if (this.#miniflare) {
      if (this.#ws) {
        this.#ws.send(JSON.stringify({ type: "shutdown" }));
        this.#ws.close();
        this.#ws = undefined;
      }
      if (this.#cacheKey && _miniflareCache.get(this.#cacheKey)?.mf === this.#miniflare) {
        _miniflareCache.delete(this.#cacheKey);
      }
      await this.#miniflare.dispose();
      this.#miniflare = undefined;
    }
    if (!this.closed) {
      await this.close();
    }
  }

  override async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    // Match BaseEnvRunner.fetch: wait while init is still in flight (the
    // address is set at the end of #initAsync).
    await this._waitForAddress();
    if (!this.#miniflare || this.closed) {
      return new Response("miniflare env runner is unavailable", { status: 503 });
    }
    const resolved = this._resolveFetchInput(input);
    // Treat request adapters as RequestInit dictionaries so all public request
    // properties survive without requiring native Request's private state.
    // `redirect: "manual"` returns worker 3xx responses as-is (like proxyFetch)
    // instead of letting dispatchFetch's undici fetch follow them.
    const request =
      typeof resolved === "string" || resolved instanceof URL
        ? new Request(resolved, { ...init, redirect: "manual" })
        : new Request(new Request(resolved.url, resolved), {
            ...init,
            redirect: "manual",
            referrer: init?.referrer ?? resolved.referrer,
            referrerPolicy: init?.referrerPolicy ?? resolved.referrerPolicy,
          });
    // Like Cloudflare, set the client IP (`request.ip`) over a client-sent one;
    // Miniflare would set its own loopback client otherwise.
    const ip = requestIP(resolved);
    if (ip) {
      request.headers.set("cf-connecting-ip", ip);
    }
    const res = await this.#miniflare.dispatchFetch(request.url, request);
    // workerd returns a Response from a different realm — convert to a standard Response
    // so that `instanceof Response` checks work in the caller's context.
    if (res instanceof Response) {
      return res;
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    });
  }

  sendMessage(message: unknown) {
    if (!this.#ws && this.#pendingRestart) {
      throw new Error(
        "Miniflare env runner is disconnected after a failed restart; call reloadModule() to retry.",
      );
    }
    if (!this.#ws) {
      throw new Error("Miniflare env runner should be initialized before sending messages.");
    }
    // Handle ping/pong internally
    if ((message as any)?.type === "ping") {
      queueMicrotask(() => this._handleMessage({ type: "pong", data: (message as any).data }));
      return;
    }
    this.#ws.send(JSON.stringify({ type: "message", data: message }));
  }

  /** Hot-reload the entry without recreating the Miniflare instance. */
  override async reloadModule(timeout = 5000): Promise<void> {
    await this._virtualUpdates;
    await this.#restarting;
    // A restart for changed exports failed: retry it, which loads the current entry.
    if (this.#pendingRestart) {
      await this.#restart(this.#pendingRestart);
      return;
    }
    if (!this.#ws) {
      throw new Error("Miniflare env runner should be initialized before reloading.");
    }
    const entryPath = this._data?.entry as string | undefined;
    if (!entryPath) {
      return;
    }
    this.#reloadCounter++;
    const { exportTypes } = await this._request<{ exportTypes?: Record<string, unknown> }>(
      { type: "reload", version: this.#reloadCounter },
      {
        match: (msg) => msg?.event === "module-reloaded",
        timeout,
        timeoutError: "Module reload timed out",
        send: (message) => this.#ws!.send(JSON.stringify(message)),
      },
    );
    // workerd needs the Worker's exports at startup: restart when the
    // reloaded entry's classes change them.
    const options = this.#updateExports(exportTypes);
    if (options) {
      await this.#restart(options);
    } else {
      this.#ws?.send(JSON.stringify({ type: "check-exports" }));
    }
  }

  /**
   * Host-side only: the fallback service serves a live map, so changing it and
   * bumping versions (see {@link applyVirtualVersions}) is enough.
   */
  protected override async _applyVirtualUpdates(
    changes: Record<string, ResolvedVirtualModule | null>,
  ): Promise<void> {
    const virtual = this.#virtual;
    if (!virtual) {
      throw new Error("Miniflare env runner should be initialized before updating modules.");
    }
    // Prepared first: a source that fails to strip (or is JSX) changes nothing.
    const prepared: Record<string, ServedVirtualModule> = {};
    for (const [key, module] of Object.entries(changes)) {
      if (module !== null) {
        prepared[key] = await this.#prepareVirtualModule(key, module);
      }
    }
    // Importers over the sources before and after the change: a removed key
    // keeps its importers, and an added one finds those that already import it.
    // Import edges catch importers the quoted key scan misses (`./dep.mjs`).
    await initEsmLexer;
    const merged = { ...virtual.sources, ...prepared };
    const importers = virtualImporters(merged, createVirtualKeyResolver(Object.keys(merged)));
    const invalidated = expandVirtualInvalidation(merged, Object.keys(changes), importers);
    for (const key of Object.keys(changes)) {
      if (Object.hasOwn(prepared, key)) {
        virtual.sources[key] = prepared[key]!;
        virtual.removed.delete(key);
      } else if (Object.hasOwn(virtual.sources, key)) {
        delete virtual.sources[key];
        virtual.removed.add(key);
      }
    }
    for (const key of invalidated) {
      virtual.versions.set(key, ++virtual.version);
    }
    refreshVirtualKeyResolvers(virtual);
    // Sources no longer match the cache key; current handles stay ref-counted.
    if (this.#cacheKey && _miniflareCache.get(this.#cacheKey) === this.#cacheEntry) {
      _miniflareCache.delete(this.#cacheKey);
    }
  }

  // #region Protected methods

  protected override _handleMessage(message: any) {
    if (message?.event === "worker-exports") {
      this.#onWorkerExports(message);
      return;
    }
    super._handleMessage(message);
  }

  protected _hasRuntime() {
    return Boolean(this.#miniflare);
  }

  protected _runtimeType() {
    return "miniflare";
  }

  protected override _resolveConditions() {
    return this.#exportConditions;
  }

  protected async _closeRuntime() {
    if (!this.#miniflare) {
      return;
    }
    if (this.#ws) {
      this.#ws.send(JSON.stringify({ type: "shutdown" }));
      this.#ws.close();
      this.#ws = undefined;
    }
    // Ref-count through the entry object (not a cache lookup): invalidation
    // evicts the entry from the cache while handles still share the instance.
    const entry = this.#cacheEntry;
    if (entry) {
      entry.refCount--;
      if (entry.refCount <= 0) {
        if (this.#cacheKey && _miniflareCache.get(this.#cacheKey) === entry) {
          _miniflareCache.delete(this.#cacheKey);
        }
        await this.#miniflare.dispose();
      }
    } else {
      await this.#miniflare.dispose();
    }
    this.#miniflare = undefined;
  }

  // #endregion

  // #region Private methods

  /**
   * Load the entry with a plain request, so a load error arrives as a normal
   * response: miniflare leaves the socket of a failed WebSocket upgrade without
   * an error listener, and disposing workerd then resets it (an uncaught
   * ECONNRESET on Windows). Returns the export types the wrapper reports.
   */
  async #loadEntry(): Promise<unknown> {
    const loadRes = await this.#miniflare.dispatchFetch("http://localhost" + IPC_PATH, {
      headers: { [IPC_TOKEN_HEADER]: this.#ipcToken },
    });
    const loadBody = await loadRes.text().catch(() => "");
    if (!loadRes.ok) {
      throw new Error(`Failed to establish WebSocket IPC channel (${loadRes.status}: ${loadBody})`);
    }
    try {
      return JSON.parse(loadBody).exportTypes;
    } catch {
      return undefined;
    }
  }

  /** Miniflare options when the entry's reported classes change the export stubs. */
  #updateExports(exportTypes: unknown): Record<string, unknown> | undefined {
    if (!this.#workerExports || !isPlainObject(exportTypes)) {
      return undefined;
    }
    return this.#workerExports.update(workerExportTypes(exportTypes));
  }

  /**
   * The entry's export check, run once IPC is open (and after reloads). Classes
   * from a `resolveExports()` hook are only known then: restart in the
   * background when they change the stubs (the new instance checks again).
   */
  #onWorkerExports(message: { warnings?: unknown; exportTypes?: unknown }) {
    if (this.closed || this.#restarting || this.#pendingRestart) {
      return;
    }
    const options = this.#updateExports(message.exportTypes);
    if (!options) {
      this.#warnExports(message.warnings);
      return;
    }
    this.#restarting = this.#restart(options)
      .catch((error) => {
        if (!this.closed) {
          console.error("[env-runner]", error);
        }
      })
      .finally(() => {
        this.#restarting = undefined;
      });
  }

  /** Warn about the entry's exports when the warnings change (also across restarts). */
  #warnExports(warnings: unknown) {
    const state = this.#workerExports;
    if (!state || !Array.isArray(warnings)) {
      return;
    }
    const text = warnings.join("\n");
    if (text && text !== state.warnings) {
      console.warn("[env-runner] Worker exports:\n  - " + warnings.join("\n  - "));
    }
    state.warnings = text;
  }

  async #resolveMiniflare(): Promise<MiniflareModule> {
    this.#miniflareModule = (await resolveRuntimeDep<MiniflareModule>({
      name: "miniflare",
      option: "miniflare",
      value: this.#miniflareModule,
      expect: "Miniflare",
      required: true,
      hint: 'MiniflareEnvRunner cannot run without it (`import * as miniflare from "miniflare"`).',
    }))!;
    return this.#miniflareModule as MiniflareModule;
  }

  #init() {
    this.#initAsync().catch((error) => {
      console.error("Miniflare runner init error:", error);
      this.close(error);
    });
  }

  override async upgrade(context: {
    node: { req: IncomingMessage; socket: Socket; head: any };
  }): Promise<void> {
    if (!this.#miniflare || this.closed) {
      context.node.socket.destroy();
      return;
    }
    // Proxy the WebSocket upgrade to Miniflare's internal workerd HTTP server
    const mfUrl = await this.#miniflare.unsafeGetDirectURL();
    const address = new URL(mfUrl);
    try {
      await proxyUpgrade(
        { host: address.hostname, port: Number(address.port) },
        context.node.req,
        context.node.socket,
        context.node.head,
      );
    } catch {
      // The worker may reject the upgrade; `proxyUpgrade` already settled the
      // client socket, so swallow (callers are fire-and-forget).
    }
  }

  async #prepareVirtualModules(): Promise<Record<string, ServedVirtualModule>> {
    const virtual = (this._data?.virtual ?? {}) as Record<string, ResolvedVirtualModule>;
    const out: Record<string, ServedVirtualModule> = {};
    for (const [key, module] of Object.entries(virtual)) {
      out[key] = await this.#prepareVirtualModule(key, module);
    }
    return out;
  }

  /**
   * workerd parses `esModule`/`commonJsModule` sources as JS, so TypeScript is
   * stripped here, and it has no JSX. Other formats are served natively (or,
   * for `bytes`, as an ES module).
   */
  async #prepareVirtualModule(
    key: string,
    module: ResolvedVirtualModule,
  ): Promise<ServedVirtualModule> {
    const format = virtualModuleFormat(key, module);
    const source = typeof module === "string" ? module : module.source;
    switch (format) {
      case "module-typescript":
      case "commonjs-typescript": {
        const stripped = stripVirtualTypeScript(
          key,
          source as string,
          await _getStripTypeScriptTypes(),
          {
            requirement: "on the host (workerd does not parse TypeScript)",
            remedy: "upgrade Node.js",
          },
        );
        return { source: stripped, format: format === "module-typescript" ? "module" : "commonjs" };
      }
      case "jsx":
      case "tsx": {
        throw unsupportedVirtualJSXError(key, format, "workerd");
      }
    }
    return { source, format };
  }

  async #initAsync() {
    const miniflare = await this.#resolveMiniflare();
    const supportedCompatibilityDate = await resolveSupportedCompatibilityDate(miniflare);

    const entryPath = this._data?.entry as string | undefined;
    const initialVirtual = await this.#prepareVirtualModules();
    // Always created, even empty: updates may add keys later.
    const virtual = createMiniflareVirtualModules({ ...initialVirtual });
    this.#virtual = virtual;

    // Optional wrangler config → Miniflare options (compat date/flags +
    // bindings). User-provided `miniflareOptions` win; flags are merged.
    const {
      options: wranglerOptions,
      configFile: wranglerConfigFile,
      exports: wranglerExports,
    } = await loadWranglerConfig({
      wrangler: this.#wrangler,
      env: this.#wranglerEnv,
      entryPath,
      configPath: this.#wranglerConfigPath,
      wranglerModule: this.#wranglerModule,
      envFiles: this.#wranglerEnvFiles,
    });

    const userFlags = (this.#miniflareOptions.compatibilityFlags as string[]) || [];
    const wranglerFlags = (wranglerOptions?.compatibilityFlags as string[]) || [];
    const compatibilityFlags = resolveCompatibilityFlags(wranglerFlags, userFlags);
    const userDirectSockets = (this.#miniflareOptions.unsafeDirectSockets as unknown[]) || [];
    const options: Record<string, unknown> = {
      modules: true,
      // Share local state with `wrangler dev` unless persistence is configured.
      ...(this.#wrangler && !hasUserPersistOptions(this.#miniflareOptions)
        ? {
            defaultPersistRoot: wranglerPersistRoot(
              wranglerConfigFile,
              typeof this.#wrangler === "string" ? this.#wrangler : this.#wranglerConfigPath,
            ),
          }
        : undefined),
      ...wranglerOptions,
      ...this.#miniflareOptions,
      // Not today: the workerd binary lags the calendar and refuses newer dates.
      compatibilityDate: resolveCompatibilityDate(
        [
          this.#miniflareOptions.compatibilityDate as string | undefined,
          this.#compatibilityDate === "latest"
            ? supportedCompatibilityDate
            : this.#compatibilityDate,
          wranglerOptions?.compatibilityDate as string | undefined,
        ],
        supportedCompatibilityDate,
      ),
      compatibilityFlags,
      // Expose a direct socket so we can proxy WebSocket upgrades via workerd
      unsafeDirectSockets: [{ host: "127.0.0.1", port: 0 }, ...userDirectSockets],
    };

    // Deep-merge records (e.g. `bindings`) so user keys extend wrangler's.
    if (wranglerOptions) {
      for (const [key, wValue] of Object.entries(wranglerOptions)) {
        const uValue = this.#miniflareOptions[key];
        if (isPlainObject(wValue) && isPlainObject(uValue)) {
          options[key] = { ...wValue, ...uValue };
        }
      }
    }

    const ipc: MiniflareCacheEntry["ipc"] = { runner: this };

    // Generate in-memory wrapper module with IPC support
    if (entryPath && !options.script && !options.scriptPath) {
      // The wrapper loads the entry through unsafe eval and uses the legacy
      // fallback service protocol. Keep that registry when workerd would
      // otherwise switch defaults, without changing the compatibility date.
      if (
        typeof options.compatibilityDate === "string" &&
        options.compatibilityDate >= "2026-11-17" &&
        !compatibilityFlags.includes("new_module_registry") &&
        !compatibilityFlags.includes("legacy_module_registry")
      ) {
        options.compatibilityFlags = [...compatibilityFlags, "legacy_module_registry"];
      }

      // A virtual entry is matched like the fallback service matches imports:
      // verbatim (don't resolve "#entry" against cwd), or by path for path keys.
      const entryKey = virtual.keyOf(entryPath) ?? virtual.keyOf(resolve(entryPath));
      const entryIsVirtual = entryKey !== undefined;
      // Path keys load by path (workerd has no `file:` scheme).
      const resolvedEntry = entryIsVirtual
        ? (virtualKeyPath(entryKey) ?? entryKey)
        : resolve(entryPath);
      // Anchor for scriptPath and bare-specifier resolution; a non-path
      // virtual key has no directory, so fall back to cwd.
      const entryBase = isAbsolute(resolvedEntry)
        ? resolvedEntry
        : resolve("__env_runner_virtual_entry__.mjs");
      const entryDir = dirname(entryBase);

      // Exports are lazy stubs: they follow reloads and share the entry's
      // module instance. The config's classes come first; the entry's are added
      // (detected in its source, so the first load rarely restarts), and again
      // from the loaded module after each load (see `#connect()`). Nothing is
      // stubbed for a module specifier.
      const explicitExports = typeof this.#exports === "object" ? this.#exports : {};
      const declared =
        typeof this.#exports === "string"
          ? {}
          : declaredWorkerExports({ options, wranglerExports, explicit: explicitExports });
      const detect = this.#exports !== false && typeof this.#exports !== "string";
      const zeroConfig = detect && Object.keys(declared).length === 0;
      if (detect) {
        await initEsmLexer;
      }
      const detectedTypes = detect
        ? detectExportedClasses(
            entryIsVirtual
              ? virtualModuleCodeSource(entryKey, virtual.sources[entryKey])
              : _tryReadFile(resolvedEntry),
          )
        : {};

      const baseDOs = options.durableObjects;
      const baseUnboundDOs = options.additionalUnboundDurableObjects;
      const existingDOs = isPlainObject(baseDOs) ? baseDOs : {};
      const boundClasses = new Set(Object.values(existingDOs).map(localClassName));
      const scriptPath = entryDir + "/__env_runner_wrapper.mjs";
      // A static `exports` module re-export must reach the fallback service. v4's
      // ModuleLocator would read it from disk instead, but it only walks
      // `script`; a module list skips it.
      const skipLocator = typeof this.#exports === "string";
      // Config classes win; the entry's only add names or type undeclared ones.
      const stubsFor = (moduleTypes: Record<string, WorkerExportType>) => ({
        ...(this.#exports === false ? {} : moduleTypes),
        ...declared,
      });
      // Sets the stubs and Durable Object bindings for the entry's classes.
      const applyExports = (moduleTypes: Record<string, WorkerExportType>) => {
        const stubs = stubsFor(moduleTypes);
        // Bind explicit Durable Objects, and the entry's in zero-config mode,
        // unless already bound or their binding name is taken.
        const autoDOs: Record<string, unknown> = { ...existingDOs };
        for (const name of Object.keys({ ...explicitExports, ...(zeroConfig && moduleTypes) })) {
          const bindingName = toScreamingSnakeCase(name);
          if (stubs[name] === "DurableObject" && !boundClasses.has(name) && !autoDOs[bindingName]) {
            autoDOs[bindingName] = name;
          }
        }
        if (Object.keys(autoDOs).length > 0) {
          options.durableObjects = autoDOs;
        } else if (baseDOs === undefined) {
          delete options.durableObjects;
        }
        // The entry's Durable Objects the config doesn't declare get a
        // namespace without a binding (for `ctx.exports`).
        const unboundDOs = zeroConfig
          ? []
          : Object.keys(stubs)
              .filter((name) => !(name in declared) && stubs[name] === "DurableObject")
              .map((className) => ({ className }));
        if (unboundDOs.length > 0) {
          options.additionalUnboundDurableObjects = [
            ...(Array.isArray(baseUnboundDOs) ? baseUnboundDOs : []),
            ...unboundDOs,
          ];
        } else if (baseUnboundDOs === undefined) {
          delete options.additionalUnboundDurableObjects;
        } else {
          options.additionalUnboundDurableObjects = baseUnboundDOs;
        }

        const script = generateWrapper(
          entryIsVirtual ? toWorkerdPath(resolvedEntry) : resolvedEntry,
          {
            dynamicOnly: true,
            captureErrors: this.#captureErrors,
            exports: typeof this.#exports === "string" ? this.#exports : stubs,
            // Zero-config classes need no declaration (no deploy hint).
            configuredExports: Object.keys(zeroConfig ? stubs : declared),
            nodeCompat: !(options.compatibilityFlags as string[]).includes("no_nodejs_compat"),
            crossws: this.#crossws,
            // A dependency of env-runner, which the app may not resolve (pnpm).
            // Unresolved (env-runner bundled elsewhere): the bare specifier.
            crosswsServer: (_crosswsServerPath ||= resolveModulePath("crossws/server", {
              from: import.meta.url,
              conditions: ["workerd", "import"],
              try: true,
            })),
          },
        );
        if (skipLocator) {
          options.modules = [{ type: "ESModule", path: scriptPath, contents: script }];
        } else {
          options.script = script;
          options.scriptPath = scriptPath;
        }
        return stubs;
      };
      const workerExports: MiniflareWorkerExports = {
        stubs: applyExports(detectedTypes),
        update: (moduleTypes) => {
          if (skipLocator || sameExportTypes(stubsFor(moduleTypes), workerExports.stubs)) {
            return undefined;
          }
          workerExports.stubs = applyExports(moduleTypes);
          return toMiniflareOptions(miniflare, options);
        },
        warnings: "",
      };
      this.#workerExports = workerExports;
      // Use "/" as modulesRoot so absolute paths don't produce ".." relative paths
      if (!options.modulesRoot) {
        options.modulesRoot = "/";
      }

      // Enable unsafeEval for hot-reload support (re-import entry without restart)
      options.unsafeEvalBinding = UNSAFE_EVAL_BINDING;

      // The wrapper's IPC path only answers requests with this token.
      options.bindings = {
        ...(isPlainObject(options.bindings) ? options.bindings : {}),
        [IPC_TOKEN_BINDING]: this.#ipcToken,
      };

      // workerd forbids using the IPC WebSocket from another request context,
      // so worker messages go through this binding once a request was seen.
      const userBindings = (options.serviceBindings as Record<string, unknown>) || {};
      options.serviceBindings = {
        ...userBindings,
        [IPC_BINDING]: async (request: Request) => {
          try {
            const message = await request.json();
            ipc.runner._handleMessage(message);
          } catch {
            // Ignore malformed messages
          }
          return new Response(null, { status: 204 });
        },
      };

      // When transformRequest or `plugins` is provided, add module rules
      // so miniflare's ModuleLocator doesn't reject non-JS extensions (e.g. .ts,
      // .tsx, .jsx). v5 has no ModuleLocator (and rejects `modulesRules`):
      // imports all go through the fallback service.
      if (
        (this.#transformRequest || this._plugins) &&
        !options.modulesRules &&
        !miniflare.convertV4MiniflareOptions &&
        !skipLocator
      ) {
        const extensions = [".ts", ".tsx", ".jsx", ".mts", ...(this._plugins ? [".cts"] : [])];
        options.modulesRules = [
          { type: "ESModule", include: extensions.map((ext) => `**/*${ext}`) },
        ];
      }

      // Module fallback: resolve imports that workerd can't find on its own
      // (e.g. imports from node_modules, parent dirs, cache-busted reload imports)
      if (!options.unsafeModuleFallbackService) {
        const _require = createRequire(entryBase);
        // Read live: updates change it in place.
        const _virtual = virtual;
        const _transformRequest = this.#transformRequest;
        // The `plugins` run here, on the host (workerd only parses JS).
        // Read from the live runner: a persistent instance is adopted by later
        // runners, which bring their own plugins.
        const _livePlugins = () => ipc.runner._plugins;
        const _exportConditions = this.#exportConditions;
        // `modulePath`: the served module's path, which its relative imports join onto.
        const _applyVirtualVersions = (code: string, modulePath: string | undefined) =>
          applyVirtualVersions(code, _virtual.versions, (specifier) =>
            _virtual.versionedKeyOf(specifier, modulePath),
          );
        // workerd module types, except `bytes`: a `data` module is an
        // ArrayBuffer, not a `Uint8Array`. Only ES modules have their imports
        // versioned (see `applyVirtualVersions`).
        const _serveVirtual = (module: ServedVirtualModule, modulePath: string | undefined) => {
          const { source } = module;
          switch (module.format) {
            case "module": {
              return { esModule: _applyVirtualVersions(source as string, modulePath) };
            }
            case "commonjs": {
              return {
                commonJsModule: source,
                namedExports: commonJSExports(source as string),
              };
            }
            case "json": {
              return { json: source };
            }
            case "text": {
              return { text: source };
            }
            case "bytes": {
              return { esModule: virtualModuleCode("bytes", source) };
            }
            case "wasm": {
              return { wasm: Array.from(source as Uint8Array) };
            }
          }
        };
        // Plugin output as workerd runs it: TypeScript stripped on the host.
        const _pluginCode = async (id: string, result: PluginTransformOutput) => {
          if (result.moduleType !== "ts") {
            return result.code;
          }
          const strip = await _getStripTypeScriptTypes();
          if (typeof strip !== "function") {
            throw new TypeError(
              `[env-runner] "${id}" is still TypeScript after its plugins, which needs \`module.stripTypeScriptTypes\` on the host: upgrade Node.js or compile it in a plugin.`,
            );
          }
          return strip(result.code);
        };
        // A module a plugin loaded under an id that isn't a path.
        const _servePluginModule = async (id: string, result: PluginTransformOutput) => {
          if (result.moduleType === "json") {
            return { esModule: jsonModuleCode(id, result.code) };
          }
          const code = await _pluginCode(id, result);
          if (transformedFormat(id, code) === "module") {
            return { esModule: _applyVirtualVersions(code, undefined) };
          }
          return {
            commonJsModule: code,
            namedExports: commonJSExports(code),
          };
        };
        // Ids of served modules that aren't their path (by workerd module
        // name): plugin ids and files with a query, the importers of their imports.
        const _pluginModuleIds = new Map<string, string>();
        // A named import of this module fails at link time before the throw
        // runs (hiding it), so also report it on the host.
        const _pluginErrorModule = (name: string, error: any) => {
          const message = error?.message || String(error);
          console.error(message);
          return Response.json({
            name,
            esModule: `throw new Error(${JSON.stringify(message)});`,
          });
        };
        options.unsafeUseModuleFallbackService = true;
        // Map workerd module names to real filesystem paths for correct
        // relative import resolution from bare-specifier modules.
        const modulePathMap = new Map<string, string>();
        // Locations redirected to (see below) → what they were resolved to, so
        // workerd's re-request doesn't run the resolution (and plugins) again.
        const _redirects = new Map<string, { path: string; id?: string }>();
        // Lexed CommonJS files under node_modules, for the named exports of their reexporters.
        const _lexedCommonJS = new Map<string, LexedCommonJS | undefined>();
        const _lexersReady = Promise.all([ensureCjsLexer(), initEsmLexer]);
        options.unsafeModuleFallbackService = async (request: Request) => {
          await _lexersReady;
          const url = new URL(request.url);
          const specifier = url.searchParams.get("specifier");
          const rawSpecifier = url.searchParams.get("rawSpecifier");
          const referrer = url.searchParams.get("referrer") || "";
          if (!specifier) {
            return new Response(null, { status: 404 });
          }
          const cleanSpecifier = specifier.split("?")[0] || specifier;
          const cleanRaw = rawSpecifier?.split("?")[0];
          // `require()` calls (incl. from CommonJS modules served below) resolve
          // with the `require` export condition.
          const method =
            request.headers.get("x-resolve-method") === "require" ? "require" : "import";

          // Virtual modules override real files. Keep the query (a reload's too) in the name
          // so reloads get a fresh workerd module identity.
          const bareSpecifier = cleanSpecifier.startsWith("/")
            ? cleanSpecifier.slice(1)
            : cleanSpecifier;
          // Real path of the referrer (disk file or path key), if served here.
          const referrerKey = referrer.startsWith("/") ? referrer.slice(1) : referrer;
          const referrerPath = modulePathMap.get(referrerKey);
          // Match the raw specifier against the referrer's real path first:
          // workerd joins a `file:` specifier onto the referrer's directory like
          // a relative path, and on Windows module names are native paths
          // (`D:\app\x.mjs`) it can't join relative specifiers onto at all.
          const virtualKey =
            [cleanRaw, cleanSpecifier, bareSpecifier].find(
              (key) => key !== undefined && Object.hasOwn(_virtual.sources, key),
            ) ??
            (cleanRaw ? _virtual.keyOf(cleanRaw, referrerPath) : undefined) ??
            _virtual.keyOf(cleanSpecifier);
          if (virtualKey !== undefined) {
            const query = specifier.includes("?") ? specifier.slice(specifier.indexOf("?")) : "";
            const keyPath = virtualKeyPath(virtualKey);
            // Redirect a `file:` import to the key's path: one module identity
            // for both spellings, and its relative imports resolve. workerd
            // requests the location verbatim (no `file:` left, so no loop) and
            // reads header bytes as UTF-8.
            if (
              keyPath &&
              cleanRaw?.startsWith("file:") &&
              cleanSpecifier !== keyPath &&
              cleanSpecifier.includes("file:")
            ) {
              const location = Buffer.from(toWorkerdPath(keyPath) + query, "utf8").toString(
                "latin1",
              );
              return new Response(null, { status: 301, headers: { location } });
            }
            const name = bareSpecifier + query;
            if (keyPath) {
              // Its relative imports resolve against the key's path.
              modulePathMap.set(name, keyPath);
            }
            return Response.json({
              name,
              ..._serveVirtual(_virtual.sources[virtualKey]!, keyPath),
            });
          }

          // workerd requires name to match specifier
          // Preserve query string in name for cache-busting (workerd caches by name)
          const rawQuery = specifier.includes("?") ? specifier.slice(specifier.indexOf("?")) : "";
          const name =
            (cleanSpecifier.startsWith("/") ? cleanSpecifier.slice(1) : cleanSpecifier) + rawQuery;

          // The import's own query, as plugins see it: without a reload's
          // param or a (removed) virtual key's version.
          const versionedKey = _virtual.versionedKeyOf(cleanRaw || cleanSpecifier, referrerPath);
          const version =
            versionedKey === undefined ? undefined : _virtual.versions.get(versionedKey);
          const query = queryOf(stripInternalQuery(specifier, version));

          let resolvedPath: string | undefined;
          // Module id when it isn't `resolvedPath` + `query` (a plugin resolved it).
          let resolvedId: string | undefined;
          // Returned by a `resolveId` hook (may be under node_modules).
          let pluginResolved = false;
          // Resolved from a bare specifier (see the redirect below).
          let bareResolved = false;

          // The plugins' `resolveId` hooks, after virtual modules (as in workers),
          // and the `fallback` ones where resolving it here fails.
          const _resolvePlugins = _livePlugins();
          const rawSource = rawSpecifier
            ? stripInternalQuery(rawSpecifier, version)
            : bareSpecifier + query;
          // A path a plugin resolved it to, or its response (a plugin module,
          // a virtual path key's redirect, an error).
          const _pluginResolve = async (
            fallback: boolean,
          ): Promise<Response | string | undefined> => {
            if (!_resolvePlugins) {
              return undefined;
            }
            try {
              const source = rawSource.startsWith("file:")
                ? fileURLToPath(stripQuery(rawSource)) + queryOf(rawSource)
                : rawSource;
              if (!_resolvePlugins.resolveFilter(source, fallback)) {
                return undefined;
              }
              const resolved = await _resolvePlugins.resolveId(
                source,
                _pluginModuleIds.get(referrerKey) ?? referrerPath,
                { fallback },
              );
              if (!resolved || resolved.external) {
                return undefined;
              }
              const id = resolved.id;
              const idPath = stripQuery(id);
              const pathKey = isAbsolute(idPath) ? _virtual.keyOf(idPath) : undefined;
              const keyPath = pathKey === undefined ? undefined : virtualKeyPath(pathKey);
              if (keyPath) {
                // A virtual path key (maybe without a file): served under
                // its path, like a `file:` import of it above.
                const location = restoreInternalQuery(
                  toWorkerdPath(keyPath) + queryOf(id),
                  specifier,
                );
                return new Response(null, {
                  status: 301,
                  headers: { location: Buffer.from(location, "utf8").toString("latin1") },
                });
              }
              if (isAbsolute(idPath)) {
                resolvedId = id;
                pluginResolved = true;
                return idPath;
              }
              // Not a file: a `load` hook serves it.
              const result = (await _resolvePlugins.load(id))!;
              _pluginModuleIds.set(name, id);
              return Response.json({ name, ...(await _servePluginModule(id, result)) });
            } catch (error: any) {
              return _pluginErrorModule(name, error);
            }
          };
          const redirected = _redirects.get(specifier);
          if (redirected) {
            _redirects.delete(specifier);
            resolvedPath = redirected.path;
            resolvedId = redirected.id;
            pluginResolved = redirected.id !== undefined;
          } else if (
            method === "require" &&
            cleanRaw?.startsWith("node:") &&
            specifier === cleanRaw + NODE_REQUIRE_SUFFIX
          ) {
            // The `require("node:*")` shim redirected to below.
            return Response.json({ name: specifier, esModule: createNodeRequireShim(cleanRaw) });
          } else {
            const pluginPath = await _pluginResolve(false);
            if (pluginPath instanceof Response) {
              return pluginPath;
            }
            resolvedPath = pluginPath;
          }

          // file:// URL specifier — convert to filesystem path
          const fileUrlRaw = cleanRaw || cleanSpecifier;
          if (resolvedPath !== undefined) {
            // Resolved by a plugin, or before a redirect.
          } else if (fileUrlRaw.startsWith("file://")) {
            try {
              resolvedPath = fileURLToPath(fileUrlRaw);
            } catch {
              return new Response(null, { status: 404 });
            }
          }
          // Bare specifier (npm package) — resolve via Node module resolution.
          // Not a Windows absolute path (`D:\app\x.mjs`), which isn't `/`-rooted.
          else if (
            cleanRaw &&
            !cleanRaw.startsWith(".") &&
            !cleanRaw.startsWith("/") &&
            !isAbsolute(cleanRaw)
          ) {
            // Resolve relative to the referrer's real path when available
            const referrerReal = referrerPath;
            const contextRequire = referrerReal ? createRequire(referrerReal) : _require;
            // cloudflare:* modules are workerd built-ins
            if (cleanRaw.startsWith("cloudflare:")) {
              return new Response(null, { status: 404 });
            }
            // node:* modules are workerd built-ins too: a 404 lets workerd load
            // its own (or report it missing, as in production).
            if (cleanRaw.startsWith("node:")) {
              // workerd's `require()` asks the fallback before some built-ins
              // (`node:process`) and fails on a 404: serve an ES module
              // importing the built-in, under a name of its own.
              if (method === "require") {
                const location = cleanRaw + NODE_REQUIRE_SUFFIX;
                return new Response(null, { status: 301, headers: { location } });
              }
              return new Response(null, { status: 404 });
            }
            try {
              // Use exsolve with export conditions so packages with conditional
              // exports (e.g. srvx with "workerd" condition) resolve correctly.
              // It only matches the given conditions, so add `import`/`require`.
              const resolved = resolveModulePath(cleanRaw, {
                from: referrerReal || entryBase,
                conditions: [..._exportConditions, method],
                try: true,
              });
              resolvedPath = resolved || contextRequire.resolve(cleanRaw);
            } catch {
              const failed = await _pluginResolve(true);
              if (failed instanceof Response) {
                return failed;
              }
              if (failed === undefined) {
                // Return an empty stub for unresolvable bare specifiers (e.g. optional native addons like bufferutil)
                const name = cleanSpecifier.startsWith("/")
                  ? cleanSpecifier.slice(1)
                  : cleanSpecifier;
                return Response.json({ name, esModule: "export default undefined;" });
              }
              resolvedPath = failed;
            }
            bareResolved = true;
          } else {
            // Resolve against the referrer's real filesystem path
            const referrerReal =
              referrerPath || (referrer.startsWith("/") ? referrer : "/" + referrer);
            const referrerDir = dirname(referrerReal);
            const raw = cleanRaw || cleanSpecifier;
            if (raw.startsWith(".")) {
              resolvedPath = resolve(referrerDir, raw);
              // `require()` adds extensions and finds directory indexes
              // (`require("./lib")` → `lib/index.js`): served under the real
              // path (see the redirect below) for its own relative requires.
              if (method === "require" && !_isFile(resolvedPath)) {
                try {
                  resolvedPath = createRequire(referrerReal).resolve(raw);
                  bareResolved = true;
                } catch {
                  // Not found: keep the joined path (a plugin or a 404).
                }
              }
            } else if (cleanRaw && isAbsolute(cleanRaw) && !cleanRaw.startsWith("/")) {
              // Windows absolute path, e.g. the wrapper's entry import
              resolvedPath = cleanRaw;
            } else if (cleanSpecifier.startsWith("/")) {
              // Absolute specifier — use directly
              resolvedPath = cleanSpecifier;
            } else {
              try {
                resolvedPath = _require.resolve(raw);
              } catch {
                const failed = await _pluginResolve(true);
                if (failed === undefined) {
                  return new Response(null, { status: 404 });
                }
                if (failed instanceof Response) {
                  return failed;
                }
                resolvedPath = failed;
              }
            }
          }
          // A path without a file: the `fallback` hooks may resolve it.
          if (!pluginResolved && _resolvePlugins && !existsSync(resolvedPath)) {
            const failed = await _pluginResolve(true);
            if (failed instanceof Response) {
              return failed;
            }
            resolvedPath = failed ?? resolvedPath;
          }

          // Name a module resolved from a bare specifier or by a plugin by its
          // real path: one instance per file, and its relative imports and
          // `require()` calls resolve from where it lives (a bare specifier is
          // joined onto the importer's directory, a `node:` one not at all).
          // workerd re-requests the location with the same `rawSpecifier`,
          // which resolves to it again.
          if (bareResolved || pluginResolved) {
            const path = toWorkerdPath(resolvedPath);
            if (cleanSpecifier !== path) {
              const location = pluginResolved
                ? restoreInternalQuery(path + queryOf(resolvedId!), specifier)
                : path + rawQuery;
              _redirects.set(location, {
                path: resolvedPath,
                id: pluginResolved ? resolvedId : undefined,
              });
              return new Response(null, {
                status: 301,
                headers: { location: Buffer.from(location, "utf8").toString("latin1") },
              });
            }
          }

          // Try Vite transform pipeline first (TS/JSX → JS, etc.)
          if (_transformRequest) {
            try {
              const result = await _transformRequest(resolvedPath);
              if (result?.code) {
                modulePathMap.set(name, resolvedPath);
                return Response.json({
                  name,
                  esModule: _applyVirtualVersions(result.code, resolvedPath),
                });
              }
            } catch {
              // Fall through to raw disk read
            }
          }

          let contents: string | undefined;
          try {
            contents = readFileSync(resolvedPath, "utf8");
          } catch {
            // Missing: maybe a plugin loads it.
          }
          const _plugins = _livePlugins();
          const id = resolvedId ?? resolvedPath + query;
          const pluginFile = _plugins?.filter(id, undefined, pluginResolved);
          if (contents === undefined && !pluginFile) {
            return new Response(null, { status: 404 });
          }
          // Track the real path so relative imports from this module resolve correctly
          modulePathMap.set(name, resolvedPath);
          if (id !== resolvedPath) {
            _pluginModuleIds.set(name, id);
          }

          let transformed: string | undefined;
          if (pluginFile) {
            try {
              const file = resolvedPath;
              const result = await _plugins!.load(
                id,
                () => {
                  if (contents === undefined) {
                    throw new Error(`Cannot find module "${file}"`);
                  }
                  return contents;
                },
                { resolved: pluginResolved },
              );
              if (result?.moduleType === "json") {
                return Response.json({ name, esModule: jsonModuleCode(file, result.code) });
              }
              transformed = result && (await _pluginCode(id, result));
            } catch (error: any) {
              return _pluginErrorModule(name, error);
            }
            if (transformed === undefined && contents === undefined) {
              return new Response(null, { status: 404 });
            }
          }
          // Like Node's `require()`, ignore a leading BOM (workerd's JSON parser rejects it).
          if (transformed === undefined && resolvedPath.endsWith(".json")) {
            return Response.json({ name, json: contents!.replace(/^\uFEFF/, "") });
          }
          // workerd compiles WebAssembly modules only (never bytes at runtime).
          if (transformed === undefined && resolvedPath.endsWith(".wasm")) {
            return Response.json({ name, wasm: Array.from(readFileSync(resolvedPath)) });
          }
          let isESM: boolean;
          if (transformed === undefined) {
            contents = contents!;
            // Detect module type: .mjs is always ESM, .cjs is always CJS,
            // otherwise check for ESM syntax (comments and strings don't count)
            isESM =
              resolvedPath.endsWith(".mjs") ||
              (!resolvedPath.endsWith(".cjs") && hasModuleSyntax(contents));
          } else {
            contents = transformed;
            isESM = transformedFormat(resolvedPath, contents) === "module";
          }
          if (isESM) {
            return Response.json({
              name,
              esModule: _applyVirtualVersions(contents, resolvedPath),
            });
          }
          // One module for `import` and `require()`, so workerd resolves require cycles like Node.
          return Response.json({
            name,
            commonJsModule: contents,
            namedExports: commonJSFileExports(
              resolvedPath,
              contents,
              [..._exportConditions, "require"],
              _lexedCommonJS,
            ),
          });
        };
      }
    }

    // Persistent Miniflare: reuse cached instance if available
    if (this.#persistent && entryPath) {
      this.#cacheKey = computeCacheKey(entryPath, {
        ...this.#miniflareOptions,
        _exportConditions: this.#exportConditions,
        _exports: this.#exports,
        _crossws: this.#crossws,
        // Plugins are read from the adopting runner, but change the module rules.
        _plugins: Boolean(this._plugins),
        // The fallback service closure captures the virtual map, so instances
        // are only shareable when the resolved sources are identical (bytes
        // compared as base64, not as JSON objects of indices).
        _virtual: encodeVirtualModules(initialVirtual),
      });
      const cached = _miniflareCache.get(this.#cacheKey);
      if (cached) {
        this.#miniflare = cached.mf;
        cached.refCount++;
        this.#cacheEntry = cached;
        cached.ipc.runner = this;
        this.#ipcToken = cached.ipcToken;
        // Adopt the state the live fallback service closes over.
        this.#virtual = cached.virtual;
        this.#workerExports = cached.workerExports;
      }
    }

    if (!this.#miniflare) {
      this.#miniflare = new miniflare.Miniflare(toMiniflareOptions(miniflare, options));
      await this.#miniflare.ready;
      if (this.#persistent && this.#cacheKey) {
        this.#cacheEntry = {
          mf: this.#miniflare,
          refCount: 1,
          virtual,
          ipc,
          ipcToken: this.#ipcToken,
          workerExports: this.#workerExports,
        };
        _miniflareCache.set(this.#cacheKey, this.#cacheEntry);
      }
    }

    await this.#connect();
    await this.#signalReady();
  }

  /**
   * Signal ready with workerd's direct socket as the address: `fetch()` is
   * overridden, but non-Node hosts (`createRunnerWSProxyPlugin()` on Bun/Deno)
   * dial it to bridge WebSocket upgrades. Read again after each restart, since
   * workerd may bind a new port.
   */
  async #signalReady() {
    const url = await this.#miniflare.unsafeGetDirectURL();
    if (this.closed) {
      return;
    }
    this._handleMessage({ address: { host: url.hostname, port: Number(url.port) } });
  }

  /**
   * Restart workerd with new options (persisted state is kept) and reconnect;
   * the new instance loads the entry again, and ready is signaled again so
   * hosts resend what the entry got over IPC. On failure the runner stays
   * disconnected until `reloadModule()` retries.
   */
  async #restart(options: Record<string, unknown>) {
    if (this.#ws) {
      this.#ws.send(JSON.stringify({ type: "shutdown" }));
      this.#ws.close();
      this.#ws = undefined;
    }
    this.#pendingRestart = options;
    try {
      await this.#miniflare.setOptions(options);
      await this.#connect();
    } catch (error) {
      throw new Error(
        "Failed to restart Miniflare for the changed Worker exports (reloadModule() retries).",
        { cause: error },
      );
    }
    this.#pendingRestart = undefined;
    if (!this.closed) {
      await this.#signalReady();
    }
  }

  /**
   * Load the entry (restarting once if its classes change the export stubs)
   * and open the IPC WebSocket.
   */
  async #connect() {
    const options = this.#updateExports(await this.#loadEntry());
    if (options) {
      await this.#miniflare.setOptions(options);
      await this.#loadEntry();
    }

    // Establish persistent WebSocket connection for IPC
    const initRes = await this.#miniflare.dispatchFetch("http://localhost" + IPC_PATH, {
      headers: { upgrade: "websocket", [IPC_TOKEN_HEADER]: this.#ipcToken },
    });
    const ws = initRes.webSocket;
    if (!ws) {
      const body = await initRes.text().catch(() => "");
      throw new Error(`Failed to establish WebSocket IPC channel (${initRes.status}: ${body})`);
    }
    ws.accept();
    this.#ws = ws;

    // Listen for messages from the worker
    ws.addEventListener("message", (event: { data: string }) => {
      try {
        const parsed = JSON.parse(event.data);
        this._handleMessage(parsed);
      } catch {
        // Ignore malformed messages
      }
    });
  }

  // #endregion
}

// #region Helpers

/**
 * Classes the entry exports (`export class X`, `export { X, Y as Z }`), by
 * export name: Durable Objects unless they extend another kind or a built-in.
 * Exports that aren't classes declared in the entry (functions, values,
 * re-exports from other modules) are skipped, as is everything when the lexer
 * can't parse it (JSX, unsupported TypeScript). Expects the ESM lexer to be
 * initialized.
 */
function detectExportedClasses(entrySource: string | undefined): Record<string, WorkerExportType> {
  const classes: Record<string, WorkerExportType> = {};
  if (!entrySource) {
    return classes;
  }
  let imports: ReturnType<typeof parseEsm>[0];
  let exports: ReturnType<typeof parseEsm>[1];
  try {
    [imports, exports] = parseEsm(entrySource);
  } catch {
    return classes;
  }
  // Local names of the `cloudflare:workers` base classes (bundlers rename them).
  const bases = new Map<string, WorkerExportType>();
  for (const imp of imports) {
    if (imp.type === "static" && imp.specifier === "cloudflare:workers") {
      const statement = entrySource.slice(imp.importStart, imp.importEnd);
      const re = /\b(DurableObject|WorkerEntrypoint|WorkflowEntrypoint)(?:\s+as\s+([\w$]+))?/g;
      for (const [, base, alias] of statement.matchAll(re)) {
        bases.set(alias ?? base!, base as WorkerExportType);
      }
    }
  }
  for (const exp of exports) {
    if (exp.type !== "direct" || exp.typeOnly || exp.name === "default" || !exp.localName) {
      continue;
    }
    const type = localClassType(entrySource, exp.localName, bases);
    if (type) {
      classes[exp.name] = type;
    }
  }
  return classes;
}

/**
 * Type of a class declared in the entry, following base classes declared there
 * too: `undefined` when `name` isn't a class, `null` when it extends a built-in
 * (a constructor on the host's `globalThis`, like `Error` or `EventTarget`).
 */
function localClassType(
  source: string,
  name: string,
  bases: Map<string, WorkerExportType>,
  seen = new Set<string>(),
): WorkerExportType | null | undefined {
  const heritage = classHeritage(source, name);
  if (heritage === undefined) {
    return undefined;
  }
  const base = /\bextends\s+(?:[\w$]+\.)*([\w$]+)/.exec(heritage)?.[1];
  if (!base) {
    return "DurableObject";
  }
  const type = bases.get(base) ?? base;
  if (isWorkerExportType(type)) {
    return type;
  }
  seen.add(name);
  const local = seen.has(base) ? undefined : localClassType(source, base, bases, seen);
  if (local !== undefined) {
    return local;
  }
  return Object.hasOwn(globalThis, base) && typeof (globalThis as any)[base] === "function"
    ? null
    : "DurableObject";
}

/**
 * What follows the name of a local class declaration (`class X ... {`, or
 * `X = class ... {` as bundlers emit), up to its body; `undefined` if `name`
 * isn't declared as a class.
 */
function classHeritage(source: string, name: string): string | undefined {
  const id = name.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
  const re = new RegExp(
    `(?:(?<![\\w$])class\\s+${id}|(?<![\\w$.])${id}\\s*=\\s*class(?:\\s+(?!extends\\b)[\\w$]+)?)(?![\\w$])([^{]*)\\{`,
  );
  return re.exec(source)?.[1];
}

/** Valid entries of the export types the wrapper reports. */
function workerExportTypes(types: Record<string, unknown>): Record<string, WorkerExportType> {
  const out: Record<string, WorkerExportType> = {};
  for (const [name, type] of Object.entries(types)) {
    if (isWorkerExportType(type)) {
      out[name] = type;
    }
  }
  return out;
}

function sameExportTypes(
  a: Record<string, WorkerExportType>,
  b: Record<string, WorkerExportType>,
): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

/**
 * Options are built in the v4 format (as wrangler's
 * `unstable_getMiniflareWorkerOptions` returns them); v5 converts them.
 */
function toMiniflareOptions(
  miniflare: MiniflareModule,
  options: Record<string, unknown>,
): Record<string, unknown> {
  if (!miniflare.convertV4MiniflareOptions) {
    return options;
  }
  // v5 replaced `defaultPersistRoot` with `resourcePersistencePath`; the
  // converter drops it.
  const { defaultPersistRoot, ...rest } = options;
  return miniflare.convertV4MiniflareOptions({
    resourcePersistencePath: defaultPersistRoot,
    ...rest,
  });
}

/**
 * Newest date the installed `workerd` supports, clamped to today. miniflare v4
 * exports it; for v5, read `workerd` (a miniflare dependency) the same way.
 */
async function resolveSupportedCompatibilityDate(
  miniflare: MiniflareModule,
): Promise<string | undefined> {
  if (typeof miniflare.supportedCompatibilityDate === "string") {
    return miniflare.supportedCompatibilityDate;
  }
  try {
    const from = [process.cwd() + "/", import.meta.url];
    const miniflarePath = resolveModulePath("miniflare", { from, try: true });
    const workerdPath = resolveModulePath("workerd", { from: miniflarePath || from });
    const { compatibilityDate } = await import(pathToFileURL(workerdPath).href);
    if (!_isDateString(compatibilityDate)) {
      return undefined;
    }
    const today = new Date().toISOString().slice(0, 10);
    return compatibilityDate > today ? today : compatibilityDate;
  } catch {
    return undefined;
  }
}

/** First defined date (highest precedence first), capped at `supported` with a warning. */
function resolveCompatibilityDate(
  candidates: (string | undefined)[],
  supported: string | undefined,
): string | undefined {
  const date = candidates.find((d) => typeof d === "string" && d) ?? supported;
  if (date && supported && _isDateString(date) && _isDateString(supported) && date > supported) {
    console.warn(
      `[env-runner] compatibility date "${date}" is newer than the installed workerd supports; falling back to "${supported}".`,
    );
    return supported;
  }
  return date;
}

/**
 * Union compat flags with `nodejs_compat` on by default. workerd refuses both
 * `nodejs_compat` and `no_nodejs_compat`, so the user's side of the pair wins.
 */
function resolveCompatibilityFlags(wranglerFlags: string[], userFlags: string[]): string[] {
  const opposite = (flag: string) =>
    flag === "nodejs_compat"
      ? "no_nodejs_compat"
      : flag === "no_nodejs_compat"
        ? "nodejs_compat"
        : undefined;
  const flags = [
    ...wranglerFlags.filter((flag) => !userFlags.includes(opposite(flag)!)),
    ...userFlags,
  ];
  const defaults = flags.includes("no_nodejs_compat") ? [] : ["nodejs_compat"];
  return [...new Set([...defaults, ...flags])];
}

function _isDateString(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Whether user `miniflareOptions` configure persistence (`defaultPersistRoot`,
 * any `*Persist`, or v5's `resourcePersistencePath`).
 */
function hasUserPersistOptions(options: Record<string, unknown>): boolean {
  return Object.keys(options).some(
    (key) =>
      key === "defaultPersistRoot" || key === "resourcePersistencePath" || key.endsWith("Persist"),
  );
}

/** Where `wrangler dev` persists: next to the loaded or requested config, else cwd. */
function wranglerPersistRoot(configFile?: string, explicitPath?: string): string {
  const file = configFile ?? (explicitPath ? resolve(explicitPath) : undefined);
  return join(file ? dirname(file) : process.cwd(), ".wrangler/state/v3");
}

/** Entry might not exist yet (e.g. generated at build time). */
function _isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function _tryReadFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Convert PascalCase/camelCase to SCREAMING_SNAKE_CASE (e.g. `Counter` → `COUNTER`, `MyDurableObject` → `MY_DURABLE_OBJECT`). */
function toScreamingSnakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/** Compute a stable cache key for persistent Miniflare instances. */
function computeCacheKey(entryPath: string, opts: Record<string, unknown>): string {
  const serializableOpts: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(opts)) {
    if (typeof v !== "function") {
      serializableOpts[k] = v;
    }
  }
  return `${resolve(entryPath)}::${JSON.stringify(serializableOpts)}`;
}

const _isWin = process.platform === "win32";

/**
 * Absolute path of a path key (absolute path or `file:` URL, which workerd has
 * no scheme for), else `undefined`: other keys only match verbatim.
 */
function virtualKeyPath(key: string): string | undefined {
  if (_isWin && /^\/[A-Za-z]:\//.test(key)) {
    // `/D:/app/x.mjs` (see `toWorkerdPath()`)
    key = key.slice(1);
  }
  if (key.startsWith("file:")) {
    try {
      return fileURLToPath(key);
    } catch {
      return undefined;
    }
  }
  return isAbsolute(key) ? resolve(key) : undefined;
}

/**
 * workerd resolves relative specifiers against `/`-separated module names, so
 * on Windows spell `D:\app\x.mjs` as `/D:/app/x.mjs` (else `../y.mjs` fails
 * as an invalid specifier). Other paths are returned as is.
 */
function toWorkerdPath(path: string): string {
  return _isWin && /^[A-Za-z]:[\\/]/.test(path) ? "/" + path.replaceAll("\\", "/") : path;
}

type VirtualKeyResolver = (specifier: string, importerPath?: string) => string | undefined;

function createMiniflareVirtualModules(
  sources: Record<string, ServedVirtualModule>,
): MiniflareVirtualModules {
  const virtual = { sources, removed: new Set<string>(), versions: new Map(), version: 0 };
  return refreshVirtualKeyResolvers(virtual as MiniflareVirtualModules);
}

/** Rebuild the resolvers after keys were added or removed. */
function refreshVirtualKeyResolvers(virtual: MiniflareVirtualModules): MiniflareVirtualModules {
  const keys = Object.keys(virtual.sources);
  virtual.keyOf = createVirtualKeyResolver(keys);
  virtual.versionedKeyOf =
    virtual.removed.size > 0
      ? createVirtualKeyResolver([...keys, ...virtual.removed])
      : virtual.keyOf;
  return virtual;
}

/**
 * Virtual key an import specifier refers to, resolved like workerd: verbatim
 * (query stripped), else by path for path keys. Relative specifiers join onto
 * the importer's path as plain text (workerd doesn't percent-decode them).
 */
function createVirtualKeyResolver(keys: Iterable<string>): VirtualKeyResolver {
  const verbatim = new Set(keys);
  const pathKeys = new Map<string, string>();
  for (const key of verbatim) {
    const path = virtualKeyPath(key);
    if (path !== undefined) {
      pathKeys.set(path, key);
    }
  }
  return (specifier, importerPath) => {
    const clean = specifier.split("?")[0]!;
    if (verbatim.has(clean)) {
      return clean;
    }
    if (pathKeys.size === 0) {
      return undefined;
    }
    const path = /^\.\.?\//.test(clean)
      ? importerPath && resolve(dirname(importerPath), clean)
      : virtualKeyPath(clean);
    return path ? pathKeys.get(path) : undefined;
  };
}

/** `key => importer keys` from the import specifiers of virtual sources. */
function virtualImporters(
  virtual: Record<string, ServedVirtualModule>,
  keyOf: ReturnType<typeof createVirtualKeyResolver>,
): Map<string, Set<string>> {
  const importers = new Map<string, Set<string>>();
  for (const [importer, { source, format }] of Object.entries(virtual)) {
    // Only ES modules: CommonJS `require()` specifiers aren't versioned.
    if (format !== "module") {
      continue;
    }
    const importerPath = virtualKeyPath(importer);
    for (const { specifier } of versionableImports(source as string) ?? []) {
      const key = keyOf(specifier, importerPath);
      if (key !== undefined && key !== importer) {
        let set = importers.get(key);
        if (!set) {
          importers.set(key, (set = new Set()));
        }
        set.add(importer);
      }
    }
  }
  return importers;
}

/**
 * Static imports/re-exports and literal dynamic imports, with the offset to
 * append a query at; `undefined` for unparsable code.
 */
function versionableImports(code: string): { specifier: string; end: number }[] | undefined {
  let imports: ReturnType<typeof parseEsm>[0];
  try {
    [imports] = parseEsm(code);
  } catch {
    return undefined;
  }
  const result: { specifier: string; end: number }[] = [];
  for (const imp of imports) {
    // A template-literal dynamic import with substitutions is reported as a
    // glob specifier (each `${...}` collapsed to `*`), never a real key.
    if (typeof imp.specifier !== "string" || (imp.type === "dynamic" && imp.glob)) {
      continue;
    }
    // Static import/re-export offsets exclude the quotes; dynamic import
    // offsets span the full specifier expression including them.
    result.push({ specifier: imp.specifier, end: imp.type === "dynamic" ? imp.end - 1 : imp.end });
  }
  return result;
}

/**
 * Rewrite imports of invalidated virtual modules (`#config.json?v=2`): workerd
 * caches by name, so the new name misses and the fallback serves fresh source.
 */
function applyVirtualVersions(
  code: string,
  versions: ReadonlyMap<string, number>,
  keyOf: (specifier: string) => string | undefined,
): string {
  if (versions.size === 0) {
    return code;
  }
  // Unparsable code is served untouched — workerd reports its own error.
  const imports = versionableImports(code);
  if (!imports) {
    return code;
  }
  let out = "";
  let last = 0;
  for (const { specifier, end } of imports) {
    const key = keyOf(specifier);
    const version = key === undefined ? undefined : versions.get(key);
    if (!version) {
      continue;
    }
    out += code.slice(last, end) + (specifier.includes("?") ? "&" : "?") + `v=${version}`;
    last = end;
  }
  return out + code.slice(last);
}

// `node:module` is imported lazily (only when a TS virtual source is present)
// and the lookup is cached across sources and invalidations.
let _stripTypesPromise: Promise<((code: string) => string) | undefined> | undefined;

function _getStripTypeScriptTypes() {
  _stripTypesPromise ??= import("node:module").then((m) => (m as any).stripTypeScriptTypes);
  return _stripTypesPromise;
}

let _cjsLexerReady: Promise<void> | undefined;

// Imported by the wrapper for the entry's `websocket` (see `generateWrapper()`).
let _crosswsServerPath: string | undefined;

function ensureCjsLexer() {
  if (!_cjsLexerReady) {
    _cjsLexerReady = initCjsLexer();
  }
  return _cjsLexerReady;
}

/**
 * `namedExports` of CommonJS code (cjs-module-lexer, like Node), without
 * `default` and `__esModule`; none if it can't be lexed.
 */
function commonJSExports(contents: string): string[] {
  try {
    return toNamedExports(parseCjs(contents).exports);
  } catch {
    return [];
  }
}

function toNamedExports(names: Iterable<string>): string[] {
  return [...names].filter((e) => e !== "default" && e !== "__esModule");
}

/** A lexed CommonJS file: its own export names and the CommonJS files it reexports. */
interface LexedCommonJS {
  exports: string[];
  reexports: string[];
}

/**
 * `namedExports` of a CommonJS file, with the names of the CommonJS files it reexports
 * (`module.exports = require(...)`, `__exportStar(require(...), exports)`), like Node.
 * Reexports resolve like workerd's `require()` here (`conditions`). `cache` keeps the
 * lexed files under `node_modules` (others may change between reloads).
 */
function commonJSFileExports(
  path: string,
  contents: string,
  conditions: string[],
  cache: Map<string, LexedCommonJS | undefined>,
): string[] {
  const names = new Set<string>();
  const seen = new Set<string>();
  const visit = (file: string, lexed: LexedCommonJS | undefined) => {
    seen.add(file);
    for (const name of lexed?.exports || []) {
      names.add(name);
    }
    for (const target of lexed?.reexports || []) {
      if (!seen.has(target)) {
        visit(target, lexCommonJSFile(target, conditions, cache));
      }
    }
  };
  visit(path, lexCommonJS(path, contents, conditions));
  return toNamedExports(names);
}

function lexCommonJS(
  path: string,
  contents: string,
  conditions: string[],
): LexedCommonJS | undefined {
  let lexed: ReturnType<typeof parseCjs>;
  try {
    lexed = parseCjs(contents);
  } catch {
    return undefined;
  }
  const reexports: string[] = [];
  for (const specifier of lexed.reexports) {
    const resolved = resolveCommonJSReexport(specifier, path, conditions);
    if (resolved && isAbsolute(resolved) && /\.c?js$/.test(resolved)) {
      reexports.push(resolved);
    }
  }
  return { exports: lexed.exports, reexports };
}

/** A reexported file, lexed when it is CommonJS. */
function lexCommonJSFile(
  path: string,
  conditions: string[],
  cache: Map<string, LexedCommonJS | undefined>,
): LexedCommonJS | undefined {
  if (cache.has(path)) {
    return cache.get(path);
  }
  let lexed: LexedCommonJS | undefined;
  try {
    const source = readFileSync(path, "utf8");
    if (path.endsWith(".cjs") || !hasModuleSyntax(source)) {
      lexed = lexCommonJS(path, source, conditions);
    }
  } catch {
    // Unreadable: no names.
  }
  if (/[/\\]node_modules[/\\]/.test(path)) {
    cache.set(path, lexed);
  }
  return lexed;
}

/**
 * Resolves a reexported `require()` like the fallback service: bare specifiers
 * with exsolve and the export conditions, relative ones like Node.
 */
function resolveCommonJSReexport(
  specifier: string,
  from: string,
  conditions: string[],
): string | undefined {
  try {
    if (!specifier.startsWith(".") && !isAbsolute(specifier)) {
      const resolved = resolveModulePath(specifier, { from, conditions, try: true });
      if (resolved) {
        return resolved;
      }
    }
    return createRequire(from).resolve(specifier);
  } catch {
    return undefined;
  }
}

function hasModuleSyntax(contents: string): boolean {
  try {
    return parseEsm(contents)[3];
  } catch {
    return /\b(import\s|import\(|export\s|export\{|import\.meta\b)/.test(contents);
  }
}

const NODE_REQUIRE_SUFFIX = "?__require";

/**
 * `require("node:*")` target: workerd's `require()` of an ES module returns its
 * default export. workerd also caches it under the requested name, so without
 * the built-in its import resolves to itself (reading it throws).
 */
function createNodeRequireShim(specifier: string): string {
  const quoted = JSON.stringify(specifier);
  const notFound = JSON.stringify(`No such module ${quoted}.`);
  return [
    `import * as __mod__ from ${quoted};`,
    `export * from ${quoted};`,
    `let __default__;`,
    `try { __default__ = __mod__.default ?? __mod__; } catch { throw new Error(${notFound}); }`,
    `export default __default__;`,
    ``,
  ].join("\n");
}

// #endregion
