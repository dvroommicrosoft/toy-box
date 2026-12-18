// Restarts the dev server on 3100, or on the port given as an argument. Agents run as children of
// that server, so the restart detaches from its caller and asks the server to drain: it stops
// starting turns and waits, up to a bound, for running ones to finish, including the caller's.
// Turns still running are recorded and resume on the new server's boot. Then it stops the server the
// way Ctrl-C would, by signaling its whole process group. A server too old to drain gets a fixed grace.
// It first checks the new server's requirements, and the new server runs on the same Bun that
// checked them. It serves the current release when there is one (see releases.ts), handing off to
// that release's own restart script. The new server logs to /tmp/toy-box-<port>.log, and the previous
// server's log moves to /tmp/toy-box-<port>.log.1.

import { spawn } from "node:child_process";
import { existsSync, openSync, renameSync } from "node:fs";
import { $ } from "bun";
import { REPOSITORY, servedRoot } from "./releases.ts";
import { unmetRequirements } from "./requirements.ts";
import { serverEnv } from "./server-env.ts";

const PORT = Number(process.argv[2] ?? 3100);
const DRAIN_SECONDS = 180;
// Without a drain endpoint, as on the first restart after it landed, wait for the caller's turn.
const LEGACY_GRACE_SECONDS = 30;
const LOG = `/tmp/toy-box-${PORT}.log`;

const root = servedRoot();
if (root !== REPOSITORY && !process.env.TOY_BOX_RESTART) {
  const result = Bun.spawnSync([process.execPath, `${root}/scripts/restart.ts`, String(PORT)], {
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
  spawn(process.execPath, [import.meta.path, String(PORT)], {
    detached: true,
    stdio: "ignore",
    env,
  }).unref();
  console.log(
    `Restarting ${PORT} once running turns finish (at most ${DRAIN_SECONDS}s), so end your turn. The new server logs to ${LOG}, and the previous one's log moves to ${LOG}.1.`,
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

// Keep the previous server's log, so the cause of a crash survives the restart that follows it.
if (existsSync(LOG)) renameSync(LOG, `${LOG}.1`);
const log = openSync(LOG, "w");
spawn(process.execPath, ["--bun", "vite", "dev", "--port", String(PORT)], {
  cwd: root,
  env: serverEnv(),
  stdio: ["ignore", log, log],
}).unref();
