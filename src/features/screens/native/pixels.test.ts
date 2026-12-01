import { expect, test } from "bun:test";
import { cachedScreenBenchmark, SCREEN_NATIVE_SUPPORTED } from "./build";

test.skipIf(!SCREEN_NATIVE_SUPPORTED)(
  "native block and dirty-bound comparisons preserve baseline-relative updates",
  async () => {
    const executable = await cachedScreenBenchmark();
    const result = Bun.spawn([executable, "--verify"], { stdout: "ignore", stderr: "pipe" });
    const [code, stderr] = await Promise.all([result.exited, new Response(result.stderr).text()]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
  },
  120_000,
);
