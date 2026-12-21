import type { ListenOptions, WorkerHooks } from "../../types.ts";

import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { BaseEnvRunner } from "../../common/base-runner.ts";
import { PLUGINS_DATA_KEY } from "../../plugin/hooks.ts";
import { hostEnv } from "../../common/host-env.ts";
import { PREWARM_DATA_KEY } from "../../common/worker-utils.ts";
import type { EnvRunnerData, EnvRunnerPluginOption } from "../../common/base-runner.ts";

export type { EnvRunnerData };

let _defaultEntry: string;

// Workers inherit `--input-type`, which Node rejects for a file entry point but
// not for a dynamic import.
const _evalEntry = process.execArgv.some(
  (arg) => arg === "--input-type" || arg.startsWith("--input-type="),
);

type RunnerWorker = Worker & { _exitCode?: number };

function spawnWorker(workerEntry: string, workerData: unknown, transferList?: any[]): RunnerWorker {
  // Rethrown as an uncaught exception whatever `--unhandled-rejections` is.
  const source = _evalEntry
    ? `import(${JSON.stringify(pathToFileURL(workerEntry).href)}).catch((error) => queueMicrotask(() => { throw error; }))`
    : workerEntry;
  return new Worker(source, { eval: _evalEntry, env: hostEnv(), workerData, transferList });
}

// One pre-started built-in worker (`prewarm` option), shared by all runners.
let _spare: RunnerWorker | undefined;
// Built-in worker runners started in this process: from the second on, the
// process reloads, and a ready runner starts a spare by default.
let _started = 0;

function prewarmWorker(workerEntry: string) {
  if (_spare) {
    return;
  }
  const worker = spawnWorker(workerEntry, { [PREWARM_DATA_KEY]: true });
  // An idle spare must not keep the host alive.
  worker.unref();
  const drop = () => {
    if (_spare === worker) {
      _spare = undefined;
    }
  };
  worker.once("exit", drop);
  // A spare that fails to start is dropped; the next runner spawns its own.
  worker.once("error", drop);
  _spare = worker;
}

function takeSpare(): RunnerWorker | undefined {
  const worker = _spare;
  _spare = undefined;
  // `threadId` is -1 once the thread exited (before the `exit` event).
  if (!worker || worker.threadId === -1) {
    return;
  }
  worker.removeAllListeners();
  worker.ref();
  return worker;
}

export class NodeWorkerEnvRunner extends BaseEnvRunner {
  #worker?: RunnerWorker;
  #prewarm?: boolean;

  constructor(opts: {
    name: string;
    workerEntry?: string;
    hooks?: WorkerHooks;
    data?: EnvRunnerData;
    /** Host-side transform plugins (see `EnvRunnerPluginOption`). */
    plugins?: EnvRunnerPluginOption[];
    /** Serve on this public address from the worker (see `ListenOptions`). */
    listen?: ListenOptions;
    /**
     * Once ready, start the worker of the next runner: it loads its
     * dependencies (srvx, crossws, env-runner) ahead of time and only imports
     * the entry when that runner starts. Built-in worker (no `workerEntry`) only.
     *
     * Default: once the process has started a second runner (it reloads),
     * except with `listen`. `true`: from the first runner on. `false`: never.
     */
    prewarm?: boolean;
  }) {
    super({
      ...opts,
      // Resolved lazily: an explicit `workerEntry` must not depend on the default resolving
      workerEntry:
        opts.workerEntry ||
        (_defaultEntry ||= fileURLToPath(
          import.meta.resolve("env-runner/runners/node-worker/worker"),
        )),
    });
    this.#prewarm = opts.prewarm;
    // Resolve factory-valued `data.virtual` sources before spawning, since
    // functions can't be passed via `workerData`. Stays synchronous otherwise.
    this._initWithVirtualData(() => this.#initWorker());
  }

  sendMessage(message: unknown) {
    if (!this.#worker) {
      throw new Error("Worker thread should be initialized before sending messages.");
    }
    this.#worker.postMessage(message);
  }

  // #region Protected methods

  protected _hasRuntime() {
    return Boolean(this.#worker);
  }

  protected _runtimeType() {
    return "worker";
  }

  protected async _closeRuntime() {
    if (!this.#worker) {
      return;
    }
    this.#worker.removeAllListeners();
    await this.#worker.terminate().catch((error) => {
      console.error(error);
    });
    this.#worker = undefined;
  }

  // #endregion

  // #region Private methods

  #shouldPrewarm() {
    return this.#prewarm ?? (_started > 1 && !this._listen);
  }

  #initWorker() {
    if (!existsSync(this._workerEntry)) {
      this.close(`worker entry not found in "${this._workerEntry}".`);
      return;
    }

    const plugins = this._pluginWorkerData("port");
    const port = plugins[PLUGINS_DATA_KEY]?.port;
    const data = {
      name: this._name,
      ...this._data,
      ...plugins,
      ...this._serverWorkerData(),
    };
    const transferList = port ? [port] : undefined;
    const builtin = this._workerEntry === _defaultEntry;
    if (builtin) {
      _started++;
    }
    // A pre-started worker queues the data until it has loaded its dependencies.
    const spare = builtin ? takeSpare() : undefined;
    spare?.postMessage({ event: "init-data", data, env: hostEnv() }, transferList);
    const worker = spare || spawnWorker(this._workerEntry, data, transferList);

    worker.once("exit", (code) => {
      worker._exitCode = code;
      this.close(`worker exited with code ${code}`);
    });

    worker.once("error", (error) => {
      console.error(`Worker error:`, error);
      this.close(error);
    });

    worker.on("message", (message) => {
      this._handleMessage(message);
      if (message?.address && builtin && this.#shouldPrewarm()) {
        // After the requests waiting for this runner went out.
        setImmediate(() => prewarmWorker(this._workerEntry));
      }
    });

    this.#worker = worker;
  }

  // #endregion
}
