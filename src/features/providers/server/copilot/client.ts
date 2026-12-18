// One Copilot SDK process, shared by every native session and catalog request. When the CLI exits
// or its connection closes, the client is retired: the next caller spawns a fresh CLI, after a
// backoff when the last one died young, and sessions on the dead client learn they were lost.

import { CopilotClient, RuntimeConnection } from "@microsoft/copilot-sdk";
import type { ChildProcess } from "node:child_process";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { getProcessValue, sharedMap } from "@/shared/server/processState";

/** A client's life: when it started, and why it ended once it is retired. */
type Lifetime = {
  startedAt: number;
  lost: ReturnType<typeof Promise.withResolvers<Error>>;
  retired?: true;
};

/** What a session needs to know about the client it runs on. */
export type CopilotClientLifetime = {
  /** Settles with the reason once the client is retired. */
  lost: Promise<Error>;
  /** Whether `error` means the client is gone; if so, retire it so the next caller gets a fresh one. */
  disconnected(error: unknown): boolean;
};

// A client that lived less than this is a crash in a streak, and each one waits longer to respawn.
const STABLE_MS = 60_000;
const RESPAWN_DELAYS_MS = [1_000, 5_000, 30_000];
const STDERR_TAIL_CHARACTERS = 4_000;
// The SDK reports a closed connection only through these messages (seen through SDK 2.0.5).
const DISCONNECTED =
  /Client not connected|Client is not connected|Client disconnected|Session is disconnected|Session disconnected|Connection is disposed|Connection is closed/;

/** The shared client, once its start settles. */
type Shared = { started: Promise<CopilotClient>; lifetime: Lifetime; client?: CopilotClient };

const copilotClients = sharedMap<Shared>("copilot-client");
const lifetimes = getProcessValue(
  "copilot-client-lifetimes",
  () => new WeakMap<CopilotClient, Lifetime>(),
);
const crashes = getProcessValue("copilot-client-crashes", () => ({ streak: 0, at: 0 }));

export async function stopCopilotClient(): Promise<void> {
  const current = copilotClients.get("shared");
  copilotClients.delete("shared");
  if (!current) return;
  current.lifetime.retired = true;
  await (await current.started).stop();
}

/** Start or reuse the one Copilot process shared by every server operation. */
export function startCopilotClient(): Promise<CopilotClient> {
  const existing = copilotClients.get("shared");
  if (existing?.client && !isConnected(existing.client))
    disconnect(existing.client, existing.lifetime, "its connection is gone");
  const current = copilotClients.get("shared");
  if (current) return current.started;

  let path: string;
  try {
    path = resolveCopilotCliPath();
  } catch (error) {
    return Promise.reject(error);
  }
  const lifetime: Lifetime = { startedAt: Date.now(), lost: Promise.withResolvers<Error>() };
  const started = (async () => {
    const delay = respawnDelay();
    if (delay > 0) {
      console.warn(`Restarting the Copilot CLI in ${Math.round(delay / 1000)}s.`);
      await Bun.sleep(delay);
    }
    lifetime.startedAt = Date.now();
    const client = new CopilotClient({
      mode: "coding-agent",
      runtime: RuntimeConnection.forSpawnedStdio({ path, env: userEnvironment() }),
    });
    lifetimes.set(client, lifetime);
    await client.start();
    watchCliProcess(client, lifetime);
    await registerComputerUse(client).catch((error) =>
      console.warn("Copilot is running without computer use.", error),
    );
    return client;
  })();
  const entry: Shared = { started, lifetime };
  copilotClients.set("shared", entry);
  void started
    .then((client) => (entry.client = client))
    .catch((error: unknown) => {
      console.error("The Copilot CLI failed to start.", error);
      retire(lifetime, error instanceof Error ? error : new Error(String(error)));
    });
  return started;
}

