import { expect, test } from "bun:test";
import { applySessionEvent, createInitialSessionState } from "@sessions/model/reducer";
import type { SessionEvent } from "@sessions/model";
import { SessionTurnEndedError } from "@providers/server/provider";
import { OpenCodeClient } from "./client";
import { OpenCodeConnection } from "./connection";
import { projectHistory } from "./projector";
import type { OpenCodeEvent, StoredMessage } from "./protocol";
// Events and stored messages recorded from opencode 1.19.6.
import fixture from "./session.fixture.json";
// A reply that writes text, then calls a tool: the CLI closes the text after the call starts.
import textThenTool from "./text.fixture.json";

type Recorded = OpenCodeEvent | { type: "probe.mark"; name: string };
type Recording = {
  sessionId: string;
  events: Recorded[];
  messages: StoredMessage[];
  childMessages: Record<string, StoredMessage[]>;
};
const recordings = { ...fixture, text: textThenTool } as unknown as Record<
  keyof typeof fixture | "text",
  Recording
>;

/** A client whose requests are recorded rather than sent. */
class RecordingClient extends OpenCodeClient {
  requests: { path: string; body?: unknown }[] = [];
  constructor() {
    super("http://opencode.test", {});
  }
  override async request<T>(_method: string, path: string, body?: unknown): Promise<T> {
    this.requests.push({ path, body });
    return undefined as T;
  }
}

function connect(sessionId: string, allowUserQuestions = true) {
  const client = new RecordingClient();
  const connection = new OpenCodeConnection(client, {
    nativeId: sessionId,
    system: "Be brief.",
    allowUserQuestions,
    windows: new Map([["opencode/deepseek-v4.1-flash-free", 200_000]]),
    tools: { dispose() {} },
  });
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));
  return { client, connection, events };
}

/** Drive a connection with a recording, sending each prompt just before the CLI echoes it. */
async function replayLive({ sessionId, events: recorded }: Recording) {
  const { client, connection, events } = connect(sessionId);
  const sent = new Set<string>();
  let stopping: Promise<void> | undefined;
  for (const event of recorded) {
    if (event.type === "probe.mark") {
      if (event.name === "terminal") connection.terminate("other");
      continue;
    }
    if (event.type === "message.part.updated") {
      const { part } = event.properties;
      const user = recorded.some(
        (other) =>
          other.type === "message.updated" &&
          other.properties.info.id === part.messageID &&
          other.properties.info.role === "user",
      );
      if (user && part.sessionID === sessionId && part.type === "text" && !sent.has(part.id)) {
        sent.add(part.id);
        const images = recorded.flatMap((other) =>
          other.type === "message.part.updated" &&
          other.properties.part.type === "file" &&
          other.properties.part.messageID === part.messageID
            ? [other.properties.part]
            : [],
        );
        await connection.send({
          role: "user",
          content: part.text,
          clientId: part.id,
          attachments: images.map(({ mime, url }) => ({
            mimeType: mime,
            base64: url.split(",")[1]!,
          })),
        });
        if (part.text.includes("finish tool")) connection.terminate("finish");
      }
    }
    if (event.type === "session.error") stopping = connection.abort();
    client.receive(event);
    if (event.type === "question.asked")
      await connection.answerQuestion({
        requestId: `opencode:${event.properties.id}:0`,
        answer: "Blue",
        wasFreeform: false,
      });
  }
  await stopping;
  return { client, connection, events };
}

const reduce = (events: SessionEvent[]) =>
  events.reduce(applySessionEvent, createInitialSessionState());

/** Transcript messages without what only a live submission has. */
const messages = (events: SessionEvent[]) =>
  reduce(events).messages.map((message) =>
    JSON.parse(JSON.stringify(message, (key, value) => (key === "clientId" ? undefined : value))),
  );

test.each(["tools", "files", "patch", "text"] as const)(
  "a live %s session reads back the same",
  async (name) => {
    const recording = recordings[name];
    const { events } = await replayLive(recording);
    const history = projectHistory(
      recording.sessionId,
      recording.messages,
      recording.childMessages,
    );

    expect(messages(history)).toEqual(messages(events));
    expect(reduce(history).todos).toEqual(reduce(events).todos);
    expect(reduce(events).status).toBe("idle");
  },
);

test("steered and stopped turns end once, despite the CLI's extra idle", async () => {
  const { events } = await replayLive(recordings.tools);

  // Six prompts started five turns; the steer joined one of them.
  expect(events.filter(({ type }) => type === "end")).toEqual(
    Array(5).fill({ type: "end", reason: "idle" }),
  );
});

test("native tools read as Toy Box's own, a subagent's under its agent call", async () => {
  const { sessionId, messages: stored, childMessages } = recordings.tools;
  const starts = projectHistory(sessionId, stored, childMessages).flatMap((event) =>
    event.type === "tool_start" ? [event] : [],
  );

  expect(starts.map(({ toolName }) => toolName)).toEqual([
    "read_channel",
    "bash",
    "ask_user",
    "agent",
    "bash",
    "bash",
    "bash",
  ]);
  expect(starts[4]!.parentToolCallId).toBe(starts[3]!.toolCallId);
  expect(
    reduce(projectHistory(sessionId, stored, childMessages))
      .messages.flatMap((message) =>
        message.role === "assistant" ? (message.toolCalls ?? []) : [],
      )
      .find(({ name }) => name === "ask_user")?.question,
  ).toMatchObject({ question: "Which colour?", state: "answered", answer: "Blue" });
});

