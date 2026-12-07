// Keeps 3100 on origin/main, which both this checkout and Guild's delivery push to. It pushes
// local commits on main, fast-forwards main to what others pushed, and deploys origin/main.
// The git hooks run it after each commit or merge on main, and the dev.toybox.sync launch agent
// (`bun scripts/sync.ts install`) runs it every POLL_SECONDS so commits pushed elsewhere deploy
// too. The agent reinstalls itself once a landed commit changes its plist.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { $ } from "bun";
import { failedToDeploy, REPOSITORY, servedRoot } from "./releases.ts";

const LABEL = "dev.toybox.sync";
// Each second of the poll is wait before a landed commit deploys; a run with nothing new costs one
// fetch.
const POLL_SECONDS = 15;
const PLIST = join(homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
) as Record<string, string>;
const git = (...args: string[]) => $`git ${args}`.cwd(REPOSITORY).env(env).quiet().nothrow();
const log = (message: string) => console.log(`[sync ${new Date().toISOString()}] ${message}`);

if (process.argv[2] === "install") {
  install();
} else {
  await sync();
  await ensureServing();
  reinstallIfStale();
}

async function sync() {
  if ((await git("fetch", "--quiet", "origin", "main")).exitCode !== 0) {
    log("Fetching origin failed; deploying what's known.");
  }
  const branch = (await git("branch", "--show-current")).text().trim();
  if (branch === "main") {
    const [ahead, behind] = (await git("rev-list", "--left-right", "--count", "main...origin/main"))
      .text()
      .trim()
      .split(/\s+/)
      .map(Number);
    if (ahead && !behind) {
      const push = await git("push", "--quiet", "origin", "main");
      if (push.exitCode === 0) log(`Pushed ${ahead} commit(s) to origin/main.`);
      else log(`Pushing main failed: ${push.stderr.toString().trim()}`);
    } else if (behind && !ahead) {
      const merge = await git("merge", "--ff-only", "--quiet", "origin/main");
      if (merge.exitCode === 0) log(`Fast-forwarded main by ${behind} commit(s).`);
      else log(`Fast-forwarding main failed: ${merge.stderr.toString().trim()}`);
    } else if (ahead && behind) {
      log(
        `main and origin/main diverged (${ahead} ahead, ${behind} behind); rebase main onto origin/main.`,
      );
    }
    await git("fetch", "--quiet", "origin", "main");
  }
  const target = (await git("rev-parse", "origin/main")).text().trim();
  // A failed commit waits for the next one to land instead of rerunning on every poll.
  if (target === basename(servedRoot()) || failedToDeploy(target)) return;
  await $`${process.execPath} ${join(import.meta.dir, "deploy.ts")} ${target} --skip-failed`
    .cwd(REPOSITORY)
    .env(env)
    .nothrow();
}

/**
 * Starts 3100 when nothing serves it, as after a reboot, or after the app whose shell last restarted
 * it quit and took the server with it. A deploy, restart or server already starting is left alone.
 */
async function ensureServing() {
  const listening = (await $`lsof -t -nP -iTCP:3100 -sTCP:LISTEN`.quiet().nothrow()).text().trim();
  if (listening) return;
  const starting = await $`pgrep -f ${"scripts/(deploy|restart)\\.ts|vite dev --port 3100"}`
    .quiet()
    .nothrow();
  if (starting.exitCode === 0) return;
  log("Nothing serves 3100; starting it.");
  await $`${process.execPath} ${join(import.meta.dir, "restart.ts")} 3100`
    .cwd(REPOSITORY)
    .env(env)
    .nothrow();
}

/**
 * A plist change, such as a shorter poll or a fuller PATH, takes effect only once launchd reloads
 * the agent, so the agent does that itself instead of waiting for someone to rerun `install`.
 * launchd names the job in XPC_SERVICE_NAME; outside it, process.execPath may be another Bun than
 * the plist's. The reinstall runs detached because booting the job out kills its process group.
 */
function reinstallIfStale() {
  if (process.env.XPC_SERVICE_NAME !== LABEL) return;
  if (existsSync(PLIST) && readFileSync(PLIST, "utf8") === plist()) return;
  log(`${PLIST} is out of date; reinstalling the launch agent.`);
  Bun.spawn([process.execPath, join(import.meta.dir, "sync.ts"), "install"], {
    cwd: REPOSITORY,
    env,
    detached: true,
    stdio: ["ignore", "inherit", "inherit"],
  }).unref();
}

function install() {
  mkdirSync(dirname(PLIST), { recursive: true });
  writeFileSync(PLIST, plist());
  const domain = `gui/${process.getuid?.()}`;
  Bun.spawnSync(["launchctl", "bootout", `${domain}/${LABEL}`]);
  const result = Bun.spawnSync(["launchctl", "bootstrap", domain, PLIST]);
  log(
    result.exitCode === 0
      ? `Installed ${PLIST}`
      : `launchctl bootstrap failed: ${result.stderr.toString()}`,
  );
}

function plist() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${process.execPath}</string><string>${join(import.meta.dir, "sync.ts")}</string></array>
  <key>WorkingDirectory</key><string>${REPOSITORY}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${dirname(process.execPath)}:${join(homedir(), ".local", "bin")}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>AbandonProcessGroup</key><true/>
  <key>StartInterval</key><integer>${POLL_SECONDS}</integer>
  <key>StandardOutPath</key><string>/tmp/toy-box-deploy.log</string>
  <key>StandardErrorPath</key><string>/tmp/toy-box-deploy.log</string>
</dict>
</plist>
`;
}
