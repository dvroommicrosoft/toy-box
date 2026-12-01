import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const SCREEN_NATIVE_DIRECTORY = "screen-native";
export const SCREEN_HELPER_EXECUTABLE = "ToyBoxScreens";
export const SCREEN_NATIVE_REQUIREMENT =
  "Screen sharing currently requires an Apple silicon Mac running macOS 14.2 or later.";
/** Whether this host can build and run the helper. */
export const SCREEN_NATIVE_SUPPORTED = process.platform === "darwin" && process.arch === "arm64";

/** Compiles the helper, unless it was already built from its current source. */
export async function buildScreenNative(destination?: string, benchmark = false): Promise<string> {
  const sources = screenNativeSources(benchmark);
  const root =
    destination ??
    Bun.fileURLToPath(new URL(`../../../../.nitro/${SCREEN_NATIVE_DIRECTORY}`, import.meta.url));
  const executable = join(root, `${SCREEN_HELPER_EXECUTABLE}${benchmark ? "Benchmark" : ""}`);
  const built = Bun.file(executable);
  if (
    (await built.exists()) &&
    [...sources, BUILD_SCRIPT].every((input) => Bun.file(input).lastModified < built.lastModified)
  )
    return executable;
  await compile(sources, executable, benchmark);
  return executable;
}

/**
 * Compiles the benchmark helper once per content of its inputs, into a per-user cache every
 * worktree shares, so a fresh checkout (such as a deploy's) skips swiftc unless the sources changed.
 */
export async function cachedScreenBenchmark(): Promise<string> {
  const sources = screenNativeSources(true);
  const hasher = new Bun.CryptoHasher("sha256");
  for (const input of [...sources, BUILD_SCRIPT]) hasher.update(await Bun.file(input).bytes());
  const executable = join(
    homedir(),
    "Library/Caches/toy-box/screen-native",
    hasher.digest("hex").slice(0, 16),
    `${SCREEN_HELPER_EXECUTABLE}Benchmark`,
  );
  if (!(await Bun.file(executable).exists())) await compile(sources, executable, true);
  return executable;
}

const BUILD_SCRIPT = Bun.fileURLToPath(import.meta.url);

function screenNativeSources(benchmark: boolean): string[] {
  if (!SCREEN_NATIVE_SUPPORTED) throw new Error(SCREEN_NATIVE_REQUIREMENT);
  const sources = ["./macos/main.swift", "./macos/pixels.swift"];
  if (benchmark) sources.push("../bench/native.swift");
  return sources.map((source) => Bun.fileURLToPath(new URL(source, import.meta.url)));
}

/** Builds beside the executable and renames it into place, so a reader never sees a partial binary. */
async function compile(sources: string[], executable: string, benchmark: boolean): Promise<void> {
  await mkdir(dirname(executable), { recursive: true });
  const partial = `${executable}.${process.pid}.partial`;
  try {
    await run([
      "xcrun",
      "swiftc",
      "-swift-version",
      "5",
      "-O",
      "-target",
      "arm64-apple-macos14.2",
      "-framework",
      "Cocoa",
      "-framework",
      "ScreenCaptureKit",
      "-framework",
      "ImageIO",
      "-framework",
      "VideoToolbox",
      ...(benchmark ? ["-D", "SCREEN_BENCHMARK"] : []),
      ...sources,
      "-o",
      partial,
    ]);
    await rename(partial, executable);
  } finally {
    await rm(partial, { force: true });
  }
}

async function run(command: string[]): Promise<void> {
  const process = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0)
    throw new Error(`Screen native build failed (${command[0]}):\n${stdout}${stderr}`);
}

if (import.meta.main) console.log(await buildScreenNative(process.argv[2]));
