// Deploys a commit (HEAD by default) as the release 3100 serves: checks it out as a detached
// worktree, installs it, and runs its checks and tests there, so what's verified is the commit
// rather than this checkout's uncommitted edits. Only a release that passes becomes current, and
// 3100 then restarts to serve it (set TOY_BOX_DEPLOY_RESTART=0 to skip that, and
// TOY_BOX_DEPLOY_PORT to deploy to another port, such as 3101 with an isolated TOY_BOX_RELEASES).
// Before the swap a preflight checks, in the environment the server will inherit, that HOME is set,
// Bun can run the release, and every provider the running server can use still resolves. After the
// restart a smoke checks the live server and, if it fails, restores the previous release and
// restarts it; failures are logged with the commit to /tmp/toy-box-deploy.log. Deploys run one at a
// time, and the git hooks start one in the background after each commit or merge on main. With
// --skip-failed, as sync.ts runs it, a commit whose checks already failed isn't rerun: a rerun
// would hide a flaky check and hold up the commit that fixes it.

import {
  appendFileSync,
  existsSync,
  fstatSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import {
  CURRENT,
  type Deploy,
  failedToDeploy,
  RELEASES,
  REPOSITORY,
  recordDeploy,
  servedRoot,
} from "./releases.ts";
import { serverEnv } from "./server-env.ts";
import { listenerPid, preflightProblems, smokeProblems, workingProviders } from "./smoke.ts";

const PORT = Number(process.env.TOY_BOX_DEPLOY_PORT ?? 3100);
const DEPLOY_LOG = "/tmp/toy-box-deploy.log";
// Restarting drains for up to 180s, then the new server boots.
const RESTART_WAIT_MS = 300_000;
const KEPT_RELEASES = 3;
const LOCK = join(RELEASES, "deploy.lock");

// A git hook's variables, such as GIT_INDEX_FILE, would point the release's git commands back at
// this checkout.
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
) as Record<string, string>;
const git = (...args: string[]) => $`git ${args}`.cwd(REPOSITORY).env(env).quiet();
const args = process.argv.slice(2);
const skipFailed = args.includes("--skip-failed");
const rev = args.find((arg) => !arg.startsWith("--")) ?? "HEAD";

await $`mkdir -p ${RELEASES}`;
await withLock(async () => {
  const sha = (await git("rev-parse", "--verify", `${rev}^{commit}`)).text().trim();
  const release = join(RELEASES, sha);
  if (existsSync(CURRENT) && existsSync(release) && servedRoot() === realpathSync(release)) {
    log(`${short(sha)} is already the current release.`);
    return;
  }
  if (skipFailed && failedToDeploy(sha)) {
    log(
      `${short(sha)} already failed its checks; run \`bun run deploy ${short(sha)}\` to retry it.`,
    );
    return;
  }

  log(`Deploying ${short(sha)} to ${release}`);
  const startedAt = Date.now();
  const steps: Deploy["steps"] = {};
  const record = (outcome: Deploy["outcome"], reason?: string, endedAt = Date.now()) =>
    recordDeploy({ sha, startedAt, endedAt, outcome, steps, reason });
  const fail = (
    step: string,
    started: number,
    reason: string | undefined,
    message: string,
  ): never => {
    steps[step] = (Date.now() - started) / 1000;
    record("failed", reason);
    reportFailure(`${message} (${sha})`);
    process.exit(1);
  };

  // The server inherits this environment, so a problem in it is a problem for every agent it runs.
  let started = Date.now();
  const inherited = serverEnv();
  const expected = await workingProviders(PORT);
  const problems = preflightProblems(inherited, expected);
  if (problems.length) {
    fail(
      "preflight",
      started,
      problems.join("; "),
      `Not deployed: preflight failed: ${problems.join("; ")}`,
    );
  }
  if (existsSync(release)) await git("worktree", "remove", "--force", release).nothrow();
  rmSync(release, { recursive: true, force: true });
  await git("worktree", "prune");
  await git("worktree", "add", "--detach", release, sha);

  // Start from this checkout's packages, cloned copy-on-write, so the install only fetches what the
  // commit changed and needs no registry credentials otherwise.
  const packages = join(REPOSITORY, "node_modules");
  if (existsSync(packages)) await $`cp -cR ${packages} ${join(release, "node_modules")}`.quiet();

  for (const step of [
    ["install", "--frozen-lockfile"],
    ["run", "check"],
    ["run", "test"],
  ]) {
    log(`bun ${step.join(" ")}`);
    started = Date.now();
    const result = await $`${process.execPath} ${step}`.cwd(release).env(env).nothrow();
    if (result.exitCode !== 0) {
      fail(
        step.join(" "),
        started,
        undefined,
        `Not deployed: bun ${step.join(" ")} failed in ${release}. The current release is unchanged.`,
      );
    }
    steps[step.join(" ")] = (Date.now() - started) / 1000;
  }

  started = Date.now();
  const unmet = await $`${process.execPath} scripts/requirements.ts`
    .cwd(release)
    .env(inherited)
    .nothrow()
    .quiet();
  if (unmet.exitCode !== 0) {
    const reason = unmet.stderr.toString().trim().split("\n").join(" ");
    fail("preflight", started, reason, `Not deployed: preflight failed: ${reason}`);
  }
  steps.preflight = (Date.now() - started) / 1000;

  const previous = existsSync(CURRENT) ? realpathSync(CURRENT) : undefined;
  const before = await listenerPid(PORT);
  point(release);
  const swappedAt = Date.now();
  if (process.env.TOY_BOX_DEPLOY_RESTART === "0") {
    record("deployed", undefined, swappedAt);
    log(`Deployed ${short(sha)}.`);
    await prune(release, previous);
    return;
  }

  started = Date.now();
  let smoke = await restartAndSmoke(release, before, expected);
  steps.smoke = (Date.now() - started) / 1000;
  if (smoke.length) {
    const reason = `smoke failed: ${smoke.join("; ")}`;
    point(previous);
    const restored = await restartAndSmoke(previous ?? REPOSITORY, "", []);
    record("failed", reason);
    reportFailure(
      `Rolled back ${sha}: ${reason}. ${
        restored.length
          ? `The previous release did not recover either: ${restored.join("; ")}`
          : "The previous release is serving again."
      }`,
    );
    process.exit(1);
  }
  record("deployed", undefined, swappedAt);
  log(`Deployed ${short(sha)}.`);
  await prune(release, previous);
});

