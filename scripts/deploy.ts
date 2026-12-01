// Deploys a commit (HEAD by default) as the release 3100 serves: checks it out as a detached
// worktree, installs it, and runs its checks and tests there, so what's verified is the commit
// rather than this checkout's uncommitted edits. Only a release that passes becomes current, and
// 3100 then restarts to serve it (set TOY_BOX_DEPLOY_RESTART=0 to skip that). Deploys run one at a
// time, and the git hooks start one in the background after each commit or merge on main. With
// --skip-failed, as sync.ts runs it, a commit whose checks already failed isn't rerun: a rerun
// would hide a flaky check and hold up the commit that fixes it.
// Each run that reaches the checks is recorded (see releases.ts) and published to origin.

import {
  existsSync,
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
  DEPLOY_NOTES,
  failedToDeploy,
  RELEASES,
  REPOSITORY,
  recordDeploy,
  servedRoot,
} from "./releases.ts";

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
  const record = async (outcome: Deploy["outcome"]) => {
    const deploy = { sha, startedAt, endedAt: Date.now(), outcome, steps };
    recordDeploy(deploy);
    await publish(deploy);
  };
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
    const started = Date.now();
    const result = await $`${process.execPath} ${step}`.cwd(release).env(env).nothrow();
    steps[step.join(" ")] = (Date.now() - started) / 1000;
    if (result.exitCode !== 0) {
      await record("failed");
      log(
        `Not deployed: bun ${step.join(" ")} failed in ${release}. The current release is unchanged.`,
      );
      process.exit(1);
    }
  }

  // Swapping a symlink by rename is atomic, so `current` always names a whole, tested release.
  const next = `${CURRENT}.next`;
  rmSync(next, { force: true });
  symlinkSync(release, next);
  renameSync(next, CURRENT);
  await record("deployed");
  log(`Deployed ${short(sha)}.`);
  await prune(release);
  if (process.env.TOY_BOX_DEPLOY_RESTART !== "0") {
    await $`${process.execPath} ${join(release, "scripts/restart.ts")}`.cwd(release).env(env);
  }
});

/**
 * Shares the record beyond this machine: it is appended as a note on the commit under
 * DEPLOY_NOTES and that ref is pushed to origin, where ait serve and `bun run deploy:report` in
 * any clone can read it. Best effort: a failure is logged and the next deploy pushes it again.
 */
async function publish(deploy: Deploy) {
  const note = await git(
    "notes",
    `--ref=${DEPLOY_NOTES}`,
    "append",
    "-m",
    JSON.stringify(deploy),
    deploy.sha,
  ).nothrow();
  const push =
    note.exitCode === 0 ? await git("push", "--quiet", "origin", DEPLOY_NOTES).nothrow() : note;
  if (push.exitCode !== 0) {
    log(`Publishing the deploy record to origin failed: ${push.stderr.toString().trim()}`);
  }
}

/** Keeps the newest releases, and always the current one. */
async function prune(current: string) {
  const releases = readdirSync(RELEASES)
    .filter((name) => /^[0-9a-f]{40}$/.test(name))
    .map((name) => join(RELEASES, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const release of releases.slice(KEPT_RELEASES)) {
    if (release === current) continue;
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

function log(message: string) {
  console.log(`[deploy ${new Date().toISOString()}] ${message}`);
}
