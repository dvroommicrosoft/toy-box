// Process-local server-wide problems, like drafts: not persisted, so a restart starts clean
// and whatever is still broken is reported again by the failing component.

import type { WorkspaceProblem } from "../../model/state/problems";
import { sameProblem } from "../../model/state/problems";
import { sharedMap } from "@/shared/server/processState";
import { broadcast } from "@workspace/server/events";

const problems = sharedMap<WorkspaceProblem>("workspace-problems");
const MAX_MESSAGE_LENGTH = 2000;

export function getProblems(): WorkspaceProblem[] {
  return [...problems.values()];
}

/** Records a problem and broadcasts it unless the same id already shows the same message. */
export function reportProblem(id: string, input: { source: string; message: string }): void {
  const problem = { id, source: input.source, message: input.message.slice(0, MAX_MESSAGE_LENGTH) };
  if (sameProblem(problems.get(id), problem)) return;
  problems.set(id, problem);
  broadcast({ type: "problem.reported", problem });
}

/** Clears the problem with this id, or every problem whose id starts with `idOrPrefix` + ":". */
export function resolveProblems(idOrPrefix: string): void {
  for (const id of [...problems.keys()]) {
    if (id !== idOrPrefix && !id.startsWith(`${idOrPrefix}:`)) continue;
    problems.delete(id);
    broadcast({ type: "problem.resolved", id });
  }
}
