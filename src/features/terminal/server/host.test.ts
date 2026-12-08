import { expect, onTestFinished, spyOn, test } from "bun:test";
import { spawnShell } from "./host";

test("a shell that can't start shows why and stays open until closed", () => {
  const error = spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => error.mockRestore());
  const written: string[] = [];
  let closed = false;

  const pty = spawnShell({
    shell: "/nonexistent-shell",
    environment: {},
    columns: 80,
    rows: 24,
    write: (bytes) => written.push(new TextDecoder().decode(bytes)),
    close: () => (closed = true),
  });

  expect(written.join("")).toContain("Unable to start /nonexistent-shell: ENOENT");
  expect(closed).toBe(false);
  expect(() => pty.close()).not.toThrow();
});
