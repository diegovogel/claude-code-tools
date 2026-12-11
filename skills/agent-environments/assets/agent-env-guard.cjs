// The in-env guard, in the form a dev command can call on every OS:
// `node scripts/agent-env-guard.cjs && <dev command>` in package.json, or as an
// element of its own in a Composer script array.
//
// The guard itself is the bash shim next to this file (`agent-env.sh guard`, or
// `agent-env-wp.sh guard` in the WordPress flow), and this only runs it. A dev
// command can't call the shim directly: on Windows, npm and Composer run scripts
// through cmd.exe, which can't run a bash script, so the dev command would fail
// there for everyone. Agent environments exist only where the bash engine runs,
// so on Windows there is nothing to refuse and this exits 0.
//
// Copied as is from the agent-environments skill (assets/agent-env-guard.cjs).
// `.cjs` so it loads the same whether or not package.json says "type": "module".
const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

if (process.platform === "win32") process.exit(0);

const shim = ["agent-env.sh", "agent-env-wp.sh"].map((name) => path.join(__dirname, name)).find((file) => fs.existsSync(file));
if (!shim) {
  console.error(`agent-env-guard: no agent-env.sh or agent-env-wp.sh next to ${__filename}.`);
  console.error("agent-env-guard: restore the shim, or take this guard out of the dev command.");
  process.exit(1);
}

// The shim reads the directory it runs in. Give it the checkout this file
// belongs to, so the answer doesn't depend on where the caller stood.
const { status, error } = spawnSync(shim, ["guard"], { cwd: path.dirname(__dirname), stdio: "inherit" });
if (error) console.error(`agent-env-guard: could not run ${shim}: ${error.message}`);
process.exit(status ?? 1);
