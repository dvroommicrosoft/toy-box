import { describe, expect, test } from "bun:test";
import { logProblems, preflightProblems } from "./smoke.ts";
import { serverEnv } from "./server-env.ts";

const which = (available: string[]) => (command: string) =>
  available.includes(command) ? `/bin/${command}` : null;

describe("preflightProblems", () => {
  test("passes when HOME is set and every expected provider resolves", () => {
    const env = { HOME: "/home/a", PATH: "/bin" };
    expect(preflightProblems(env, ["copilot", "codex"], which(["copilot", "codex"]))).toEqual([]);
  });

  test("names a provider missing from the PATH the server inherits", () => {
    const env = { HOME: "/home/a", PATH: "/usr/bin" };
    const [problem] = preflightProblems(env, ["copilot", "codex"], which(["codex"]));

    expect(problem).toContain("`copilot` is not on the server's PATH (/usr/bin)");
  });

  test("rejects an unset or empty HOME", () => {
    expect(preflightProblems({ PATH: "/bin" }, [], which([]))).toEqual(["HOME is unset or empty"]);
    expect(preflightProblems({ HOME: " ", PATH: "/bin" }, [], which([]))).toHaveLength(1);
  });
});

describe("logProblems", () => {
  test("finds the startup errors that mean a provider can't run", () => {
    const log = [
      "VITE ready",
      "Unable to discover GitHub Copilot: Error: Could not find `copilot` on PATH.",
      "GET / 200",
    ].join("\n");

    expect(logProblems(log)).toHaveLength(1);
    expect(logProblems("Failed to list sessions: Error: boom")).toEqual([]);
  });
});

test("serverEnv drops the caller's variables and puts the running Bun first", () => {
  const env = serverEnv(
    { HOME: "/h", PATH: "/usr/bin", COPILOT_X: "1", GIT_DIR: "x", TOY_BOX_SCRIPTED_PROVIDER: "1" },
    "/b/bun",
  );

  expect(env).toEqual({ HOME: "/h", PATH: "/b:/usr/bin" });
});
