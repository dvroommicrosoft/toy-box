// Restarts the dev server on 3100, or on the port given as an argument. Agents run as children of
// that server, so the restart detaches from its caller and asks the server to drain: it stops
// starting turns and waits, up to a bound, for running ones to finish, including the caller's.
// Turns still running are recorded and resume on the new server's boot. Then it stops the server the
// way Ctrl-C would, by signaling its whole process group. A server too old to drain gets a fixed grace.

import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { $ } from "bun";

const PORT = Number(process.argv[2] ?? 3100);
const DRAIN_SECONDS = 180;
// Without a drain endpoint, as on the first restart after it landed, wait for the caller's turn.
const LEGACY_GRACE_SECONDS = 30;
const LOG = `/tmp/toy-box-${PORT}.log`;
// An agent's shell adds its own variables, which the new server would pass to every agent it spawns.
const CALLER_VARIABLES = /^(COPILOT_|CLAUDE|CODEX_|GIT_|GCM_|SSH_ASKPASS|npm_|TOY_BOX_RESTART)/;

if (!process.env.TOY_BOX_RESTART) {
  const env = { ...process.env, TOY_BOX_RESTART: "1" };
  spawn(process.execPath, [import.meta.path, String(PORT)], {
    detached: true,
    stdio: "ignore",
    env,
  }).unref();
  console.log(
    `Restarting ${PORT} once running turns finish (at most ${DRAIN_SECONDS}s), so end your turn. The new server logs to ${LOG}.`,
  );
  process.exit(0);
}

const listener = async () =>
  (await $`lsof -t -nP -iTCP:${PORT} -sTCP:LISTEN`.nothrow().text()).trim().split("\n")[0];

const pid = await listener();
if (pid) {
  if (!(await drain())) await Bun.sleep(LEGACY_GRACE_SECONDS * 1000);
  const group = Number((await $`ps -o pgid= -p ${pid}`.text()).trim());
  process.kill(-group, "SIGTERM");
  for (let second = 0; (await listener()) && second < 30; second++) await Bun.sleep(1000);
  if (await listener()) {
    process.kill(-group, "SIGKILL");
    await Bun.sleep(1000);
  }
}

async function drain(): Promise<boolean> {
  try {
    const response = await fetch(`http://localhost:${PORT}/api/v1/server/drain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timeoutMs: DRAIN_SECONDS * 1000 }),
      signal: AbortSignal.timeout((DRAIN_SECONDS + 30) * 1000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !CALLER_VARIABLES.test(name)),
);
const log = openSync(LOG, "w");
spawn("bunx", ["vite", "dev", "--port", String(PORT)], {
  cwd: `${import.meta.dir}/..`,
  env,
  stdio: ["ignore", log, log],
}).unref();
