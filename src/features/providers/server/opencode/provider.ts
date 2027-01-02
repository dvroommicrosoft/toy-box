import type { SessionConfiguration, SessionProvider } from "@providers/server/provider";
import { SessionNotFoundError } from "@providers/server/provider";
import { serveTools, stopToolServer } from "@providers/server/toolServer";
import type { SessionSkill } from "@sessions/model";
import {
  OpenCodeClient,
  replaceOutdatedClients,
  stopClients,
  withFreshClient,
  withReader,
} from "./client";
import { isDefaultTitle, OpenCodeConnection } from "./connection";
import { contextWindows, isSignedIn, toModelConfiguration, toModels } from "./models";
import { childSessionId, projectHistory } from "./projector";
import type { NativeProvider, OpenCodeSession, StoredMessage } from "./protocol";

/** The CLI lists 100 sessions unless told otherwise. */
const ALL_SESSIONS = 1_000_000;
/** A Toy Box tool can wait on other sessions, so its call gets a day. */
const TOOL_TIMEOUT = 86_400_000;

export const opencodeProvider: SessionProvider = {
  id: "opencode",
  name: "OpenCode",
  async isSignedIn() {
    return isSignedIn(await withFreshClient({}, readProviders));
  },
  async listModels() {
    return toModels(await withFreshClient({}, readProviders));
  },
  // OpenCode runs on the owner's API keys, which have no subscription to read.
  async readSubscription() {
    return undefined;
  },
  async listSkills(directory, skillDirectories) {
    const skills = await withFreshClient({ directory, skillDirectories }, (client) =>
      client.request<{ name: string; description?: string; location: string }[]>("GET", "/skill"),
    );
    return skills.map(({ name, description = "", location }): SessionSkill => ({
      name,
      description,
      path: location,
      type: directory && location.startsWith(`${directory}/`) ? "project" : "global",
    }));
  },
  async listSessions(limit = ALL_SESSIONS) {
    const sessions = await withReader((client) =>
      client.request<OpenCodeSession[]>("GET", `/experimental/session?roots=true&limit=${limit}`),
    );
    return sessions.map(toSession);
  },
  async readSession(nativeId) {
    return toSession(
      await withReader((client) => client.request<OpenCodeSession>("GET", `/session/${nativeId}`)),
    );
  },
  readHistory: (nativeId) =>
    withReader(async (client) => {
      const messages = await readMessages(client, nativeId);
      return projectHistory(nativeId, messages, await readChildren(client, messages));
    }),
  create: (_sessionId, configuration) => connect(undefined, configuration),
  resume: connect,
  isHistoryCurrent: (nativeId, capturedAt) =>
    withReader(async (client) => {
      const [session, [last]] = await Promise.all([
        client.request<OpenCodeSession>("GET", `/session/${nativeId}`),
        client.request<StoredMessage[]>("GET", `/session/${nativeId}/message?limit=1`),
      ]);
      if (!last) return session.time.updated < capturedAt;
      // The session's own time moves with each prompt, not with the answer.
      const { info } = last;
      const changed = info.role === "assistant" ? info.time.completed : info.time.created;
      return changed !== undefined && Math.max(changed, session.time.updated) < capturedAt;
    }),
  async rename(nativeId, title) {
    await withReader((client) => client.request("PATCH", `/session/${nativeId}`, { title }));
    return true;
  },
  rewind: (nativeId, timestamp) =>
    withReader(async (client) => {
      const messages = await readMessages(client, nativeId);
      const start = messages.findIndex(
        ({ info }) => info.role === "user" && info.time.created === Date.parse(timestamp),
      );
      if (start < 0) throw new Error("That message is no longer available to rewind.");
      // The CLI's own revert also rolls back files. From the end, a failure leaves a whole history.
      for (const { info } of messages.slice(start).reverse())
        await client.request("DELETE", `/session/${nativeId}/message/${info.id}`);
    }),
  async delete(nativeId) {
    await withReader((client) => client.request("DELETE", `/session/${nativeId}`)).catch(
      (error) => {
        if (!(error instanceof SessionNotFoundError)) throw error;
      },
    );
  },
  adoptInstalledVersion: replaceOutdatedClients,
  async stop() {
    await stopClients();
    await stopToolServer();
  },
};

