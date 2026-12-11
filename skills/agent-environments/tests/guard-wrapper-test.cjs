// Runs agent-env-guard.cjs against real git repos wired the way setup step 4
// wires them: a rendered shim and the wrapper in scripts/, and a package.json
// with "type": "module" whose dev script starts with the wrapper. Covers the
// generic and the WordPress shim, a main checkout against a linked worktree and
// an .agent-env.json marker, a simulated Windows, and the same through
// `npm run dev`. Run with `node <this file>`; exits non-zero on any failure.
// Tests the wrapper and the shim template next to this file.
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const wrapper = path.join(__dirname, "../assets/agent-env-guard.cjs");
const template = path.join(__dirname, "../assets/shim.sh");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-wrapper-")));
// Loaded ahead of the wrapper to make it see Windows.
const asWindows = path.join(root, "as-windows.cjs");

function git(cwd, ...args) {
  // GIT_CONFIG_GLOBAL/NOSYSTEM keep the global git config (commit signing via 1Password) out of the test repos.
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
}

// A committed repo carrying the wrapper and, unless shimName is null, the shim.
function makeRepo(name, shimName) {
  const repo = path.join(root, name);
  fs.mkdirSync(path.join(repo, "scripts"), { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  if (shimName) {
    const shim = fs.readFileSync(template, "utf8").replace(/__PROJECT__/g, name).replace(/__ENGINE__/g, shimName);
    fs.writeFileSync(path.join(repo, "scripts", shimName), shim, { mode: 0o755 });
  }
  fs.copyFileSync(wrapper, path.join(repo, "scripts/agent-env-guard.cjs"));
  fs.writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name, private: true, type: "module", scripts: { dev: "node scripts/agent-env-guard.cjs && echo dev-ran" } }));
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  return repo;
}

// The way npm and Composer call it: `node scripts/agent-env-guard.cjs`, cwd = the checkout.
function guard(checkout, { windows = false, cwd = checkout, file = "scripts/agent-env-guard.cjs" } = {}) {
  const args = windows ? ["--require", asWindows, file] : [file];
  const r = spawnSync("node", args, { cwd, encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

function npmRunDev(checkout) {
  const env = { ...process.env, npm_config_cache: path.join(root, "npm-cache"), npm_config_update_notifier: "false" };
  const r = spawnSync("npm", ["run", "dev"], { cwd: checkout, encoding: "utf8", env });
  return { status: r.status, devRan: r.stdout.split("\n").includes("dev-ran"), err: r.stderr };
}

let failures = 0;
function check(label, ok) { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${label}`); }
const refused = (r, shimName) => r.status === 1 && r.err.includes("disabled inside an agent environment") && r.err.includes(`./scripts/${shimName} serve <name>`);
const silentPass = (r) => r.status === 0 && r.out === "" && r.err === "";

try {
  fs.writeFileSync(asWindows, 'Object.defineProperty(process, "platform", { value: "win32" });\n');

  const repo = makeRepo("app", "agent-env.sh");
  const wt = path.join(root, "app-wt");
  git(repo, "worktree", "add", "-q", wt, "-b", "worktree-x");

  check("main checkout: exits 0 and prints nothing", silentPass(guard(repo)));
  check("linked worktree: exits 1 with the shim's refusal", refused(guard(wt), "agent-env.sh"));

  fs.writeFileSync(path.join(repo, ".agent-env.json"), "{}\n");
  check("an .agent-env.json marker in a plain checkout: exits 1 with the shim's refusal", refused(guard(repo), "agent-env.sh"));
  fs.rmSync(path.join(repo, ".agent-env.json"));

  check("Windows, inside the linked worktree: exits 0 and never runs the shim", silentPass(guard(wt, { windows: true })));

  // The answer belongs to the checkout the wrapper sits in, not to the caller's cwd.
  check("worktree's wrapper called from the main checkout's cwd: still refuses", refused(guard(wt, { cwd: repo, file: path.join(wt, "scripts/agent-env-guard.cjs") }), "agent-env.sh"));
  check("main checkout's wrapper called from the worktree's cwd: still passes", silentPass(guard(repo, { cwd: wt, file: path.join(repo, "scripts/agent-env-guard.cjs") })));

  const inMain = npmRunDev(repo);
  check("npm run dev in the main checkout: the guard passes and the dev command runs", inMain.status === 0 && inMain.devRan);
  const inEnv = npmRunDev(wt);
  check("npm run dev in the linked worktree: refused, and the dev command never starts", inEnv.status !== 0 && !inEnv.devRan && inEnv.err.includes("disabled inside an agent environment"));

  const wpRepo = makeRepo("wp-plugin", "agent-env-wp.sh");
  const wpWt = path.join(root, "wp-plugin-wt");
  git(wpRepo, "worktree", "add", "-q", wpWt, "-b", "worktree-y");
  check("WordPress shim, main checkout: exits 0 and prints nothing", silentPass(guard(wpRepo)));
  check("WordPress shim, linked worktree: exits 1 and the refusal names agent-env-wp.sh", refused(guard(wpWt), "agent-env-wp.sh"));

  const bare = makeRepo("no-shim", null);
  const noShim = guard(bare);
  check("no shim next to the wrapper: exits 1 and says what to do", noShim.status === 1 && noShim.err.includes("no agent-env.sh or agent-env-wp.sh next to") && noShim.err.includes("take this guard out of the dev command"));
  check("Windows with no shim at all: still exits 0 (nothing there depends on the shim)", silentPass(guard(bare, { windows: true })));

  fs.chmodSync(path.join(repo, "scripts/agent-env.sh"), 0o644);
  const notExecutable = guard(repo);
  check("shim not executable: exits 1 and names the shim", notExecutable.status === 1 && notExecutable.err.includes(`could not run ${path.join(repo, "scripts/agent-env.sh")}`));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(failures ? `${failures} FAILED` : "all cases passed");
process.exit(failures ? 1 : 0);
