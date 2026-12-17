import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "../../src/shared/testFixtures";
import { endTree } from "./processes";

const folder = mkdtempSync(join(tmpdir(), "evals-processes-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const parent = (pid: number) =>
  Bun.spawnSync(["ps", "-o", "ppid=", "-p", String(pid)])
    .stdout.toString()
    .trim();

test("ending a tree ends what the root started, however it left, and spares a process beside it", async () => {
  // The root starts a child in its own group and folder, as an agent's detached shell is. The
  // child leaves an orphan in its group, which launchd now parents, and records both pids. The
  // observer works in the root's folder but isn't the root's.
  const record = join(folder, "pids");
  const orphaning = [
    "/bin/sh",
    "-c",
    `(sleep 1000 & echo $$ $! > "$1"); while :; do sleep 1; done`,
    "sh",
    record,
  ];
  const start = `Bun.spawn(${JSON.stringify(orphaning)}, { cwd: "/", detached: true, stdio: ["ignore", "ignore", "ignore"] });
    setInterval(() => {}, 1_000);`;
  const root = Bun.spawn([process.execPath, "-e", start], {
    cwd: folder,
    stdio: ["ignore", "ignore", "inherit"],
  });
  const observer = Bun.spawn(["cat"], { cwd: folder, stdin: "pipe", stdout: "pipe" });
  const recorded = () => (existsSync(record) ? readFileSync(record, "utf8") : "");
  let child = 0;
  let orphan = 0;
  try {
    await waitFor(() => /^\d+ \d+\n$/.test(recorded()));
    [child, orphan] = recorded().trim().split(" ").map(Number) as [number, number];
    // The orphan's subshell exits just after writing the record.
    await waitFor(() => parent(orphan) === "1");
    await endTree(root.pid);
    // The killed child and orphan linger until launchd, their parent now, reaps them.
    await waitFor(() => root.signalCode === "SIGKILL" && !alive(child) && !alive(orphan));
    // A killed or stopped observer can't echo, so the echo proves endTree spared it.
    let echoed: string | undefined;
    void observer.stdout
      .getReader()
      .read()
      .then(({ value }) => (echoed = new TextDecoder().decode(value)));
    await observer.stdin.write("alive\n");
    await observer.stdin.flush();
    await waitFor(() => echoed !== undefined);
    expect(echoed).toBe("alive\n");
  } finally {
    observer.kill("SIGKILL");
    root.kill("SIGKILL");
    for (const pid of [child, orphan]) if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  }
});
