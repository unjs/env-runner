# Changelog


## v0.3.15

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.14...v0.3.15)

### 🩹 Fixes

- Allow worker response headers over 16 KiB ([#125](https://github.com/unjs/env-runner/pull/125))

### ❤️ Contributors

- DOR ([@dor-sr](https://github.com/dor-sr))

## v0.3.14

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.13...v0.3.14)

### 🚀 Enhancements

- `listen.entryOptions` to fall back to the entry's listener options ([#124](https://github.com/unjs/env-runner/pull/124))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.13

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.12...v0.3.13)

### 🚀 Enhancements

- Public `proxyHeaders()` on runners and `RunnerManager` ([#120](https://github.com/unjs/env-runner/pull/120))
- `listen.hostname: true` for all interfaces, ignoring `HOST` ([#122](https://github.com/unjs/env-runner/pull/122))
- **node-worker:** `prewarm` option to pre-start the next worker ([#123](https://github.com/unjs/env-runner/pull/123))

### 🩹 Fixes

- Resume `fetch()` when the worker reports its address ([#109](https://github.com/unjs/env-runner/pull/109))
- **vite:** Skip `server.fs` checks on the hot channel ([#112](https://github.com/unjs/env-runner/pull/112))
- **miniflare:** Load `require()` of a `.json` file as a JSON module ([#111](https://github.com/unjs/env-runner/pull/111))
- **miniflare:** Only answer the runner on the wrapper's IPC path ([#121](https://github.com/unjs/env-runner/pull/121))
- Proxy unix socket workers with Bun's native fetch on Bun ([#101](https://github.com/unjs/env-runner/pull/101))

### 🏡 Chore

- Update dependencies ([c0d9e98](https://github.com/unjs/env-runner/commit/c0d9e98))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))
- Pi0x <x@pi0.io>
- Max <maximogarciamtnez@gmail.com>
- KinfeMichael Tariku ([@Kinfe123](https://github.com/Kinfe123))

## v0.3.12

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.11...v0.3.12)

### 🚀 Enhancements

- Workers only answer their runner ([#116](https://github.com/unjs/env-runner/pull/116))

### 🩹 Fixes

- **node-worker:** Load the worker entry with a dynamic import when the host has `--input-type` ([#115](https://github.com/unjs/env-runner/pull/115))
- **miniflare:** Keep dev workers on the legacy module registry ([#114](https://github.com/unjs/env-runner/pull/114))
- Pass the client IP to worker servers as `request.ip` ([#117](https://github.com/unjs/env-runner/pull/117))
- Disable the worker's Node keep-alive timeout behind the runner proxy ([#118](https://github.com/unjs/env-runner/pull/118))
- **miniflare:** Keep IPC messages alive with `waitUntil` and pin miniflare for tests ([#119](https://github.com/unjs/env-runner/pull/119))

### ❤️ Contributors

- Pi0x <x@pi0.io>
- Christoph Nakazawa <xnakazawa@pm.me>
- Daniel Roe ([@danielroe](https://github.com/danielroe))

## v0.3.11

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.10...v0.3.11)

### 🩹 Fixes

- Resolve default worker entry only when `workerEntry` is not passed ([44a0887](https://github.com/unjs/env-runner/commit/44a0887))
- Include close cause in `waitForReady()` rejection message ([850a5ef](https://github.com/unjs/env-runner/commit/850a5ef))
- **manager:** Include the active runner's close cause in `waitForReady()` rejections ([b12538e](https://github.com/unjs/env-runner/commit/b12538e))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.3.10

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.9...v0.3.10)

### 🩹 Fixes

- **miniflare:** Serve disk CommonJS as `commonJsModule` with reexported named exports ([8e6cd83](https://github.com/unjs/env-runner/commit/8e6cd83))
- **miniflare:** Report workerd direct socket as address for Bun/Deno WebSocket bridging ([9c24b45](https://github.com/unjs/env-runner/commit/9c24b45))

### ❤️ Contributors

- Pooya Parsa <pooya@pi0.io>

## v0.3.9

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.8...v0.3.9)

### 🩹 Fixes

- **miniflare:** Resolve extensionless and directory relative `require()` ([#96](https://github.com/unjs/env-runner/pull/96))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.8

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.7...v0.3.8)

### 🚀 Enhancements

- **manager:** Drained reload (`reload(runner, { drain })`) ([#92](https://github.com/unjs/env-runner/pull/92))

### 🩹 Fixes

- **bun:** Disable Bun's idle timeout behind the runner proxy ([#89](https://github.com/unjs/env-runner/pull/89))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.7

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.6...v0.3.7)

### 🚀 Enhancements

- **miniflare:** `crossws` option for crossws Cloudflare options ([#88](https://github.com/unjs/env-runner/pull/88))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.6

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.5...v0.3.6)

### 🚀 Enhancements

- **self:** Support `listen` option ([0a32290](https://github.com/unjs/env-runner/commit/0a32290))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.3.5

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.4...v0.3.5)

### 🚀 Enhancements

- `listen` runner option and graceful `shutdown()` ([#80](https://github.com/unjs/env-runner/pull/80))
- **self:** Support virtual modules and synchronous plugins ([#81](https://github.com/unjs/env-runner/pull/81))

### 🩹 Fixes

- **miniflare:** Handle entry `websocket` with crossws's server plugin ([dce574a](https://github.com/unjs/env-runner/commit/dce574a))
- **miniflare:** Fall back to bare `crossws/server` when unresolvable ([162f2ea](https://github.com/unjs/env-runner/commit/162f2ea))

### ❤️ Contributors

- Pi0x <x@pi0.io>
- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.3.4

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.3...v0.3.4)

### 🚀 Enhancements

- **miniflare:** Lazy worker export stubs ([#72](https://github.com/unjs/env-runner/pull/72))

### 📦 Build

- Reduce dist/install size ([9b39f20](https://github.com/unjs/env-runner/commit/9b39f20))

### 🏡 Chore

- Update deps ([02edcb5](https://github.com/unjs/env-runner/commit/02edcb5))
- Update lockfile ([75b8734](https://github.com/unjs/env-runner/commit/75b8734))

### 🤖 CI

- Set up pr preview package ([#71](https://github.com/unjs/env-runner/pull/71))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))
- Rihan Arfan ([@RihanArfan](https://github.com/RihanArfan))

## v0.3.3

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.2...v0.3.3)

### 🩹 Fixes

- **miniflare:** Resolve conditional exports and `require()` from CommonJS packages ([#68](https://github.com/unjs/env-runner/pull/68))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.2

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.0...v0.3.2)

### 🚀 Enhancements

- Runner plugins ([#65](https://github.com/unjs/env-runner/pull/65))

### 🏡 Chore

- **release:** V0.3.1 ([070316a](https://github.com/unjs/env-runner/commit/070316a))

### ❤️ Contributors

- Pooya Parsa <pooya@pi0.io>
- Pi0x <x@pi0.io>

## v0.3.1

[compare changes](https://github.com/unjs/env-runner/compare/v0.3.0...v0.3.1)

### 🚀 Enhancements

- Runner plugins ([#65](https://github.com/unjs/env-runner/pull/65))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.3.0

[compare changes](https://github.com/unjs/env-runner/compare/v0.2.3...v0.3.0)

### 🚀 Enhancements

- **miniflare:** Support a module specifier for `exports` ([#60](https://github.com/unjs/env-runner/pull/60))
- ⚠️  Virtual modules improvements ([#61](https://github.com/unjs/env-runner/pull/61))

### 🩹 Fixes

- **miniflare:** Return worker redirects instead of following them ([d01fca7](https://github.com/unjs/env-runner/commit/d01fca7))
- **miniflare:** Keep IPC env across requests ([358bff6](https://github.com/unjs/env-runner/commit/358bff6))
- **miniflare:** Support miniflare v5 ([0838ef3](https://github.com/unjs/env-runner/commit/0838ef3))

### 🏡 Chore

- Update deps ([6d01008](https://github.com/unjs/env-runner/commit/6d01008))

#### ⚠️ Breaking Changes

- ⚠️  Virtual modules improvements ([#61](https://github.com/unjs/env-runner/pull/61))

### ❤️ Contributors

- Pi0x <x@pi0.io>
- Rihan Arfan ([@RihanArfan](https://github.com/RihanArfan))
- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.2.3

[compare changes](https://github.com/unjs/env-runner/compare/v0.2.2...v0.2.3)

### 🚀 Enhancements

- **miniflare:** Simplify wrangler config integrations ([ae61b10](https://github.com/unjs/env-runner/commit/ae61b10))
- **miniflare:** Default persist root for `wrangler: true` and inline configs ([1a94350](https://github.com/unjs/env-runner/commit/1a94350))

### 🩹 Fixes

- **miniflare:** Isolate inline wrangler config env and warn on dropped options ([fcf37ec](https://github.com/unjs/env-runner/commit/fcf37ec))
- **miniflare:** Fix wrangler config loading bugs and gaps ([4d3cf91](https://github.com/unjs/env-runner/commit/4d3cf91))
- **vercel:** Inject x-vercel-deployment-url for requests before runner is ready ([94066a6](https://github.com/unjs/env-runner/commit/94066a6))
- **deno-process:** Use node ipc channel ([1550d5e](https://github.com/unjs/env-runner/commit/1550d5e))
- **miniflare:** Align minimal wrangler reader with wrangler ([bc62267](https://github.com/unjs/env-runner/commit/bc62267))

### 🏡 Chore

- Compact agents docs ([e97c1ee](https://github.com/unjs/env-runner/commit/e97c1ee))
- Compact comments ([05acde4](https://github.com/unjs/env-runner/commit/05acde4))
- Update lockfile ([78b2491](https://github.com/unjs/env-runner/commit/78b2491))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.2.2

[compare changes](https://github.com/unjs/env-runner/compare/v0.2.1...v0.2.2)

### 🚀 Enhancements

- Forward srvx server options from `AppEntry` ([#49](https://github.com/unjs/env-runner/pull/49))
- **miniflare:** Add cloudflare runtime context to requests ([b2da5b9](https://github.com/unjs/env-runner/commit/b2da5b9))

### 🩹 Fixes

- **miniflare:** Preserve Request inputs when dispatching fetch ([#47](https://github.com/unjs/env-runner/pull/47))

### 🏡 Chore

- Update release script ([9fd44a8](https://github.com/unjs/env-runner/commit/9fd44a8))
- Update deps ([69f17c2](https://github.com/unjs/env-runner/commit/69f17c2))
- Update es-module-lexer ([809c29c](https://github.com/unjs/env-runner/commit/809c29c))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))
- Ben Snyder <ben@snyder.tech>

## v0.2.1

[compare changes](https://github.com/unjs/env-runner/compare/v0.2.0...v0.2.1)

### 🚀 Enhancements

- Propagate host terminal capabilities to workers ([1c4c7f6](https://github.com/unjs/env-runner/commit/1c4c7f6))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.2.0

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.16...v0.2.0)

### 🚀 Enhancements

- ⚠️  Require explicit runtime deps ([dbc9cbb](https://github.com/unjs/env-runner/commit/dbc9cbb))

### 🏡 Chore

- Update deps ([7fef0a6](https://github.com/unjs/env-runner/commit/7fef0a6))

#### ⚠️ Breaking Changes

- ⚠️  Require explicit runtime deps ([dbc9cbb](https://github.com/unjs/env-runner/commit/dbc9cbb))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.16

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.15...v0.1.16)

### 🚀 Enhancements

- Runtime-native WebSocket upgrade proxying ([#33](https://github.com/unjs/env-runner/pull/33))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.1.15

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.14...v0.1.15)

### 🩹 Fixes

- **virtual:** Serve Deno virtual modules as plain ESM format ([c5bfcd3](https://github.com/unjs/env-runner/commit/c5bfcd3))
- **node-worker,node-process:** Use native crossws adapter on bun/deno ([d8ce2be](https://github.com/unjs/env-runner/commit/d8ce2be))

### 🏡 Chore

- **release:** V0.1.14 ([2d7d17e](https://github.com/unjs/env-runner/commit/2d7d17e))
- Split agent docs ([4079f03](https://github.com/unjs/env-runner/commit/4079f03))
- Update deps ([a11bf03](https://github.com/unjs/env-runner/commit/a11bf03))

### ✅ Tests

- **wrangler:** Mock a local indirection to force the fallback reader ([1f09e18](https://github.com/unjs/env-runner/commit/1f09e18))
- Raise timeouts for runtime cold starts ([283bdae](https://github.com/unjs/env-runner/commit/283bdae))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.14

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.13...v0.1.14)

### 🚀 Enhancements

- **miniflare:** Support optionally loading wrangler config ([#28](https://github.com/unjs/env-runner/pull/28))

### ❤️ Contributors

- Pi0x <x@pi0.io>

## v0.1.13

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.12...v0.1.13)

### 🩹 Fixes

- **upgrade:** Handle rejected websocket upgrades without crashing ([0558ae0](https://github.com/unjs/env-runner/commit/0558ae0))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.12

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.11...v0.1.12)

### 🩹 Fixes

- **virtual:** Resolve bare/relative imports from virtual modules against cwd ([4f28877](https://github.com/unjs/env-runner/commit/4f28877))

### 📦 Build

- Better chunk names ([bab0d09](https://github.com/unjs/env-runner/commit/bab0d09))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.11

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.10...v0.1.11)

### 🚀 Enhancements

- **server:** Support `reload()` without arguments to create a fresh runner ([322e5e4](https://github.com/unjs/env-runner/commit/322e5e4))
- `invalidateModule` for virtuals ([00d99a6](https://github.com/unjs/env-runner/commit/00d99a6))
- Support relative fetch ([b69598f](https://github.com/unjs/env-runner/commit/b69598f))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.10

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.9...v0.1.10)

### 🚀 Enhancements

- Virtual imports ([#26](https://github.com/unjs/env-runner/pull/26))
- Default env server runner to `node-worker` ([4744002](https://github.com/unjs/env-runner/commit/4744002))
- Implement async disposable ([1ec6f29](https://github.com/unjs/env-runner/commit/1ec6f29))
- **server:** Auto start on first fetch ([bf37885](https://github.com/unjs/env-runner/commit/bf37885))

### 🩹 Fixes

- **node-process, bun-process:** Exit worker on IPC disconnect to avoid orphans ([#24](https://github.com/unjs/env-runner/pull/24))
- **node-process, bun-process:** Register disconnect handler before entry import ([838b252](https://github.com/unjs/env-runner/commit/838b252))
- Forward child stdio for process runners ([#25](https://github.com/unjs/env-runner/pull/25))

### 🏡 Chore

- Update deps ([af647ed](https://github.com/unjs/env-runner/commit/af647ed))

### ✅ Tests

- Fake oidc token ([3e9fac7](https://github.com/unjs/env-runner/commit/3e9fac7))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))
- Pi0x <x@pi0.io>
- Ou ([@ourongxing](https://github.com/ourongxing))
- Saba Tchikhinashvili ([@saba-ch](https://github.com/saba-ch))

## v0.1.9

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.8...v0.1.9)

### 💅 Refactors

- Simplify vercel oidc token warns ([02a87a5](https://github.com/unjs/env-runner/commit/02a87a5))

### ❤️ Contributors

- Pooya Parsa <x@pi0.io>

## v0.1.8

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.7...v0.1.8)

### 🚀 Enhancements

- **vercel:** Add env vars, `x-vercel-id` header, and response headers ([caa3625](https://github.com/unjs/env-runner/commit/caa3625))
- **vercel:** Vercel queues ([#16](https://github.com/unjs/env-runner/pull/16))
- **vercel:** Prompt to update oidc token if unset/expired ([#15](https://github.com/unjs/env-runner/pull/15))

### 🏡 Chore

- Update deps ([4b5d42f](https://github.com/unjs/env-runner/commit/4b5d42f))
- Update deps ([faf2f21](https://github.com/unjs/env-runner/commit/faf2f21))

### ❤️ Contributors

- Rihan Arfan ([@RihanArfan](https://github.com/RihanArfan))
- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.7

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.6...v0.1.7)

### 🚀 Enhancements

- Support custom export conditions ([#5](https://github.com/unjs/env-runner/pull/5))
- **vercel:** Add vercel runner ([#3](https://github.com/unjs/env-runner/pull/3))
- Netlify runner ([7e47106](https://github.com/unjs/env-runner/commit/7e47106))
- **vercel:** Shim full `@vercel/request-context` for `@vercel/functions` compat ([cb9a358](https://github.com/unjs/env-runner/commit/cb9a358))

### 🩹 Fixes

- **miniflare:** Pass through cloudflare:* imports to workerd ([#6](https://github.com/unjs/env-runner/pull/6))
- **deno:** Use stdin/stdout IPC and prevent `deno.lock` creation ([1df4340](https://github.com/unjs/env-runner/commit/1df4340))

### 📖 Documentation

- Add vercel runner to AGENTS.md ([586bf30](https://github.com/unjs/env-runner/commit/586bf30))

### 🏡 Chore

- Update deps ([6583926](https://github.com/unjs/env-runner/commit/6583926))
- Apply automated updates ([ee3dd7c](https://github.com/unjs/env-runner/commit/ee3dd7c))

### ✅ Tests

- Add rpc() method coverage across all runners ([#4](https://github.com/unjs/env-runner/pull/4))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))
- Rihan Arfan ([@RihanArfan](https://github.com/RihanArfan))
- Ori ([@oritwoen](https://github.com/oritwoen))

## v0.1.6

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.5...v0.1.6)

### 🚀 Enhancements

- **manager:** Replace callback properties with multi-listener event pattern ([76d8cda](https://github.com/unjs/env-runner/commit/76d8cda))

### 💅 Refactors

- Remove graceful shutdowns ([6e969b1](https://github.com/unjs/env-runner/commit/6e969b1))

### 🏡 Chore

- Update lock ([5c5ae67](https://github.com/unjs/env-runner/commit/5c5ae67))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.5

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.4...v0.1.5)

### 🩹 Fixes

- **miniflare:** Serve CJS modules with an ESM shim wrapper ([18acd21](https://github.com/unjs/env-runner/commit/18acd21))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.4

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.3...v0.1.4)

### 🩹 Fixes

- Windows imports ([e41f7af](https://github.com/unjs/env-runner/commit/e41f7af))
- Import fresh on module reload ([bb997d0](https://github.com/unjs/env-runner/commit/bb997d0))

### 🤖 CI

- Windows and macos tests ([2c925bb](https://github.com/unjs/env-runner/commit/2c925bb))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.3

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.2...v0.1.3)

### 🚀 Enhancements

- Worker upgrade support ([ddbd543](https://github.com/unjs/env-runner/commit/ddbd543))
- Crossws support ([d8252c3](https://github.com/unjs/env-runner/commit/d8252c3))
- Support crossws for miniflare ([851bb31](https://github.com/unjs/env-runner/commit/851bb31))

### 🩹 Fixes

- **cf:** Use service binding ipc ([5f71e71](https://github.com/unjs/env-runner/commit/5f71e71))

### 🏡 Chore

- **release:** V0.1.2 ([666978e](https://github.com/unjs/env-runner/commit/666978e))
- Apply automated updates ([7a0a675](https://github.com/unjs/env-runner/commit/7a0a675))

### ❤️ Contributors

- Pooya Parsa <pooya@pi0.io>

## v0.1.2

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.1...v0.1.2)

### 🚀 Enhancements

- Vite env api compat ([94ab889](https://github.com/unjs/env-runner/commit/94ab889))
- `runner.reloadModule` ([1faeb7d](https://github.com/unjs/env-runner/commit/1faeb7d))
- **miniflare:** Support transformRequest ([acf16ae](https://github.com/unjs/env-runner/commit/acf16ae))
- Miniflare improvements ([0d1064c](https://github.com/unjs/env-runner/commit/0d1064c))
- Worker upgrade support ([ddbd543](https://github.com/unjs/env-runner/commit/ddbd543))

### 🩹 Fixes

- **miniflare:** Use temp dir ([5d44bec](https://github.com/unjs/env-runner/commit/5d44bec))
- **miniflare:** Resolve wrapper imports relative to entry ([d1efa65](https://github.com/unjs/env-runner/commit/d1efa65))
- **miniflare:** Handle `file://` ([493071f](https://github.com/unjs/env-runner/commit/493071f))
- **miniflare:** Standard response ([f3acb23](https://github.com/unjs/env-runner/commit/f3acb23))

### 💅 Refactors

- Improve miniflare runner ([de0934d](https://github.com/unjs/env-runner/commit/de0934d))
- **miniflare:** Use ws pair for rpc ([0a4009b](https://github.com/unjs/env-runner/commit/0a4009b))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

## v0.1.1

[compare changes](https://github.com/unjs/env-runner/compare/v0.1.0...v0.1.1)

### 🩹 Fixes

- **bun, deno:** Spawning issues ([f6ade77](https://github.com/unjs/env-runner/commit/f6ade77))

### 💅 Refactors

- **miniflare:** Default compat date to latest ([9996f87](https://github.com/unjs/env-runner/commit/9996f87))

### ❤️ Contributors

- Pooya Parsa ([@pi0](https://github.com/pi0))

