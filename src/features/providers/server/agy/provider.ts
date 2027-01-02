import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderSubscription } from "@providers/model";
import type { SessionConfiguration, SessionProvider } from "@providers/server/provider";
import { findCli } from "@providers/server/cli";
import { serveTools, stopToolServer } from "@providers/server/toolServer";
import type { SessionSkill } from "@sessions/model";
import { userEnvironment } from "@/shared/server/userEnvironment";
import { AgyClient, replaceOutdatedAgyClients, stopAgyClients } from "./client";
import { AgyConnection } from "./connection";
import {
  listAgySessions,
  readAgyHistory,
  readCreatedAt,
  transcriptModifiedAt,
  type AgySession,
} from "./history";
import { nativeModelId, parseModelId, parseModels } from "./models";

export const agyProvider: SessionProvider = {
  id: "agy",
  name: "Google Antigravity",
  async isSignedIn() {
    return (await runAgy(["login", "--status"])).exitCode === 0;
  },
  async listModels() {
    return parseModels(await readAgy(["models"]));
  },
  async readSubscription() {
    return toSubscription(JSON.parse(await readAgy(["usage", "--json"])));
  },
  listSkills: (_directory, skillDirectories) => listSkills(skillDirectories),
  async listSessions(limit) {
    const sessions = await withClient(listAgySessions);
    sessions.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    return Promise.all(sessions.slice(0, limit).map(toSession));
  },
  async readSession(nativeId) {
    const sessions = await withClient(listAgySessions);
    const session = sessions.find((candidate) => candidate.sessionId === nativeId);
    return session && toSession(session);
  },
  readHistory: readAgyHistory,
  create: (_sessionId, configuration) => connect(undefined, configuration),
  resume: connect,
  async isHistoryCurrent(nativeId, capturedAt) {
    const modifiedAt = await transcriptModifiedAt(nativeId);
    return modifiedAt !== undefined && modifiedAt < capturedAt;
  },
  async rename(_nativeId, _name, automatic) {
    // The CLI titles conversations itself and offers no way to set one.
    if (automatic) return false;
    throw new Error("Antigravity does not support renaming sessions.");
  },
  async rewind() {
    throw new Error("Antigravity does not support rewind.");
  },
  async delete(nativeId) {
    // Flags precede IDs; anything after an ID is read as another one.
    const { exitCode, output } = await runAgy(["conversations", "clean", "--yes", nativeId]);
    if (exitCode && !output.includes(`"${nativeId}" not found`)) throw new Error(output.trim());
  },
  adoptInstalledVersion: replaceOutdatedAgyClients,
  async stop() {
    await stopAgyClients();
    await stopToolServer();
  },
};

/** Attach a process to a new session, or to `nativeId`. */
async function connect(
  nativeId: string | undefined,
  configuration: SessionConfiguration,
): Promise<AgyConnection> {
  const client = await AgyClient.start(configuration.directory);
  let connection: AgyConnection | undefined;
  const tools = serveTools({
    tools: configuration.tools,
    onTerminal: (name) => connection?.terminate(name),
    // A deferred tool costs the model a file read to learn its schema, so every one is loaded.
    toolMeta: { "antigravity/alwaysLoad": true },
  });
  try {
    const setup = {
      cwd: configuration.directory,
      mcpServers: [
        {
          type: "http" as const,
          name: "toybox",
          url: tools.url,
          headers: [{ name: "Authorization", value: tools.authorization }],
        },
      ],
      _meta: {
        antigravity: { systemPrompt: { append: await systemPrompt(configuration) } },
      },
    };
    let sessionId = nativeId;
    let currentModelId: string | undefined;
    if (sessionId) {
      const result = await client.request("session/resume", { ...setup, sessionId });
      currentModelId = result.models?.currentModelId;
    } else {
      const result = await client.request("session/new", setup);
      sessionId = result.sessionId;
      currentModelId = result.models?.currentModelId;
    }
    connection = new AgyConnection(
      client,
      sessionId,
      currentModelId ? parseModelId(currentModelId) : undefined,
      configuration.allowUserQuestions,
      tools,
    );
    const { model } = configuration;
    if (model && nativeModelId(model) !== currentModelId) await connection.setModel(model);
    return connection;
  } catch (error) {
    tools.dispose();
    await client.close();
    throw error;
  }
}

async function systemPrompt({
  directory,
  instructions,
  skillDirectories,
  allowUserQuestions,
}: SessionConfiguration): Promise<string> {
  return [
    instructions,
    `This session's working directory is ${directory}. Resolve relative paths against it.`,
    "Toy Box tools are provided by the toybox MCP server. A successful terminal tool completes your turn; do not take further actions after it.",
    ...(allowUserQuestions ? [] : ["This session runs unattended: never ask the user a question."]),
    ...(await listSkills(skillDirectories)).map(
      (skill) =>
        `Skill ${skill.name}: ${skill.description}. Read ${skill.path} when this skill applies.`,
    ),
  ].join("\n\n");
}

/** Toy Box's own skills; the CLI discovers the owner's without reporting them. */
async function listSkills(skillDirectories: readonly string[]): Promise<SessionSkill[]> {
  const skills: SessionSkill[] = [];
  for (const root of skillDirectories) {
    const path = join(root, "SKILL.md");
    const file = Bun.file(path);
    if (!(await file.exists())) continue;
    const frontmatter = (await file.text()).match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
    const { name, description = "" } = (Bun.YAML.parse(frontmatter) ?? {}) as Partial<SessionSkill>;
    if (name) skills.push({ name, description, path, type: "global" });
  }
  return skills;
}

async function withClient<T>(read: (client: AgyClient) => Promise<T>): Promise<T> {
  const client = await AgyClient.start();
  try {
    return await read(client);
  } finally {
    await client.close();
  }
}

async function toSession({ sessionId, cwd, title, updatedAt }: AgySession) {
  const updated = new Date(updatedAt ?? 0);
  return {
    nativeId: sessionId,
    title: title ?? "",
    createdAt: (await readCreatedAt(sessionId)) ?? updated,
    updatedAt: updated,
    context: { directory: cwd },
  };
}

async function runAgy(args: string[]) {
  const executable = findCli("agy");
  if (!executable) throw new Error("Could not find agy.");
  const child = Bun.spawn([executable, ...args], {
    cwd: homedir(),
    env: userEnvironment(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, output: stdout + stderr };
}

async function readAgy(args: string[]): Promise<string> {
  const { exitCode, stdout, output } = await runAgy(args);
  if (exitCode) throw new Error(output.trim() || `agy ${args[0]} failed.`);
  return stdout;
}

type AgyUsage = {
  command?: {
    data?: {
      groups?: {
        name: string;
        buckets: { window: string; remaining_fraction: number; reset_time?: string }[];
      }[];
    };
  };
};

/** Each model group meters its own windows. The report names no plan. */
function toSubscription({ command }: AgyUsage): ProviderSubscription | undefined {
  const limits = (command?.data?.groups ?? []).flatMap((group) =>
    group.buckets.map(({ window, remaining_fraction, reset_time }) => ({
      name: `${window.charAt(0).toUpperCase()}${window.slice(1)} ${group.name}`,
      usedPercent: Math.round((1 - remaining_fraction) * 100),
      ...(reset_time ? { resetsAt: Date.parse(reset_time) } : {}),
    })),
  );
  return limits.length ? { plan: "Antigravity", limits } : undefined;
}
