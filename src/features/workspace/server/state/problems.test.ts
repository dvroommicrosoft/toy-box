import { afterEach, describe, expect, test } from "bun:test";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import type { WorkspaceEvent } from "../../model/events";
import { getProblems, reportProblem, resolveProblems } from "./problems";

afterEach(() => resolveProblems("t"));

function record() {
  const events: WorkspaceEvent[] = [];
  const unsubscribe = subscribeWorkspaceEvents((event) => events.push(event));
  return { events, unsubscribe };
}

describe("workspace problems", () => {
  test("reporting the same problem twice broadcasts once; a changed message broadcasts again", () => {
    const { events, unsubscribe } = record();
    reportProblem("t:a", { source: "A", message: "boom" });
    reportProblem("t:a", { source: "A", message: "boom" });
    reportProblem("t:a", { source: "A", message: "worse" });
    unsubscribe();
    expect(events.map((event) => event.type)).toEqual(["problem.reported", "problem.reported"]);
    expect(getProblems().filter((problem) => problem.id === "t:a")).toEqual([
      { id: "t:a", source: "A", message: "worse" },
    ]);
  });

  test("resolving by id or prefix clears matches and ignores unknown ids", () => {
    reportProblem("t:a:one", { source: "A", message: "x" });
    reportProblem("t:a:two", { source: "A", message: "y" });
    reportProblem("t:b", { source: "B", message: "z" });
    const { events, unsubscribe } = record();
    resolveProblems("t:a");
    resolveProblems("t:missing");
    unsubscribe();
    expect(events).toEqual([
      { type: "problem.resolved", id: "t:a:one" },
      { type: "problem.resolved", id: "t:a:two" },
    ]);
    expect(getProblems().map((problem) => problem.id)).toEqual(["t:b"]);
  });
});
