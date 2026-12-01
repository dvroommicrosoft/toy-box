// Where 3100 is served from. A release is a tested commit checked out as its own git worktree, so
// edits in this checkout never reach the running server until they're committed, deployed, and
// restarted. Without a release, 3100 serves this checkout.

import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const REPOSITORY = realpathSync(join(import.meta.dir, ".."));
export const RELEASES = process.env.TOY_BOX_RELEASES ?? join(homedir(), ".toy-box-releases");
export const CURRENT = join(RELEASES, "current");

/** The checkout 3100 serves: the current release, or this checkout before the first deploy. */
export function servedRoot(): string {
  return existsSync(CURRENT) ? realpathSync(CURRENT) : REPOSITORY;
}