/** The lifetime of a client this module started, so its sessions can follow it. */
export function copilotClientLifetime(client: CopilotClient): CopilotClientLifetime | undefined {
  const lifetime = lifetimes.get(client);
  if (!lifetime) return;
  return {
    lost: lifetime.lost.promise,
    disconnected(error) {
      if (lifetime.retired) return true;
      if (!(error instanceof Error && DISCONNECTED.test(error.message))) return false;
      disconnect(client, lifetime, error.message);
      return true;
    },
  };
}

/** The SDK's typed RPC is available only while its connection is open. */
function isConnected(client: CopilotClient): boolean {
  try {
    return !!client.rpc;
  } catch {
    return false;
  }
}

function disconnect(client: CopilotClient, lifetime: Lifetime, detail: string) {
  console.error(`The Copilot CLI connection closed (${detail}); replacing the CLI.`);
  retire(lifetime, new Error("The Copilot CLI disconnected."), client);
}

/** Drop a dead client so the next caller spawns a fresh CLI, and tell its sessions. */
function retire(lifetime: Lifetime, reason: Error, client?: CopilotClient) {
  if (lifetime.retired) return;
  lifetime.retired = true;
  if (copilotClients.get("shared")?.lifetime === lifetime) copilotClients.delete("shared");
  const now = Date.now();
  crashes.streak = now - lifetime.startedAt < STABLE_MS ? crashes.streak + 1 : 1;
  crashes.at = now;
  lifetime.lost.resolve(reason);
  // Kills a CLI whose connection closed while it kept running, and releases the SDK's state.
  void client?.forceStop().catch(() => {});
}

/** Repeated crashes back off, so a CLI that won't stay up doesn't spin. */
function respawnDelay(): number {
  if (crashes.streak === 0) return 0;
  const delay = RESPAWN_DELAYS_MS[Math.min(crashes.streak, RESPAWN_DELAYS_MS.length) - 1]!;
  return Math.max(0, crashes.at + delay - Date.now());
}

// Workaround seen through SDK 2.0.5: the client exposes neither its CLI process nor an event when
// that process exits, so read its private child process to log why the CLI died and retire it at
// once. Remove when the SDK reports runtime exits.
function watchCliProcess(client: CopilotClient, lifetime: Lifetime) {
  const cli = (client as unknown as { cliProcess?: ChildProcess | null }).cliProcess;
  if (!cli) return;
  let stderr = "";
  cli.stderr?.on("data", (data: Buffer) => {
    stderr = (stderr + data.toString()).slice(-STDERR_TAIL_CHARACTERS);
  });
  cli.once("exit", (code, signal) => {
    if (lifetime.retired) return;
    const status = signal ? `signal ${signal}` : `code ${code}`;
    const seconds = Math.round((Date.now() - lifetime.startedAt) / 1000);
    console.error(
      `The Copilot CLI (pid ${cli.pid}) exited with ${status} after ${seconds}s.` +
        (stderr.trim() ? `\nIts stderr ended with:\n${stderr.trimEnd()}` : " It wrote no stderr."),
    );
    retire(lifetime, new Error(`The Copilot CLI exited with ${status}.`), client);
  });
}

// Workaround seen through CLI 1.0.117: headless servers register none of the CLI's bundled
// plugins. Register the running version's computer-use plugin, and the CLI applies the user's
// opt-in itself. It ignores a missing folder. Remove when headless servers load bundled plugins.
async function registerComputerUse(client: CopilotClient): Promise<void> {
  const { version } = await client.getStatus();
  const pkg = join(homedir(), "Library/Caches/copilot/pkg", `${process.platform}-${process.arch}`);
  await client.rpc.plugins.builtin.set({ paths: [join(pkg, version, "plugins/computer-use")] });
}

/** Run the installed CLI, which Settings also reports and updates. */
function resolveCopilotCliPath(): string {
  const copilotBin = Bun.which("copilot");
  if (!copilotBin) {
    throw new Error(
      "Could not find `copilot` on PATH. Install it globally with `npm i -g @github/copilot`.",
    );
  }
  return realpathSync(copilotBin);
}
