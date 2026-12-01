import { describe, expect, test } from "bun:test";
import { type Deploy, parseDeploys } from "./releases.ts";
import { formatReport, median, mergeToLive } from "./deploy-report.ts";

const minute = 60_000;
const landings = [
  { sha: "c".repeat(40), landedAt: 20 * minute },
  { sha: "b".repeat(40), landedAt: 10 * minute },
  { sha: "a".repeat(40), landedAt: 0 },
];
const [c, b, a] = landings.map((landing) => landing.sha);

function deploy(sha: string, startedAt: number, endedAt: number, outcome: Deploy["outcome"]) {
  const steps = { "install --frozen-lockfile": 5, "run check": 10, "run test": 30 };
  return { sha, startedAt: startedAt * minute, endedAt: endedAt * minute, outcome, steps };
}

describe("mergeToLive", () => {
  test("splits a commit's merge to live into the wait and its own deploy's check", () => {
    const report = formatReport(
      mergeToLive([landings[2]], [deploy(a, 1, 3, "deployed")], 60 * minute),
    );

    expect(report).toContain("| aaaaaaa | 1970-01-01 00:00 | 1m 0s | 2m 0s | 3m 0s |  |");
  });

  test("puts a commit live with the first passing deploy of it or of a later commit", () => {
    const rows = mergeToLive(
      landings,
      [deploy(b, 11, 14, "failed"), deploy(c, 21, 24, "deployed"), deploy(a, 1, 3, "deployed")],
      60 * minute,
    );

    expect(rows.map((row) => row.live?.sha)).toEqual([c, c, a]);
    expect(rows.map((row) => row.totalMs / minute)).toEqual([4, 14, 3]);
    expect(rows[1].failures.map((failure) => failure.sha)).toEqual([b]);
    expect(rows[0].failures).toEqual([]);
  });

  test("counts a commit that is not live up to now, with the deploys that failed it", () => {
    const [row] = mergeToLive(landings, [deploy(c, 21, 22, "failed")], 50 * minute);

    expect(row.live).toBeUndefined();
    expect(row.totalMs).toBe(30 * minute);
    expect(row.failures.map((failure) => failure.sha)).toEqual([c]);
  });

  test("ignores deploys of commits outside the period", () => {
    const [row] = mergeToLive(
      [landings[0]],
      [deploy("f".repeat(40), 21, 22, "deployed")],
      25 * minute,
    );

    expect(row.live).toBeUndefined();
  });
});

test("median takes the middle value, or the mean of the middle two", () => {
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 3, 2])).toBe(2.5);
});

test("formatReport names the failed step and flags a missed target", () => {
  const report = formatReport(mergeToLive(landings, [deploy(c, 21, 22, "failed")], 50 * minute));

  expect(report).toContain(
    "| ccccccc | 1970-01-01 00:20 | not live |  | 30m 0s | ccccccc failed `bun run test` |",
  );
  expect(report).toContain(
    "Median 40m 0s (target 20m 0s, missed), worst 50m 0s (target 30m 0s, missed).",
  );
});

test("parseDeploys reads appended git notes, which put a blank line between records", () => {
  const record = deploy(a, 1, 3, "deployed");
  const note = `${JSON.stringify(record)}\n\n${JSON.stringify({ ...record, outcome: "failed" })}\n`;

  expect(parseDeploys(note).map((parsed) => parsed.outcome)).toEqual(["deployed", "failed"]);
});
