// Where 3100 is served from. A release is a tested commit checked out as its own git worktree, so
// edits in this checkout never reach the running server until they're committed, deployed, and
// restarted. Without a release, 3100 serves this checkout.

import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REPOSITORY = realpathSync(join(import.meta.dir, ".."));
export const RELEASES = process.env.TOY_BOX_RELEASES ?? join(homedir(), ".toy-box-releases");
export const CURRENT = join(RELEASES, "current");

/** The checkout 3100 serves: the current release, or this checkout before the first deploy. */
export function servedRoot(): string {
  return existsSync(CURRENT) ? realpathSync(CURRENT) : REPOSITORY;
}

/** The deploy log: one JSON line per deploy that ran its checks, oldest first. */
export const DEPLOYS = join(RELEASES, "deploys.jsonl");

/** The git notes ref deploy.ts publishes each record to: one JSON line per deploy of the commit. */
export const DEPLOY_NOTES = "refs/notes/deploys";

/** One run of deploy.ts's checks on a commit; times are epoch milliseconds. */
export type Deploy = {
  sha: string;
  startedAt: number;
  endedAt: number;
  outcome: "deployed" | "failed";
  /** Seconds each step took, in the order they ran; a failed deploy ends with the failed step. */
  steps: Record<string, number>;
};

export function readDeploys(): Deploy[] {
  if (!existsSync(DEPLOYS)) return [];
  return parseDeploys(readFileSync(DEPLOYS, "utf8"));
}

/** Parses JSON lines of deploys, skipping the blank lines git notes puts between appended notes. */
export function parseDeploys(text: string): Deploy[] {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Deploy);
}

export function recordDeploy(deploy: Deploy) {
  appendFileSync(DEPLOYS, `${JSON.stringify(deploy)}\n`);
}

/** Whether the commit's latest deploy failed its checks. */
export function failedToDeploy(sha: string): boolean {
  return (
    readDeploys()
      .filter((deploy) => deploy.sha === sha)
      .at(-1)?.outcome === "failed"
  );
}
