// Restarts the dev server on 3100. Agents run as children of that server, so the restart detaches
// from its caller, waits for the caller's turn to end, and stops the server the way Ctrl-C would,
// by signaling its whole process group. It first checks the new server's requirements, and the new
// server runs on the same Bun that checked them. It serves the current release when there is one
// (see releases.ts), handing off to that release's own restart script.

import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { dirname } from "node:path";
import { $ } from "bun";
import { REPOSITORY, servedRoot } from "./releases.ts";
import { unmetRequirements } from "./requirements.ts";

const PORT = 3100;
const GRACE_SECONDS = 30;
const LOG = `/tmp/toy-box-${PORT}.log`;
// An agent's shell adds its own variables, which the new server would pass to every agent it spawns.
const CALLER_VARIABLES = /^(COPILOT_|CLAUDE|CODEX_|GIT_|GCM_|SSH_ASKPASS|npm_|TOY_BOX_RESTART)/;

const root = servedRoot();
if (root !== REPOSITORY && !process.env.TOY_BOX_RESTART) {
  const result = Bun.spawnSync([process.execPath, `${root}/scripts/restart.ts`], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  process.exit(result.exitCode);
}

if (!process.env.TOY_BOX_RESTART) {
  // Check before stopping anything, so a restart that couldn't start keeps the running server.
  const problems = await unmetRequirements();
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    console.error(`Not restarting ${PORT}.`);
    process.exit(1);
  }
  const env = { ...process.env, TOY_BOX_RESTART: "1" };
  spawn(process.execPath, [import.meta.path], { detached: true, stdio: "ignore", env }).unref();
  console.log(
    `Restarting ${PORT} in ${GRACE_SECONDS}s, so end your turn. The new server logs to ${LOG}.`,
  );
  process.exit(0);
}

const listener = async () =>
  (await $`lsof -t -nP -iTCP:${PORT} -sTCP:LISTEN`.nothrow().text()).trim().split("\n")[0];

await Bun.sleep(GRACE_SECONDS * 1000);
const pid = await listener();
if (pid) {
  const group = Number((await $`ps -o pgid= -p ${pid}`.text()).trim());
  process.kill(-group, "SIGTERM");
  for (let second = 0; (await listener()) && second < 30; second++) await Bun.sleep(1000);
  if (await listener()) {
    process.kill(-group, "SIGKILL");
    await Bun.sleep(1000);
  }
}

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !CALLER_VARIABLES.test(name)),
);
env.PATH = `${dirname(process.execPath)}:${env.PATH}`;
const log = openSync(LOG, "w");
spawn(process.execPath, ["run", "dev"], {
  cwd: root,
  env,
  stdio: ["ignore", log, log],
}).unref();
