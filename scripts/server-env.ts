// The environment a restarted server runs in, shared by restart.ts and deploy's preflight so the
// preflight checks exactly what the server will inherit.

import { dirname } from "node:path";

// An agent's shell adds its own variables, which the new server would pass to every agent it spawns,
// and a dogfood flag such as TOY_BOX_SCRIPTED_PROVIDER never reaches a release server.
const CALLER_VARIABLES =
  /^(COPILOT_|CLAUDE|CODEX_|GIT_|GCM_|SSH_ASKPASS|npm_|TOY_BOX_RESTART|TOY_BOX_SCRIPTED_PROVIDER)/;

export function serverEnv(
  base: Record<string, string | undefined> = process.env,
  execPath = process.execPath,
): Record<string, string> {
  const env = Object.fromEntries(
    Object.entries(base).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !CALLER_VARIABLES.test(entry[0]),
    ),
  );
  env.PATH = `${dirname(execPath)}:${env.PATH ?? ""}`;
  return env;
}
