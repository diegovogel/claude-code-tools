<!--
  TEMPLATE: splice this into the project's CLAUDE.md and replace every <PLACEHOLDER>.
  Keep it short. This is the always-loaded layer: project-specific facts plus the
  few safety rules that must hold even when the agent-environments skill isn't loaded.
  The full mechanics, setup workflow, and rationale live in the agent-environments skill.
-->

## Agent Environments (parallel agent work)

`scripts/agent-env.sh` spins up isolated environments so multiple coding agents
can work in parallel. Each env is a git worktree at `.claude/worktrees/<name>`
with CoW-cloned `<DEPENDENCY_DIRS, e.g. node_modules>`, its own `<CONFIG_FILE, e.g. .env>`
with a unique port set, and a logs dir. <ONE LINE on stateful services: e.g.
"There are no local stateful services in this project, so that IS the complete
environment." OR "Each env also gets its own database `<scheme>_<name>` and a
queue worker." >

- **The engine and this project's env config live outside the repo.**
  `scripts/agent-env.sh` is a shim: it execs the engine in the
  `agent-environments` skill (`~/.claude/skills/agent-environments/assets/`)
  and the project's config (ports, hooks, dependency dirs) is
  `~/.claude/agent-environments/<NAME>/project.sh`. Change env behavior in
  the config, never in the shim; a machine without the skill gets a clear
  error from the shim and nothing else in the project depends on it.
- **Create your own env mid-session**: `EnterWorktree` with a task-derived name,
  then `./scripts/agent-env.sh provision`. Or adopt a pre-built env via
  `EnterWorktree` with `path: .claude/worktrees/<name>` (built with
  `./scripts/agent-env.sh create <name>`). Entering turns on the runtime's
  worktree isolation until `ExitWorktree`: Bash is statically vetted to stay in
  the worktree (single plain commands with literal arguments; git confined to
  the worktree; command substitution, `$VAR` in a chained command and
  brace-bearing heredocs are refused). The binding survives compaction and an
  app restart, so `ExitWorktree` (action `keep`) is the first wrap-up step.
- **Ports**: slot N → `<PORT_BASE + STRIDE*N>` (slot 1 = `<13002/13003>`). Each
  env takes the lowest free slot; `destroy` frees it for reuse.