/** Makes `current` name the release, or removes it so the port serves this checkout. */
function point(release: string | undefined) {
  // Swapping a symlink by rename is atomic, so `current` always names a whole, tested release.
  if (!release) return rmSync(CURRENT, { force: true });
  const next = `${CURRENT}.next`;
  rmSync(next, { force: true });
  symlinkSync(release, next);
  renameSync(next, CURRENT);
}

/** Restarts the port on what `current` names, then smokes the new server; returns what failed. */
async function restartAndSmoke(root: string, before: string, expected: string[]) {
  const restart = await $`${process.execPath} ${join(root, "scripts/restart.ts")} ${PORT}`
    .cwd(root)
    .env(env)
    .nothrow();
  if (restart.exitCode !== 0) return [`restart failed with exit code ${restart.exitCode}`];
  const deadline = Date.now() + RESTART_WAIT_MS;
  for (;;) {
    const pid = await listenerPid(PORT);
    const up =
      pid && pid !== before && (await fetch(`http://localhost:${PORT}/`).catch(() => null))?.ok;
    if (up) return smokeProblems(PORT, expected);
    if (Date.now() > deadline)
      return [`no new server answered on ${PORT} in ${RESTART_WAIT_MS / 1000}s`];
    await Bun.sleep(1000);
  }
}

/** Keeps the newest releases, and always the current and the previous one. */
async function prune(current: string, previous?: string) {
  const releases = readdirSync(RELEASES)
    .filter((name) => /^[0-9a-f]{40}$/.test(name))
    .map((name) => join(RELEASES, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const release of releases.slice(KEPT_RELEASES)) {
    if (release === current || release === previous) continue;
    await git("worktree", "remove", "--force", release).nothrow();
    rmSync(release, { recursive: true, force: true });
  }
  await git("worktree", "prune");
}

/** Waits for any running deploy, so each one deploys the latest commit it was asked for. */
async function withLock(deploy: () => Promise<void>) {
  for (;;) {
    try {
      const handle = await open(LOCK, "wx");
      await handle.write(String(process.pid));
      await handle.close();
      break;
    } catch {
      const holder = Number(
        await Bun.file(LOCK)
          .text()
          .catch(() => ""),
      );
      if (!holder || !isAlive(holder)) await unlink(LOCK).catch(() => {});
      else await Bun.sleep(2000);
    }
  }
  const release = () => rmSync(LOCK, { force: true });
  process.on("exit", release);
  await deploy();
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function short(sha: string) {
  return sha.slice(0, 7);
}

/** Logs a failure, and appends it to the deploy log unless stdout already is that file. */
function reportFailure(message: string) {
  log(message);
  const sameFile = () => {
    try {
      return fstatSync(1).ino === statSync(DEPLOY_LOG).ino;
    } catch {
      return false;
    }
  };
  if (!sameFile()) appendFileSync(DEPLOY_LOG, `[deploy ${new Date().toISOString()}] ${message}\n`);
}

function log(message: string) {
  console.log(`[deploy ${new Date().toISOString()}] ${message}`);
}
