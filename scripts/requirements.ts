// Checks what running Toy Box from source needs, so `dev`, the git hook, and `restart` fail with a
// clear message before they break a working setup. Run it directly to check this checkout.

import { existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");

/** Describes each unmet requirement; empty when this Bun can run this checkout. */
export async function unmetRequirements(): Promise<string[]> {
  const problems: string[] = [];

  // Feature discovery relies on Bun expanding import.meta.glob, which only Bun canary supports.
  if (!expandsGlobs()) {
    problems.push(
      `Bun ${Bun.version} at ${process.execPath} can't expand import.meta.glob. ` +
        "Install Bun canary (`bun upgrade --canary`) and put it first on PATH.",
    );
  }

  const manifest = await Bun.file(join(ROOT, "package.json")).json();
  const missing = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter(
    (name) => !existsSync(join(ROOT, "node_modules", name, "package.json")),
  );
  if (missing.length) {
    problems.push(`These packages aren't installed; run \`bun install\`: ${missing.join(", ")}`);
  }

  return problems;
}

// Bun expands a literal glob call as it loads the module, so only a call reveals support. A glob
// never matches its own module, so this one names a sibling.
function expandsGlobs(): boolean {
  try {
    return Object.keys(import.meta.glob("./restart.ts")).length === 1;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const problems = await unmetRequirements();
  for (const problem of problems) console.error(problem);
  if (problems.length) process.exit(1);
}
