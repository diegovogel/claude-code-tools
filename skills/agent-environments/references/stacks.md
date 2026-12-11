# Adapting agent-env.sh to a project

The engine in `assets/agent-env.sh` is stack-agnostic and never edited per
project. Adapting to a project means writing its **config**,
`~/.claude/agent-environments/<project>/project.sh`: a CONFIG block and eight
`project_*` hooks, which the engine sources at startup (start from
`assets/project.example.sh`). This file is the detail behind each; read the
section you need. For a complete filled-in example beyond the Node one in the
example config, see [`laravel.md`](laravel.md) (Laravel/PHP, but the same shape
fits any stack).

## Contents
- [The adaptation surface (where the line is)](#the-adaptation-surface)
- [Dependencies: what to CoW-clone](#dependencies)
- [Ports and the config file](#ports-and-the-config-file)
- [The dev/serve command](#the-devserve-command)
- [Stateful services (DB, cache, queue, search)](#stateful-services)
- [Fixed-address takeover QA](#fixed-address-takeover-qa)
- [Native macOS apps (Xcode): notes, not a supported flow yet](#native-macos-apps-xcode-notes-not-a-supported-flow-yet); iOS/iPadOS apps are supported (a simulator per env)
- [The in-env guard](#the-in-env-guard)
- [OS / copy-on-write notes](#os--copy-on-write-notes)
- [Gotchas that bite](#gotchas-that-bite)

## The adaptation surface

Everything that varies per project lives in exactly these nine places. This is
the line: the skill provides the machinery; you supply these.

| Knob | Where in `project.sh` | How to figure it out |
|---|---|---|
| Dependency dirs to clone | `project_seed_env_files` | What does a fresh checkout install that's slow/large? (`node_modules`, `vendor`, `.venv`, `target`) |
| Lockfile reconcile | `project_seed_env_files` | The "install from lockfile" command (`npm ci`, `composer install`, `uv sync`) |
| Dependency reconcile on pull | `project_sync_deps` + `LOCKFILES` | The install command to re-run when a pull changes a lockfile, and which lockfiles to watch. Keep it idempotent (see [Dependencies](#dependencies)) |
| Local artifacts to seed | `project_seed_env_files` | Dev certs, fixtures the app reads but git ignores, and git-ignored package-manager credentials (Composer `auth.json`, npm `.npmrc`) that private-registry installs need |
| Port count + config keys | `PORTS_PER_ENV`, `project_env_port_lines` | How many ports does the dev stack bind? What config keys name them? |
| Dev/serve launch | `project_start_servers`, `project_health_urls` | How do you start the app for local dev, and what URL means "up"? |
| Stateful services (create) | `project_after_provision` | Does each env need its own DB / queue / cache to not corrupt the others? |
| Stateful teardown | `project_pre_destroy` | What per-env state outlives the worktree and must be removed (a MySQL schema, a cache namespace)? |
| Fixed-address QA | `project_main_ports` | Is there an external integration pinned to specific ports/URLs? |

Plus the CONFIG scalars: `PORT_BASE` and `PORTS_PER_ENV` are required (no
default, a deliberate per-project decision); `PORT_STRIDE`, `MAIN_DEV_CMD`,
`LOCKFILES`, `CANONICAL_BRANCH_PREFIX` and `WORKTREES_SUBDIR` have engine
defaults. Of the hooks, `project_seed_env_files`, `project_env_port_lines` and
`project_start_servers` are required; the other five default to no-ops, so a
config states only what it needs, and the engine lists whatever required piece
is missing before it runs anything.

`project_env_port_lines`, `project_after_provision`, and `project_pre_destroy`
each receive the env **name** and **slot** as leading args, use them for anything
that must be unique per env (a `<base>_<name>` database, a per-env key prefix).

## Dependencies

The whole speed win is CoW-cloning the dependency tree instead of reinstalling.
`clone_dir` (in the engine) already handles the OS split; you just name the dirs.

- **Node**: `node_modules`. Reconcile with `npm ci` (fresh) / `npm install` (branch changed deps). Worked example: `assets/project.example.sh`. **Monorepos** (pnpm/yarn/npm workspaces) keep a `node_modules` at the root **and** one per workspace package: clone them all (a real pnpm-workspace setup needed all 7). The internal links pnpm/yarn create are relative, so they resolve inside the env once every `node_modules` is cloned; clone only the root and the per-package symlinks dangle.
- **PHP/Laravel**: `vendor` (Composer) **and** usually `node_modules` (Vite/Mix assets). Reconcile with `composer install` and `npm ci`.
- **Python**: `.venv` (or wherever the venv lives). Reconcile with `uv sync` / `pip install -r requirements.txt`. A CoW-cloned venv keeps the *source* checkout's absolute paths, which bites in two non-obvious ways beyond activation scripts / `pyvenv.cfg`:
  - **Editable installs (`pip install -e`) keep pointing at the source tree.** The `.pth`/finder the editable install wrote holds an absolute path to the *main* checkout's package dir, so `import yourpkg` in the env silently resolves to main's code — no error, just broken isolation (the env's tests pass against code you never changed). Re-run `pip install -e .` in `project_after_provision` to repoint it at the env (also picks up deps the branch added). Confirmed live: after the repoint, the package imported from the worktree, not the main checkout.
  - **Console-script shebangs point at the source venv's python.** `bin/pip`, `bin/pytest`, … are scripts whose `#!` line is the absolute path to the venv's python *at creation time* (the main checkout), so running `env/.venv/bin/pip` execs main's interpreter and installs into main's venv. Always invoke tools as `.venv/bin/python -m pip` / `-m pytest`: `bin/python` is a symlink whose prefix resolves from its own location, so it picks the env's venv. (If activation still misbehaves, recreate the venv per env.)
- **Rust**: `target` is large and CoW-clones well; deps are global in `~/.cargo` so often nothing to clone but `target` for warm incremental builds.

Reconcile against the **env branch's own lockfile**, not main's, a branch that
changed dependencies must get them. The example does this with a `cmp` of the
lockfile then a conditional install.

**Give `package.json` a `name` at setup (any stack with npm, Laravel included).**
Without one, the first `npm install`/`npm update` in an env rewrites the root
`name` in `package-lock.json` to the worktree directory name. A commit then
carries that into main. Check this during setup, and add `"name": "<repo>"` if it
is missing; the lock mirrors it into its root package entry on the next install.
Detail under [Gotchas](#gotchas-that-bite).

### Keeping the main checkout in sync after a pull (`project_sync_deps`)

`project_seed_env_files` keeps *envs* in sync, but the **main checkout** drifts
too: an env's PR that adds a package merges `package.json` + the lockfile into
main, yet nobody runs the install there, so the next build fails on a missing
module (or, worse, tests pass against stale deps). `install-hooks` fixes this by
dropping git `post-merge` + `post-rewrite` hooks that, when a pull/merge/rebase
changes a watched lockfile, run `project_sync_deps`. It's **auto-installed,
idempotently and quietly, by `provision`** (and by the WP script's `create`), so
no manual step is required — but you must **commit `.githooks/`** so worktrees
and collaborators inherit it (it is NOT gitignored; see setup step 6).

Two knobs:
- `LOCKFILES` — space-separated, repo-root-relative lockfiles to watch. Node:
  `"package-lock.json"` (or `pnpm-lock.yaml` / `yarn.lock`). Laravel/PHP:
  `"composer.lock package-lock.json"`. Python: `"poetry.lock"` /
  `"requirements.txt"` / `"uv.lock"`. Rust: `"Cargo.lock"`.
- `project_sync_deps` — the reconcile command(s), run with cwd = repo root, and
  **must be idempotent** (a no-op when already in sync, since it runs on every
  lockfile-changing pull). Prefer the forgiving installer (`npm install`,
  `composer install`, `uv sync`, `poetry install`) over the strict
  lockfile-only one (`npm ci`), which wipes and reinstalls. Multi-tool stacks
  chain: `composer install --no-interaction && npm install`. This is distinct
  from the `project_seed_env_files` reconcile, which targets a *fresh env*; this
  targets *whatever checkout just pulled*.

**Seed git-ignored package-manager credentials, or in-env installs 401.**
Private-registry auth lives in git-ignored files (Composer `auth.json`, npm
`.npmrc` tokens, `~/.netrc`, `pip.conf`, Cargo registry tokens). The worktree
doesn't inherit them, so the moment a branch adds or updates a dep, the reconcile
step's `install`/`require` hits the private registry and fails with a confusing
"must authenticate" / 401 error. Copy these from the main checkout in
`project_seed_env_files`. They're read-only credentials, so copying is safe
(unlike the rotating secret store below). Easy to miss, because a pure CoW clone
with no dependency changes needs no auth — it only bites the first time someone
runs `require`/`install` in an env.

Never CoW-copy a **shared mutable secret store** that two running servers would
fight over (e.g. an OAuth refresh-token file that rotates on use, two servers
refreshing the same token invalidate each other). Let each env acquire its own
on first sign-in. The example deliberately skips `.vp-sessions.json` for this
reason.

## Ports and the config file

Each env reserves `PORTS_PER_ENV` consecutive ports starting at
`PORT_BASE + PORT_STRIDE*slot`. `PORT_STRIDE` must be ≥ `PORTS_PER_ENV` so
adjacent slots can't overlap, and defaults to exactly `PORTS_PER_ENV` (the densest
packing, no wasted ports). Raise it only to reserve headroom for adding ports per
env later, or for round, readable port numbers. The engine refuses to run if
`PORT_STRIDE < PORTS_PER_ENV`.

**`PORT_BASE` is machine-global; pick a distinct one per repo.** The slot registry
keeps ports unique *within* a repo, but localhost ports are a host-wide resource:
if two repos on the same machine both keep the example config's `13000`, their
first envs land on the same port and collide the instant both serve (seen in the
wild: one repo's env wanted a port another repo's env had held for hours). So the
first adaptation step for a new repo is a `PORT_BASE` no other repo on the machine
uses, give each its own band (`13000`, `13100`, `13200`, etc.). At the default
`STRIDE=2` a 100-wide band holds ~50 envs, and because `destroy` frees slots (no
lifetime accumulation) that ceiling is about *concurrent* envs, which you'll never
approach. Probe for a free band:

```bash
for base in 13000 13100 13200 13300 13400 13500 13600 13700 13800 13900; do
  busy=0
  for off in 1 2 3 10 20; do          # sample low + round-stride offsets in the band
    lsof -nP -iTCP:$((base+off)) -sTCP:LISTEN -t >/dev/null 2>&1 && { busy=1; break; }
  done
  (( busy )) || { echo "free band: PORT_BASE=$base"; break; }
done
```

This only sees bands whose ports are *currently* listening (an idle env's reserved
band reads as free), so it prevents the common case; the runtime `serve` check is
the backstop for the rest, it fails loudly and names the cross-repo cause so you
bump `PORT_BASE` and re-provision.

`project_env_port_lines` maps those ports to the keys the dev stack reads. The
mapping is not always 1:1: the worked example writes **two** ports into **three**
keys because the proxy target (`DEV_API_PORT`) is deliberately separate from a
prod-like `API_PORT` that the base `.env` also sets. Whenever a framework reads a
port from two different keys in two modes, give it two keys here so an env can't
accidentally pick up the main checkout's value.

The managed block is written into the config file (`.env` by default) between
markers, preserving everything else. **The config file must be gitignored**, or
provision's edit registers as a dirty worktree and the destroy guard refuses to
clean up. If the project's port config lives in a *tracked* file, write a
gitignored overlay instead (e.g. `.env.local`); the file name is fixed to `.env`
in the engine's `cmd_provision`, so a project that needs another name needs an
engine knob (flag it), not a per-project edit.

## The dev/serve command

`project_start_servers` launches the env's dev processes in the background,
writing one PID file per process into `.agent-env/` (the engine kills every
`.agent-env/*.pid` on stop, so naming is yours). It runs inside a `set -m`
subshell so each `&` job gets its own process group and stop kills whole trees.

`project_health_urls` lists `label|url|timeout_seconds` lines the engine polls
before declaring the env up. The poll is a bare `curl -k -s` (no `-f`): any
HTTP answer counts as up, a 401 from an auth-gated route or a 404 included, and
only a refused connection, a TLS failure or a 2-second timeout keeps polling.
So a protected endpoint is a fine health URL (an API route that answers 401
without a token works), and a self-signed
dev cert needs nothing extra. On any failure it tears the half-started stack
back down so the next `serve` doesn't see stale PID files.

This is the least portable function, local dev launch differs wildly:
- **Laravel**: `php artisan serve --port=<web>` + `npx vite --port=<vite>` (not
  `npm run dev`, which carries the guard) + maybe `php artisan queue:work`. Serve via `artisan serve`, not Herd: Herd 2.0 can
  serve worktrees, but adopting an env edits its `.env` and starts Herd's own dev
  stack in it (see `laravel.md`, "Herd 2.0 workspaces"). Full worked example in
  [`laravel.md`](laravel.md).
- **Single-server apps**: one process, one PID file, one health URL.
- **Compiled/long-build apps**: you may want a build step before launch.

Keep it concrete to the project rather than abstracting; this is where pretend-
generic code turns to mush.

### Watcher / dev-server footgun (every stack)

Whatever you launch in `project_start_servers` must be safe to run unattended and
in parallel. Three traps, all hit in real projects:

- **Fixed ports.** A dev server on a hardcoded port (Vite's default 5173, Laravel
  Mix `hot`'s 8080, browser-sync's 3000) collides the instant a second env serves.
  Pass the env's own port (`vite --port=$p`) or use a watcher that binds nothing.
- **Holding the terminal / never returning.** Tools that open a browser or expect
  a TTY (browser-sync, some HMR/live-reload setups) can keep the caller's stdout
  open so `serve` never returns, and they're useless headless anyway. The engine
  runs `project_start_servers` with stdin detached (`</dev/null`); you should still
  redirect each process's output to a log (`>>logs/... 2>&1`) so nothing holds the
  pipe.
- **Compile-to-disk is the safe default.** A plain `sass --watch` / `tsc --watch`
  / `vite build --watch` writes files and binds no port, run it freely. If a
  project only ships a browser-sync/HMR script, run it manually instead of in
  `serve`. This is exactly why the WordPress flow doesn't auto-start watchers (see
  [`wordpress.md`](wordpress.md)), and why the Laravel example prefers Mix `watch`
  over `hot` (see [`laravel.md`](laravel.md)).

## Dev-server-dependent tests (E2E) in an env

A unit suite usually runs in an env with zero extra work (no ports, no server).
The suite that *fights* the env model is the one that drives a **running app** —
Playwright/Cypress E2E. The whole point of agent envs is that an agent can verify
its work, and "the full suite" includes E2E, so getting E2E to run in-env (and in
parallel) matters. Three blockers recur, and none can be fixed from the script
alone — they live in the project's own source. The fix for each is a
**backward-compatible** project patch: gate new behavior behind an env var that
defaults to today's behavior, and set that var only from `serve` / the in-env test
flow. The invariant: a teammate who pulls the change still runs the full suite on
the main checkout, without this skill, without `.env` edits.

1. **The dev server binds a hidden fixed global port.** Modern dev servers often
   start a *second* server on a hardcoded port for devtools / HMR / an event bus,
   independent of the `--port` you pass. Example seen in the wild: TanStack Start's
   `devtools()` Vite plugin starts an event bus on a fixed `42069`, so two `vite
   dev` processes collide even within one env (and the failure — `EADDRINUSE
   :::42069` deep in a plugin — doesn't name itself). You can't relocate it
   externally; gate it in the vite/webpack config behind an env var and set that var
   in `project_start_servers`:
   ```ts
   // vite.config.ts — default unchanged; serve sets APP_NO_DEVTOOLS=1
   devtools(process.env.APP_NO_DEVTOOLS ? { eventBusConfig: { enabled: false } } : undefined)
   ```
   Disabling devtools is fine for tests; if you'd rather keep them, give the bus a
   per-env port instead (read it from an env var, reserve one more port per env).

2. **The test runner hardcodes a baseURL/port.** Playwright pins `use.baseURL`,
   `webServer.url`, and often a `globalSetup` URL to `http://localhost:3000`.
   Parameterize each from one env var defaulting to today's value, AND skip the
   runner's own server management when it's set (otherwise Playwright starts a
   *second* dev server on the main port — which also re-triggers blocker 1):
   ```ts
   const BASE_URL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
   // ...use.baseURL = BASE_URL; globalSetup reads BASE_URL...
   webServer: process.env.E2E_BASE_URL
     ? undefined                                   // env's `serve` already runs it
     : { command: "pnpm run dev", url: BASE_URL, reuseExistingServer: true },
   ```
   Write the per-env `E2E_BASE_URL=http://localhost:<web port>` into the managed
   `.env` block (`project_env_port_lines`) so the in-env flow can `source .env` and
   run `playwright test` with no other setup. (Don't rely on `reuseExistingServer`
   alone to dodge a second server — it probes the URL and is racy; skipping
   `webServer` outright when the caller owns the server is deterministic.)

3. **Gitignored generated artifacts the app imports.** If codegen output (proto/
   gRPC stubs, a generated client) is gitignored, a fresh worktree lacks it and the
   *dev server* 500s on import — so E2E fails with a server error, not a port error.
   The committed-stub side of the same contract (e.g. Python stubs that are checked
   in) works, which can mislead. Regenerate in `project_after_provision` (e.g.
   `moon run proto:build`); see [Dependencies](#dependencies) / knob 2.

Then `serve` the env (API + the one web app the E2E suite targets is enough) and
run `playwright test` against the env's port. With blocker 1 fixed, every env's
dev server avoids the shared fixed port, so envs run E2E in parallel.

**A test stack of its own that binds a fixed port** is blocker 1 in another
coat: a WordPress repo's wp-env (`@wordpress/env`, Docker) binds 8888/8889 from
every checkout, so the suite that drives it is serial across the machine even
though Docker keeps each checkout's containers apart. The WordPress script
handles this itself (a slot per worktree, pinned in that worktree's gitignored
`.wp-env.override.json`, which wp-env reads on every command; see
`references/wordpress.md`, "wp-env inside an env"). A standalone plugin repo on
the generic engine gets the same result by hand: reserve two more ports in
`PORTS_PER_ENV`, write `{"port": <p>, "testsPort": <p+1>, "autoPort": false}`
into the worktree's `.wp-env.override.json` from `project_after_provision`
(add the file to `.git/info/exclude`), and make the tests resolve the port the
way wp-env does (`WP_ENV_PORT`, else the override, else `.wp-env.json`, else
8888); the resolver snippets are in the same section.

## Stateful services

This is the axis that most changes the work. The worked example has **no local
state** (everything lives in remote SaaS APIs), so `project_after_provision` is
empty. Most stacks aren't so lucky.

If two envs share one database/cache/queue, they corrupt each other's test runs.
Give each env its own:

- **Database**: in `project_after_provision` (which receives the env name + slot),
  create a per-env DB named from the env (e.g. `myapp_<name>`), then migrate and
  seed it; write its name into the config file via `project_env_port_lines` (also
  given name + slot) so the app connects to the right one. Creation is per-engine: a
  fresh `CREATE DATABASE` + migrate/seed; or, when the env needs the *populated* dev
  data rather than empty seeds, clone an existing DB — **Postgres** `CREATE DATABASE
  <name> TEMPLATE <source>` (near-instant, but the source must have no open
  connections), **MySQL** `mysqldump <source> | mysql <name>` (slower). **Teardown**:
  drop it in `project_pre_destroy` (runs during `destroy`, after the guards pass,
  before the worktree is removed) — but **assert first that the name you computed is
  really this env's** (non-empty env token, name ends in that token, and it isn't the
  base/shared/test DB) and refuse otherwise: a bad `<name>` could collapse the target
  to the shared dev DB, and the drop is irreversible. File-backed DBs (SQLite) need
  no teardown, they live in the worktree and vanish with it. See
  [`laravel.md`](laravel.md) for a worked SQLite + MySQL example.
- **Redis/cache**: cheapest isolation is a per-env key prefix
  (`REDIS_PREFIX=<name>_`, no limit) or a logical DB index per slot
  (`REDIS_DB=$slot`, but Redis has only 16 by default, so a prefix scales better).
  No new process needed.
- **Queue/worker**: start it in `project_start_servers` as another background
  process (another PID file), pointed at the env's own DB / redis prefix. This
  isolation is load-bearing, not cosmetic: if envs share a queue backend, a worker
  running from the main checkout (or another env) can drain *this* env's jobs and run
  them against the wrong DB — usually failing silently, since the job's model IDs
  don't exist there. Per-env isolation (own DB for the `database` driver, own
  `REDIS_PREFIX` keyspace for `redis`) means no other worker can see these jobs.
- **Search (Elastic/Meili/etc.)**: per-env index prefix, created in
  `project_after_provision`.

Reserve extra ports for any service that binds one by bumping `PORTS_PER_ENV` and
mapping them in `project_env_port_lines`.

## Fixed-address takeover QA

Some apps have an external integration pinned to a specific port or URL: a
sideloaded add-in manifest, an OAuth redirect URI, a webhook target, a browser
extension's host permissions. You can't exercise an env's branch through that
integration on the env's own ports.

`--main-ports` "takeover" solves it: `project_main_ports` echoes the fixed port
set, and `serve --main-ports` runs the env's branch on those ports (after you
stop the main checkout's dev server). The mechanism is just exported env vars
beating the config file, so no file edits are needed.

If the project has **no** fixed-address integration, make `project_main_ports`
echo nothing, and `--main-ports` then errors loudly instead of silently doing the
wrong thing, and you drop the takeover bullets from the CLAUDE.md section.

## Native macOS apps (Xcode): notes, not a supported flow yet

Status: set up once on an App Sandboxed macOS app (an Xcode project with Swift
Package Manager packages, 2026-11) and then removed, because work on that repo
is sequential. Nothing here is wired into the engine. These are the facts the
adaptation surfaced, plus a direction for when a native-app repo needs envs.

What the engine can do there:

- **DerivedData is already per worktree.** Xcode names a project's folder
  `<Name>-<hash>`: the MD5 of the `.xcodeproj` path, each 8-byte half written
  as 14 base-26 letters (`a` to `z`). So every worktree builds into its own
  folder with no flags, and a config can compute the folder before Xcode
  creates it. `project_pre_destroy` should delete it (GBs of build products).
- **Seed Swift packages by CoW, not by download.** Resolved packages can run to
  several GB. Clone the main checkout's `SourcePackages` into the env's
  DerivedData folder, then rewrite the main folder's absolute path in the three
  places SwiftPM records it: `workspace-state.json`, and each checkout's
  `.git/config` (its origin URL) and `.git/objects/info/alternates`.
  `xcodebuild -resolvePackageDependencies` then fetches nothing (`create` took
  7 s). Xcode's compilation cache is shared across DerivedData folders, so an
  env's first build took under a minute once the main checkout had built.
- **No ports, no dev server.** `PORTS_PER_ENV=1` on a band nothing listens on
  satisfies the engine. `serve` can mean "build the env's app and launch it"
  (`open -n -g` keeps it in the background, off the user's focus) and `stop`
  kills it. There is no dev command to guard.
- **Nested worktrees get linted.** A repo-root SwiftLint run and the SwiftLint
  build plugin (which lints the whole project folder) both reach
  `.claude/worktrees/`. Lint each checkout from its own root, or lint the
  files `git ls-files` lists.

What it can't do:

- **App state can't be isolated per env.** An App Sandboxed app keeps settings,
  UserDefaults and the rest of its state in one container per bundle ID
  (`~/Library/Containers/<bundle-id>/Data`), shared by every build: the main
  checkout's, every env's and the test hosts'. `CFFIXED_USER_HOME` redirects
  the home folder only for unsandboxed processes, and never UserDefaults. A
  per-env bundle ID would isolate it but breaks the rule that an app
  extension's ID starts with its app's, so it wasn't tried. Two envs running
  the app or its UI tests at once share and overwrite each other's state.
- **UI tests are machine-wide.** XCUITest drives the real mouse and keyboard,
  needs macOS Automation Mode (the user authenticates), and needs an awake,
  unlocked screen (`caffeinate -d`; on a locked screen every test fails with
  "Failed to activate application"). Only one UI-test run at a time.

Direction, not decided: handle manual QA and UI tests the way fixed-address
takeover QA works. Build and run unit tests in the env, do QA and UI tests from
the main checkout, then go back to the env to finish (the same build-in-env,
QA-in-main loop a sideloaded add-in needs). Unlike an add-in, an agent can run
this QA itself (temporary XCUITests, computer-use screenshots of the app), so
nothing hands off to the user; it just runs from the main checkout and never
two at once. Strictly, the binding constraint is serialization rather than
location, since state is shared whichever checkout launches the app, so QA
from the env's own build behind a machine-wide lock is the alternative to weigh
when this gets built.

### iOS / iPadOS apps: a supported flow (validated 2026-11)

An iOS app runs in the Simulator, and a simulator device keeps the app's whole
state (container, UserDefaults, Photos) to itself, so the per-env isolation a
macOS app lacks comes for free: **one simulator per env**. Validated on a
SwiftUI iPad app with no Swift packages: create took under a second, the full
suite (Swift Testing unit tests plus XCUITests) ran in an env and in the main
checkout *at the same time*, `serve` launched the env's build, and `destroy`
removed the device, the default-location DerivedData and the branch.

- **The repo's scripts own the simulator, the config only names it.**
  `project_env_port_lines` writes `SIMULATOR_NAME=<repo>-<env>` into the env's
  `.env` (gitignored). A repo script (e.g. `scripts/simulator.sh`) prints the
  checkout's device UDID, reading that line in an env and defaulting to a fixed
  device (the target hardware) in the main checkout, and creates the device with
  `xcrun simctl create <name> <device-type> <runtime>` when it is missing. Every
  build/test/run script resolves its destination through it
  (`-destination id=<udid>`), so the same commands are correct in any checkout
  and an agent points the iOS Simulator tool at that UDID.
  `project_after_provision` calls it once so the first test run doesn't pay
  for creation. Prefer `create` over `simctl clone`: clone needs the source
  shut down and copies its app state.
- **Build into the checkout**: `-derivedDataPath <checkout>/.build/DerivedData`
  (gitignored) in every script, so build products leave with the worktree. Xcode
  itself, and tools that build through it, still use the default location;
  `project_pre_destroy` deletes any `DerivedData/<Name>-*` folder whose
  `info.plist` `WorkspacePath` lies under the env (read it with
  `/usr/libexec/PlistBuddy -c 'Print :WorkspacePath'`), rather than recomputing
  the hash.
- **`project_pre_destroy` deletes the device**: `simctl shutdown` first,
  because `simctl delete` refuses a booted device.
- **`serve` = build, install, launch, stream the log.** `project_start_servers`
  runs the repo's run script (`simctl boot`, `bootstatus -b`, `install`,
  `launch --terminate-running-process`), then backgrounds `xcrun simctl spawn
  <udid> log stream --predicate 'process == "<App>"'` into `logs/app.log` with
  a PID file, so `stop` ends the stream (the device stays booted). No health
  URLs. `PORTS_PER_ENV=1`, `PORT_STRIDE=1` on a band nothing binds.
- **Simulator UI tests are not machine-wide.** Unlike macOS XCUITest, they
  drive the simulator, not the real mouse and keyboard: no Automation Mode
  prompt, and two envs ran UI tests concurrently on their own devices. Pass
  `-parallel-testing-enabled NO` so xcodebuild doesn't clone extra devices.
  RAM is the limit: roughly 1-2 GB per booted simulator.
- **Hand-written project files**: with folder-synchronized groups
  (`PBXFileSystemSynchronizedRootGroup`, `objectVersion = 77`), a project file
  has no per-file entries, so parallel branches adding files never conflict in
  `project.pbxproj`.
- **What an env cannot cover**: the real device (finger feel, camera, sensors,
  performance) and installing onto it (`xcrun devicectl device install app`);
  those run from the main checkout after merge.

## The in-env guard

The shim answers `guard` itself, without the engine. It exits 1 when the cwd is
an agent environment, detected with no config at all: an `.agent-env.json`
marker (what `provision` writes) or a `.git` that is a FILE (a linked git
worktree, which every env of either flow is, including a WordPress env's
theme/plugin worktree, which carries no marker). It exits 0 everywhere else,
including on a machine without the skill, so the dev command never depends on
the engine. The message names `serve <name>` and says most tasks need only the
test and build commands.

The dev command reaches it through the **guard wrapper**,
`scripts/agent-env-guard.cjs`, copied unchanged from
`assets/agent-env-guard.cjs` and wired as the first step of the dev command in
every stack that has Node: `"dev": "node scripts/agent-env-guard.cjs && <dev>"`
in package.json. The wrapper exists for Windows. npm and Composer run scripts
through cmd.exe there, and cmd.exe can't run a bash script, so a dev command
that starts with `./scripts/agent-env.sh guard` fails outright for anyone on
Windows, including collaborators who never touch agent environments. (The
guard was a Node script for exactly this reason before the shim took it over;
wiring the shim straight into the dev command is what broke Windows.) What the
wrapper does:

- **On Windows it exits 0** without looking for the shim. The engine is bash,
  so no env can exist there and there is nothing to refuse.
- **Everywhere else it runs the shim's `guard`** and exits with its status, so
  the check lives in one place, the shim.
- It finds the shim next to itself (`agent-env.sh`, else `agent-env-wp.sh`),
  so one file serves both flows, and it runs the shim in the checkout it
  belongs to (the parent of `scripts/`), so the answer does not depend on where
  the caller stood.
- It is `.cjs`, not `.js`, so it loads the same in a package whose
  package.json says `"type": "module"`.
- With no shim next to it, or a shim it can't execute, it exits 1 and says so.

A Composer script array (`composer dev`) wires it as its own element ahead of
the real command, `"node scripts/agent-env-guard.cjs"`; Composer stops the
array when that element exits 1 and reports "Script node
scripts/agent-env-guard.cjs handling the dev event returned with error code 1".
Confirmed live in a Laravel app.

**A repo without Node.** The wrapper needs `node` on the PATH, which every repo
with a package.json has. Two other cases:

- *The dev command runs through Composer and the repo has no Node at all.*
  Write the same three steps in PHP as `scripts/agent-env-guard.php` and wire
  it as `"@php scripts/agent-env-guard.php"`:

  ```php
  <?php
  // The agent-env guard for a dev command, in PHP because this repo has no Node.
  // Composer runs scripts through cmd.exe on Windows, which can't run the bash
  // shim; no agent environment can exist there, so there is nothing to refuse.
  if (PHP_OS_FAMILY === 'Windows') {
      exit(0);
  }
  chdir(dirname(__DIR__));
  passthru('./scripts/agent-env.sh guard', $status);
  exit($status);
  ```

- *The dev command needs a POSIX shell anyway* (a Makefile recipe, a shell
  script). Call `./scripts/agent-env.sh guard` directly there. Nothing in that
  command runs under cmd.exe, so the direct call costs Windows nothing.

The rule behind all three: a command that a collaborator on Windows may run
through npm or Composer must not start a bash script, because both hand the
command line to cmd.exe there. The `serve`/`stop`/`destroy` wrapper commands
(setup step 4) call the shim directly only because operating an env needs the
engine anyway.

## OS / copy-on-write notes

`clone_dir` already branches on `uname`:
- **macOS / APFS**: `cp -c -R` (clonefile). Near-instant, near-zero disk.
- **Linux / btrfs or xfs**: `cp -R --reflink=auto`. CoW where the FS supports it;
  silently degrades to a full copy elsewhere (correct, just slower).
- **Other / Windows**: no CoW; `project_seed_env_files` falls back to a real
  install. Agent envs run on the dev machine, so target that machine's FS. v1 is
  validated on macOS/APFS.

## Gotchas that bite

- **Config file not gitignored** → provision dirties the worktree → destroy guard
  blocks cleanup. Gitignore it (see [Ports](#ports-and-the-config-file)).
- **One port read from two keys** → an env silently picks up the main checkout's
  value in one mode. Give it a distinct key per mode (the `DEV_API_PORT` story).
- **CoW-copying a rotating-secret store** → two servers invalidate each other's
  tokens. Skip it; let each env acquire its own.
- **`PORT_STRIDE < PORTS_PER_ENV`** → adjacent slots overlap. Keep stride ≥ count.
- **Two repos sharing `PORT_BASE`** → their same-numbered slots collide on
  localhost (the slot registry only dedups within one repo). Give each repo a
  distinct base (see [Ports](#ports-and-the-config-file)).
- **Envs based on old refs don't gitignore `.agent-env*`** → they'd read as dirt.
  The engine already writes those patterns into `.git/info/exclude` (shared
  across all worktrees) on provision, so this is handled, don't remove it.
- **`git clean -fdx` at the main root** wipes every nested env. Warn in CLAUDE.md.
- **A dirty lockfile in the main checkout dirties every env.** The reconcile step
  compares the env's lockfile to main's *working-tree* lockfile (`cmp "$main/<lock>"
  "$env/<lock>"`), so an uncommitted lockfile edit in main makes every new env run
  an install and then read as dirty — `destroy` then refuses without `--force`.
  Commit or stash the lockfile before spinning up envs. (Seen live: a dirty
  `pnpm-lock.yaml` made every env reconcile; once committed, fresh envs were clean.)
- **A directory-named lockfile poisons main's copy.** If a committed lockfile
  records the project *name* and that name is directory-derived rather than fixed in
  the manifest, an install run inside a worktree rewrites it to the worktree's
  directory name; commit + merge then corrupts the main checkout's lockfile. npm is
  the case to watch: the root `name` in `package-lock.json` falls back to the
  directory basename when `package.json` has no `name` field, so an env at
  `.claude/worktrees/foo` writes `"name": "foo"`. Fix once by giving the manifest an
  explicit `name`. (Cargo, Composer, uv, and Poetry read the name from an explicit
  manifest field, so they don't drift — it's the directory-inferred ones to watch.)
  Seen live 2026-09-23 in a converted Laravel repo whose `package.json` had no
  `name`: a plain `npm update <pkg>` in an env did it too, not just `install`.
- **An app with async graceful shutdown holds its port for a beat after `stop`.**
  `stop` signals the process group, but a server that drains connections releases
  its socket a second or two later, so an immediate re-`serve` can hit "port in
  use." Poll `lsof` until the port frees before re-serving (the engine's own
  serve-after-stop is fine; this bites manual stop→serve loops).
- **The script may run under a restricted PATH** (e.g. the Claude sandbox), where
  only the homebrew dirs the engine prepends are present. If the build tool or
  language runtime lives elsewhere (moon at `~/.moon/bin`; asdf/proto/mise shims
  in their own dirs), `project_after_provision`'s codegen/build and
  `run <name> -- <tool>` fail with "not found." Add the needed bin dirs to PATH at
  the top level of the project config (one real setup adds `~/.moon/bin` and
  `~/.proto/bin`).
- **ESLint's legacy config cascade reaches the main checkout from a nested env.**
  An env at `.claude/worktrees/<name>` sits three directories under the main
  checkout, and ESLint 8 and older (`.eslintrc*`) merge every `.eslintrc` up the
  directory tree until one says `"root": true`, so the main checkout's own
  `.eslintrc` becomes a parent config of the env's. Any plugin both name then
  resolves to two different files (main's `node_modules` and the env's CoW clone)
  and lint aborts with `Plugin "<x>" was conflicted between ".eslintrc" and
  "../../../.eslintrc"` while the same command passes at main. Fix once, in the
  project: add `"root": true` to the repo's `.eslintrc` (backward compatible when
  no config lives above the repo, the normal case). ESLint 9's flat config has no
  cascade, so it is unaffected. Seen live in a Next.js app (`next lint`, ESLint 7).
