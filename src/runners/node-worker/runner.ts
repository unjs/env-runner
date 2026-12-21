import type { ListenOptions, WorkerHooks } from "../../types.ts";

import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import { BaseEnvRunner } from "../../common/base-runner.ts";
import { PLUGINS_DATA_KEY } from "../../plugin/hooks.ts";
import { hostEnv } from "../../common/host-env.ts";
import type { EnvRunnerData, EnvRunnerPluginOption } from "../../common/base-runner.ts";

export type { EnvRunnerData };

let _defaultEntry: string;

// Workers inherit `--input-type`, which Node rejects for a file entry point but
// not for a dynamic import.
const _evalEntry = process.execArgv.some(
  (arg) => arg === "--input-type" || arg.startsWith("--input-type="),
);

export class NodeWorkerEnvRunner extends BaseEnvRunner {
  #worker?: Worker & { _exitCode?: number };

  constructor(opts: {
    name: string;
    workerEntry?: string;
    hooks?: WorkerHooks;
    data?: EnvRunnerData;
    /** Host-side transform plugins (see `EnvRunnerPluginOption`). */
    plugins?: EnvRunnerPluginOption[];
    /** Serve on this public address from the worker (see `ListenOptions`). */
    listen?: ListenOptions;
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

  #initWorker() {
    if (!existsSync(this._workerEntry)) {
      this.close(`worker entry not found in "${this._workerEntry}".`);
      return;
    }

    const plugins = this._pluginWorkerData("port");
    const port = plugins[PLUGINS_DATA_KEY]?.port;
    // Rethrown as an uncaught exception whatever `--unhandled-rejections` is.
    const source = _evalEntry
      ? `import(${JSON.stringify(pathToFileURL(this._workerEntry).href)}).catch((error) => queueMicrotask(() => { throw error; }))`
      : this._workerEntry;
    const worker = new Worker(source, {
      eval: _evalEntry,
      env: hostEnv(),
      workerData: {
        name: this._name,
        ...this._data,
        ...plugins,
        ...this._listenWorkerData(),
      },
      transferList: port ? [port] : undefined,
    }) as Worker & { _exitCode?: number };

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
    });

    this.#worker = worker;
  }

  // #endregion
}
