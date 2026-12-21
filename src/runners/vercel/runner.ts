import type { WorkerHooks } from "../../types.ts";

import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

import { requestIP } from "../../common/client-ip.ts";
import type { EnvRunnerData, EnvRunnerPluginOption } from "../../common/base-runner.ts";
import { NodeWorkerEnvRunner } from "../node-worker/runner.ts";
import { warnIfVercelOidcTokenInvalid } from "./oidc.ts";

export type { EnvRunnerData };

let _defaultEntry: string;

// Stable per-instance pod ID (5-char base32), matches vercel dev behavior
const _podId = Math.random().toString(32).slice(-5);

function generateVercelId(): string {
  const timestamp = Date.now().toString(36);
  const random = randomBytes(6).toString("hex");
  return `dev1::${_podId}-${timestamp}-${random}`;
}

export class VercelEnvRunner extends NodeWorkerEnvRunner {
  constructor(opts: {
    name: string;
    workerEntry?: string;
    hooks?: WorkerHooks;
    data?: EnvRunnerData;
    /** Host-side transform plugins (see `EnvRunnerPluginOption`). */
    plugins?: EnvRunnerPluginOption[];
  }) {
    super({
      ...opts,
      // Resolved lazily: an explicit `workerEntry` must not depend on the default resolving
      workerEntry:
        opts.workerEntry ||
        (_defaultEntry ||= fileURLToPath(import.meta.resolve("env-runner/runners/vercel/worker"))),
    });
    warnIfVercelOidcTokenInvalid();
  }

  override async fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    // A relative input only gets a placeholder origin: no deployment URL then.
    const relative = typeof input === "string" && !URL.canParse(input);
    input = this._resolveFetchInput(input);
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);

    const requestId = generateVercelId();

    // The origin the request reached (e.g. the dev server), like the public
    // deployment URL on Vercel. Not the worker's address: the worker only
    // answers its runner, so the app's own requests there would get a 403.
    if (!relative && !headers.has("x-vercel-deployment-url")) {
      try {
        const { origin } = new URL(input instanceof Request ? input.url : input.toString());
        if (origin !== "null") {
          headers.set("x-vercel-deployment-url", origin);
        }
      } catch {
        // Unparsable URL: no deployment URL
      }
    }

    if (!headers.has("x-vercel-id")) {
      headers.set("x-vercel-id", requestId);
    }

    const clientIp =
      headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      headers.get("x-real-ip") ||
      requestIP(input) ||
      "127.0.0.1";

    if (!headers.has("x-vercel-forwarded-for")) {
      headers.set("x-vercel-forwarded-for", clientIp);
    }
    if (!headers.has("x-forwarded-for")) {
      headers.set("x-forwarded-for", clientIp);
    }
    if (!headers.has("x-real-ip")) {
      headers.set("x-real-ip", clientIp);
    }

    try {
      const url = new URL(input instanceof Request ? input.url : input.toString());
      if (!headers.has("x-forwarded-proto")) {
        headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
      }
      if (!headers.has("x-forwarded-host")) {
        headers.set("x-forwarded-host", headers.get("host") || url.host);
      }
    } catch {
      // URL parsing failed, skip proto/host headers
    }

    const res = await super.fetch(input, { ...init, headers });

    // Inject Vercel response headers
    const resHeaders = new Headers(res.headers);
    if (!resHeaders.has("server")) {
      resHeaders.set("server", "Vercel");
    }
    if (!resHeaders.has("x-vercel-id")) {
      resHeaders.set("x-vercel-id", requestId);
    }
    if (!resHeaders.has("x-vercel-cache")) {
      resHeaders.set("x-vercel-cache", "MISS");
    }

    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: resHeaders,
    });
  }

  protected override _runtimeType() {
    return "vercel";
  }
}
