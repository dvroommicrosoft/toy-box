// Cheap checks that a deploy leaves a server able to run agents, not just answer HTTP. The
// preflight runs before the swap in the environment the server will inherit; the smoke runs
// against the restarted server. A provider counts as working when discovery lists its models.

import { $ } from "bun";

/** What is wrong with the environment a server would start in; empty when it is fine. */
export function preflightProblems(
  env: Record<string, string>,
  expected: string[],
  which: (command: string, path: string) => string | null = (command, path) =>
    Bun.which(command, { PATH: path }),
): string[] {
  const problems: string[] = [];
  if (!env.HOME?.trim()) problems.push("HOME is unset or empty");
  const missing = expected.filter((provider) => !which(provider, env.PATH ?? ""));
  for (const provider of missing) {
    problems.push(`\`${provider}\` is not on the server's PATH (${env.PATH})`);
  }
  return problems;
}

/** Startup errors in a server log that mean a provider can't run. */
export function logProblems(log: string): string[] {
  return log
    .split("\n")
    .filter((line) => /Unable to discover|Could not find .* on PATH/.test(line))
    .map((line) => line.trim());
}

/** Providers the server at the port can run now, or none when it doesn't answer. */
export async function workingProviders(port: number): Promise<string[]> {
  const models = await getModels(port).catch(() => undefined);
  return models ? [...new Set(models.map((model) => model.provider))] : [];
}

/** What is wrong with the server at the port; empty when it passes. */
export async function smokeProblems(port: number, expected: string[]): Promise<string[]> {
  const problems: string[] = [];
  const page = await fetch(`http://localhost:${port}/`, {
    signal: AbortSignal.timeout(20_000),
  }).catch((error: Error) => error);
  if (page instanceof Error || !page.ok) {
    problems.push(`GET / failed: ${page instanceof Error ? page.message : page.status}`);
  }
  try {
    const working = new Set((await getModels(port)).map((model) => model.provider));
    for (const provider of expected.filter((provider) => !working.has(provider))) {
      problems.push(`${provider} lists no models on the new server`);
    }
  } catch (error) {
    problems.push(`GET /api/v1/models failed: ${(error as Error).message}`);
  }
  const log = await Bun.file(`/tmp/toy-box-${port}.log`)
    .text()
    .catch(() => "");
  problems.push(...logProblems(log));
  return problems;
}

async function getModels(port: number): Promise<{ provider: string }[]> {
  const response = await fetch(`http://localhost:${port}/api/v1/models`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()).models;
}

/** The pid listening on the port, if any. */
export async function listenerPid(port: number): Promise<string> {
  return (await $`lsof -t -nP -iTCP:${port} -sTCP:LISTEN`.nothrow().quiet().text())
    .trim()
    .split("\n")[0];
}