- **Inside an env, NEVER run `<MAIN_DEV_CMD, e.g. npm run dev>`**: it is pinned
  to the main checkout's ports and collides. This is enforced by the first step
  of the dev command, `node scripts/agent-env-guard.cjs`, which runs
  `./scripts/agent-env.sh guard`. Keep that step in Node, never the shim called
  directly: on Windows npm and Composer run scripts through cmd.exe, which
  can't run a bash script, so the dev command would fail for anyone there (the
  wrapper exits 0 on Windows, where no env can exist). <Laravel
  13.16+ only: "A direct `php artisan dev` gets past it: only its Vite child
  (`npm run dev`) is refused, so you still see the guard's message, while
  `artisan serve`, `queue:listen` and pail keep running. For it this rule is the
  only protection; if you started it, stop the whole process." Delete
  otherwise. > Use
  `./scripts/agent-env.sh serve <name>`
  (background, PID-managed, health-checked; logs in the env's `logs/`). Most
  tasks need only `<TEST_CMD>` and `<BUILD_CMD>`; only `serve` when you need a
  live server.
- **Re-anchor after any restart or interruption.** A Claude restart drops the
  `EnterWorktree` tracking AND can silently reset the Bash cwd back to the main
  checkout on the default branch, so an env `<TEST_CMD>` / `git diff` can run
  against the wrong code and report a false result. The mechanical fix: run env
  verification through `./scripts/agent-env.sh run <name> -- <cmd>` (e.g.
  `... run <name> -- <TEST_CMD>`), which `cd`s into the env first, so the result
  is cwd-independent. Use it for any cwd-relative command after an interruption.
  Fallback for what `run` doesn't cover: verify `pwd` and `git branch
  --show-current`, then prefer `git -C <worktree>` or an explicit `cd` into the env.
- **Verification scope in an env**: the **full** suite should run in-env — `<TEST_CMD>`,
  `<BUILD_CMD>`, and the **E2E** suite if one exists (`serve` the env, then run the
  browser tests against its own ports; describe the exact command). <If E2E needed a
  project patch to run in-env, say so and link it. Only a GENUINELY fixed-address
  integration can't run on env ports — describe it, e.g. "Real-Outlook e2e is pinned
  to a sideloaded manifest + SSO Application ID URI at localhost:13000; use takeover
  QA or the main checkout." Delete that caveat if there's no fixed-address integration. >
- **Takeover QA** (testing an env's branch through the fixed external integration):
  stop the main dev server, then `<npm run serve <name>>` from the main checkout
  (shorthand for `./scripts/agent-env.sh serve <name> --main-ports`). When done,
  `<npm run stop <name>>` releases the main ports. <Delete if no fixed-address
  integration. >
- **Pre-PR workflow**: load the `agent-environments` skill and follow its pre-PR
  workflow. **The skill is the single source of truth**: which steps run, their
  order, what gets recorded, the commit/push policy, and where to stop. Restate
  none of it here, so the two can't drift. Add only what this project genuinely
  changes. <PROJECT OVERRIDES / ADDITIONS ONLY, if any. Examples: "`/manual-qa`
  must be user-driven, the UI only renders in `<HOST_APP>`, so generate the
  procedure and hand it off rather than driving a headless browser." Or an extra
  gate: "also run `<LINT_CMD>` before stopping." Delete this bracketed part if
  the project has none. >
- **Cleanup**: after merge, `<npm run destroy <name>>`, from the main checkout:
  it refuses to run from inside the worktree it removes (`ExitWorktree` with
  action `keep` first). It refuses to remove anything dirty or unpushed
  (commits survive in the main repo's `.git` regardless). A branch whose commits all exist elsewhere (another branch or a
  remote) is deleted so the name can be recreated; one still carrying commits
  found nowhere else needs `--force` and is kept (`create <name> --resume`
  reattaches one).
- **Dependencies auto-reconcile after a pull.** A committed git hook (`.githooks/`,
  installed by the env system) runs `<SYNC_CMD, e.g. npm install>` whenever a
  merge/pull/rebase changes `<LOCKFILES, e.g. package-lock.json>`, so the checkout
  can't end up with a manifest listing a package nobody installed. Don't be
  surprised by an install on `git pull`; don't `rm` `.githooks/`.
- **<Someone else may be working in the main checkout.>** <Include this bullet
  when a person also works in this repo directly (the human+agent mode); delete
  it for agent-only repos. > Never assume the main checkout is on the default
  branch: `./scripts/agent-env.sh list` prints its current branch and dirty
  state, and `create`/`provision` print it too. Envs always branch from the base
  ref (default `main`), never from whatever is checked out there. Don't switch
  branches, stash, `git clean`, or take the main ports (takeover QA) in that
  checkout without asking first; `git stash` in particular is one shared list
  across all worktrees.
- <Herd sites only (the main checkout is served by Laravel Herd 2.0+): "**Never
  open an env's Herd URL (`worktree-<name>.<site>.test`), and never run
  `herd workspace*` on an env from anywhere** (inside it, or by name or path from
  the main checkout): opening it in a browser or Playwright adopts the env as a
  Herd workspace and edits its `.env`, and Herd's own delete skips the teardown
  guards. Test an env on its own ports. If one was adopted anyway, `list` flags
  it and `destroy` is the only way to unlink it." Delete otherwise. >
- **Never run `git clean -fdx` at the main checkout root**: envs are nested and
  gitignored, so `-x` would delete them all.
- **Branch naming is automatic** (`<worktree>-<name>`); don't hand-rename env
  branches. `provision` owns and enforces the name.