test("edits carry a diff, and a failing command or read fails its call", () => {
  const { sessionId, messages: stored } = recordings.files;
  const state = reduce(projectHistory(sessionId, stored));
  const calls = state.messages.flatMap((message) =>
    message.role === "assistant" ? (message.toolCalls ?? []) : [],
  );

  expect(calls.map(({ name, result }) => [name, result?.success])).toEqual([
    ["read", true],
    ["edit", true],
    ["create", true],
    ["bash", false],
    ["read", false],
    ["finish", true],
  ]);
  expect(calls[0]!.result!.content).toBe("alpha\nbeta\ngamma");
  expect(state.diff?.total).toEqual({ added: 1, removed: 1 });
  expect(state.todos.map(({ title, status }) => [title, status])).toEqual([
    ["Edit notes", "in_progress"],
    ["Report", "pending"],
  ]);
});

test("a patch of several files keeps each file's own change", () => {
  const { sessionId, messages: stored } = recordings.patch;

  expect(reduce(projectHistory(sessionId, stored)).diff?.byFile).toEqual([
    { path: "/tmp/project/a.txt", diff: { added: 1, removed: 1 } },
    { path: "/tmp/project/b.txt", diff: { added: 0, removed: 2 } },
    { path: "/tmp/project/c.txt", diff: { added: 1, removed: 0 } },
  ]);
});

test("a terminal tool stops the turn once its result is recorded, without an error", async () => {
  const { client, events } = await replayLive(recordings.files);

  expect(client.requests.filter(({ path }) => path.endsWith("/abort")).length).toBeGreaterThan(0);
  expect(events.filter(({ type }) => type === "end")).toEqual(
    Array(3).fill({ type: "end", reason: "idle" }),
  );
});

test("a steer that finds no running turn is handed back to start the next one", async () => {
  const { client, connection } = connect("ses_1");

  await expect(
    connection.send({ role: "user", content: "Hi", clientId: "a", immediate: true }),
  ).rejects.toBeInstanceOf(SessionTurnEndedError);
  expect(client.requests).toEqual([]);
});

const status = (sessionID: string, type: "busy" | "retry"): OpenCodeEvent => ({
  type: "session.status",
  properties: { sessionID, status: { type } },
});

test("an idle left over from the last turn doesn't end the next one", async () => {
  const { client, connection, events } = connect("ses_1");
  await connection.send({ role: "user", content: "Hi", clientId: "a" });
  client.receive({ type: "session.idle", properties: { sessionID: "ses_1" } });
  expect(events).toEqual([]);

  client.receive(status("ses_1", "busy"));
  client.receive({
    type: "session.error",
    properties: {
      sessionID: "ses_1",
      error: { name: "UnknownError", data: { message: "Model not found: opencode/nope." } },
    },
  });
  client.receive({ type: "session.idle", properties: { sessionID: "ses_1" } });
  // The prompt was never echoed, so more work may follow; its failure then ends the turn.
  client.receive({
    type: "session.error",
    properties: { sessionID: "ses_1", error: { name: "UnknownError", data: { message: "No." } } },
  });
  expect(events).toMatchObject([
    { type: "user_message", content: "Hi", clientId: "a" },
    { type: "end", reason: "error", error: "No." },
  ]);
});

test("an unattended session's question is refused, and a native approval is granted", () => {
  const { client, events } = connect("ses_1", false);
  client.receive({
    type: "question.asked",
    properties: {
      id: "que_1",
      sessionID: "ses_1",
      questions: [{ question: "Name?" }],
      tool: { messageID: "msg_1", callID: "call_1" },
    },
  });
  client.receive({ type: "permission.asked", properties: { id: "per_1", sessionID: "ses_1" } });

  expect(client.requests.map(({ path }) => path)).toEqual([
    "/question/que_1/reject",
    "/permission/per_1/reply",
  ]);
  expect(events).toEqual([]);
});

test("a retiring process closes once its turn ends", async () => {
  const { client, connection } = connect("ses_1");
  await connection.send({ role: "user", content: "Hi", clientId: "a" });
  const closing = client.closeWhenIdle();
  expect(client.closed).toBe(false);

  client.receive(status("ses_1", "busy"));
  client.receive({
    type: "message.updated",
    properties: { info: { id: "msg_1", sessionID: "ses_1", role: "user", time: { created: 1 } } },
  });
  client.receive({
    type: "message.part.updated",
    properties: {
      part: { id: "prt_1", messageID: "msg_1", sessionID: "ses_1", type: "text", text: "Hi" },
    },
  });
  client.receive({ type: "session.idle", properties: { sessionID: "ses_1" } });
  await closing;
  expect(client.closed).toBe(true);
});
