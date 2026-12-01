import { afterEach, describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { getProblems, resolveProblems } from "@workspace/server/state/problems";
import { startTask } from "./startup";

afterEach(() => resolveProblems("startup:test"));

describe("startup tasks", () => {
  test("a failed start is a workspace problem until a later start succeeds", async () => {
    const errors = spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => errors.mockRestore());
    expect(
      await startTask("test", "start test", () => {
        throw new Error("port in use");
      }),
    ).toBeUndefined();
    expect(getProblems()).toContainEqual({
      id: "startup:test",
      source: "Startup",
      message: "Unable to start test: port in use",
    });

    const stop = () => {};
    expect(await startTask("test", "start test", () => stop)).toBe(stop);
    expect(getProblems().map(({ id }) => id)).not.toContain("startup:test");
  });
});
