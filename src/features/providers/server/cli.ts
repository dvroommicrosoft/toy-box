import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

// Where a CLI's own installer puts it, which a server started outside a shell may lack on PATH.
const INSTALL_DIRECTORIES: Record<string, string> = {
  agy: ".local/bin",
  opencode: ".opencode/bin",
};

const UPDATE_COMMANDS: Record<string, string> = { opencode: "upgrade" };

// Provider IDs name their CLIs, which all support --version and an update command. The deploy
// preflight passes the environment the next server will inherit.
export function findCli(
  providerId: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const directory = INSTALL_DIRECTORIES[providerId];
  return (
    Bun.which(providerId, { PATH: env.PATH ?? "" }) ??
    (directory && Bun.which(providerId, { PATH: join(env.HOME || homedir(), directory) })) ??
    undefined
  );
}

export function isInstalled(providerId: string): boolean {
  return !!findCli(providerId);
}

export async function readVersion(providerId: string): Promise<string> {
  const output = await runCommand(providerId, "--version");
  const version = output.match(/\d+\.\d+\.\d+(?:-[\w-]+(?:\.[\w-]+)*)?/)?.[0];
  if (!version) throw new Error(`Unable to read ${providerId} version.`);
  return version;
}

export async function updateProvider(providerId: string) {
  const before = await readVersion(providerId);
  await runCommand(providerId, UPDATE_COMMANDS[providerId] ?? "update");
  const version = await readVersion(providerId);
  return { version, updated: version !== before };
}

function runCommand(providerId: string, argument: string): Promise<string> {
  const executable = findCli(providerId);
  if (!executable) throw new Error(`Could not find ${providerId} on PATH.`);
  // Updaters must find their own package manager before the dev server's local shims.
  const cliPath = `${dirname(executable)}${delimiter}${process.env.PATH}`;
  return Bun.$`PATH=${cliPath} ${executable} ${argument} < /dev/null`.cwd(homedir()).text();
}
