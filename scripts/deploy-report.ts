// Prints merge to live for each commit that landed on origin/main since a date (a week by default):
// the wait from the commit until the deploy that put it live started, and that deploy's check from
// its start until the swap, read from the deploys deploy.ts records. A commit lands when it is
// committed, which for a merge into main is the moment it landed. A commit that is not live yet
// counts the time since it landed, so a failed deploy keeps growing the numbers until a later one
// passes. Run it with `bun run deploy:report [since]`, such as `bun run deploy:report "2 days ago"`.
// Without a local deploy log, as in any clone but the deploying machine's, it reads the records
// deploy.ts publishes to origin's refs/notes/deploys.

import { $ } from "bun";
import {
  type Deploy,
  DEPLOY_NOTES,
  DEPLOYS,
  parseDeploys,
  readDeploys,
  REPOSITORY,
} from "./releases.ts";

/** A commit on main's first-parent line and when it landed, in epoch milliseconds. */
export type Landing = { sha: string; landedAt: number };

export type MergeToLive = {
  landing: Landing;
  /** The deploy that put the commit live, or none while it is not live. */
  live?: Deploy;
  /** Deploys that included the commit and failed before it went live. */
  failures: Deploy[];
  totalMs: number;
};

const TARGET_MEDIAN_MS = 20 * 60_000;
const TARGET_WORST_MS = 30 * 60_000;

/** Landings come newest first, as `git log --first-parent` lists them; a deploy of a landing includes every older one. */
export function mergeToLive(landings: Landing[], deploys: Deploy[], now: number): MergeToLive[] {
  const position = new Map(landings.map((landing, index) => [landing.sha, index]));
  return landings.map((landing, index) => {
    const including = deploys.filter((deploy) => {
      const deployed = position.get(deploy.sha);
      return deployed !== undefined && deployed <= index;
    });
    const live = including
      .filter((deploy) => deploy.outcome === "deployed")
      .sort((a, b) => a.endedAt - b.endedAt)[0];
    const failures = including.filter(
      (deploy) => deploy.outcome === "failed" && deploy.endedAt <= (live?.startedAt ?? now),
    );
    return { landing, live, failures, totalMs: (live?.endedAt ?? now) - landing.landedAt };
  });
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function formatReport(rows: MergeToLive[]): string {
  if (!rows.length) return "No commits landed on origin/main in the period.";
  const lines = [
    "| Commit | Landed (UTC) | Wait | Check | Total | Failed deploys |",
    "| --- | --- | --- | --- | --- | --- |",
    ...rows
      .map(({ landing, live, failures, totalMs }) =>
        [
          landing.sha.slice(0, 7),
          new Date(landing.landedAt).toISOString().slice(0, 16).replace("T", " "),
          live ? duration(live.startedAt - landing.landedAt) : "not live",
          live ? duration(live.endedAt - live.startedAt) : "",
          duration(totalMs),
          failures.map(failure).join("; "),
        ].join(" | "),
      )
      .map((row) => `| ${row} |`),
  ];
  const totals = rows.map((row) => row.totalMs);
  const [middle, worst] = [median(totals), Math.max(...totals)];
  lines.push(
    "",
    `Median ${duration(middle)} (target ${duration(TARGET_MEDIAN_MS)}${middle > TARGET_MEDIAN_MS ? ", missed" : ""}), ` +
      `worst ${duration(worst)} (target ${duration(TARGET_WORST_MS)}${worst > TARGET_WORST_MS ? ", missed" : ""}).`,
  );
  return lines.join("\n");
}

function failure(deploy: Deploy): string {
  return `${deploy.sha.slice(0, 7)} failed \`bun ${Object.keys(deploy.steps).at(-1)}\``;
}

function duration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

/** The deploys published to origin, for a clone without the deploying machine's log. */
async function readPublishedDeploys(): Promise<Deploy[]> {
  await $`git fetch --quiet origin +${DEPLOY_NOTES}:${DEPLOY_NOTES}`
    .cwd(REPOSITORY)
    .quiet()
    .nothrow();
  const notes = await $`git grep -h -e . ${DEPLOY_NOTES}`.cwd(REPOSITORY).quiet().nothrow();
  return parseDeploys(notes.text()).sort((a, b) => a.startedAt - b.startedAt);
}

if (import.meta.main) {
  let deploys = readDeploys();
  let source = DEPLOYS;
  if (!deploys.length) {
    deploys = await readPublishedDeploys();
    source = `${DEPLOY_NOTES} on origin`;
  }
  if (!deploys.length) {
    console.log(`No deploys recorded in ${DEPLOYS} or ${DEPLOY_NOTES} on origin yet.`);
    process.exit(0);
  }
  // Commits that landed before the log began went live in deploys it doesn't know.
  const recordedSince = Math.min(...deploys.map((deploy) => deploy.startedAt));
  const since = process.argv[2] ?? "1 week ago";
  const log = await $`git log --first-parent --since=${since} --format=%H%x20%cI origin/main`
    .cwd(REPOSITORY)
    .text();
  const landings = log
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [sha, committed] = line.split(" ");
      return { sha, landedAt: Date.parse(committed) };
    })
    .filter((landing) => landing.landedAt >= recordedSince);
  console.log(`Deploys recorded in ${source} since ${new Date(recordedSince).toISOString()}.\n`);
  console.log(formatReport(mergeToLive(landings, deploys, Date.now())));
}