/** Attach a process to a new session, or to `nativeId`. */
async function connect(
  nativeId: string | undefined,
  configuration: SessionConfiguration & { name?: string },
): Promise<OpenCodeConnection> {
  const { directory, allowUserQuestions, skillDirectories } = configuration;
  const client = await OpenCodeClient.start({ directory, allowUserQuestions, skillDirectories });
  let connection: OpenCodeConnection | undefined;
  const tools = serveTools({
    tools: configuration.tools,
    onTerminal: (name) => connection?.terminate(name),
  });
  try {
    await client.subscribe();
    // Added here rather than in the configuration, which the agent's shell can read.
    const servers = await client.request<Record<string, { status: string; error?: string }>>(
      "POST",
      "/mcp",
      {
        name: "toybox",
        config: {
          type: "remote",
          url: tools.url,
          headers: { Authorization: tools.authorization },
          oauth: false,
          timeout: TOOL_TIMEOUT,
        },
      },
    );
    const { status, error } = servers.toybox ?? { status: "missing" };
    if (status !== "connected")
      throw new Error(`OpenCode could not connect Toy Box's tools: ${error ?? status}.`);
    const session = nativeId
      ? await client.request<OpenCodeSession>("GET", `/session/${nativeId}`)
      : await client.request<OpenCodeSession>("POST", "/session", { title: configuration.name });
    const { model } = session;
    const windows = new Map<string, number>();
    connection = new OpenCodeConnection(client, {
      nativeId: session.id,
      model:
        configuration.model ?? (model && toModelConfiguration({ ...model, modelID: model.id })),
      system: systemPrompt(configuration),
      allowUserQuestions,
      windows,
      tools,
    });
    // The CLI can take seconds to load its catalog, which only context usage needs.
    void readProviders(client)
      .then((providers) => {
        for (const [name, size] of contextWindows(providers)) windows.set(name, size);
      })
      .catch((reason) => {
        if (!client.closed) console.error(reason);
      });
    return connection;
  } catch (error) {
    tools.dispose();
    await client.close();
    throw error;
  }
}

function systemPrompt({ instructions, allowUserQuestions }: SessionConfiguration): string {
  return [
    instructions,
    "Toy Box tools are provided by the toybox MCP server. A successful terminal tool completes your turn; do not take further actions after it.",
    ...(allowUserQuestions ? [] : ["This session runs unattended: never ask the user a question."]),
  ].join("\n\n");
}

async function readProviders(client: OpenCodeClient): Promise<NativeProvider[]> {
  return (await client.request<{ providers: NativeProvider[] }>("GET", "/config/providers"))
    .providers;
}

function readMessages(client: OpenCodeClient, sessionId: string): Promise<StoredMessage[]> {
  return client.request("GET", `/session/${sessionId}/message`);
}

/** Read the messages of every subagent that `messages` started, and of theirs. */
async function readChildren(
  client: OpenCodeClient,
  messages: readonly StoredMessage[],
): Promise<Record<string, StoredMessage[]>> {
  const ids = messages.flatMap(({ parts }) =>
    parts.flatMap((part) => (part.type === "tool" ? (childSessionId(part) ?? []) : [])),
  );
  const entries = await Promise.all(
    // One call can resume an earlier subagent.
    [...new Set(ids)].map(async (id) => {
      const stored = await readMessages(client, id).catch((error): StoredMessage[] => {
        if (error instanceof SessionNotFoundError) return [];
        throw error;
      });
      return [[id, stored] as const, ...Object.entries(await readChildren(client, stored))];
    }),
  );
  return Object.fromEntries(entries.flat());
}

function toSession({ id, title, directory, time }: OpenCodeSession) {
  return {
    nativeId: id,
    title: isDefaultTitle(title) ? "" : title,
    createdAt: new Date(time.created),
    updatedAt: new Date(time.updated),
    context: { directory },
  };
}
