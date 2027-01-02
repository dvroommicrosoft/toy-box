import { expect, test } from "bun:test";
import { SessionTurnEndedError } from "@providers/server/provider";
import { applySessionEvent, createInitialSessionState } from "@sessions/model/reducer";
import type { SessionEvent } from "@sessions/model";
import { AgyClient } from "./client";
import { AgyConnection } from "./connection";
import { parseTranscript, projectReplay } from "./history";
import type { SessionUpdate } from "./protocol";
// Wire traffic and transcript steps recorded from agy 1.6.7.
import fixture from "./session.fixture.json";

type Wire = {
  dir: string;
  message: {
    id?: string | number;
    method?: string;
    params?: { prompt?: { text: string }[]; modelId?: string };
    result?: unknown;
  };
};

/** Drive a connection with the recorded traffic, returning what it emitted and wrote. */
async function replayLive(sessionId: string, wire: Wire[]) {
  const written: { id?: number; method?: string; result?: unknown }[] = [];
  const client = new AgyClient(
    (line) => written.push(JSON.parse(line)),
    async () => {},
  );
  const connection = new AgyConnection(client, sessionId, undefined, false, { dispose() {} });
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));
  const ids = new Map<string | number, number>();
  let stopping: Promise<void> | undefined;
  for (const { dir, message } of wire) {
    if (dir === "out" && message.method === "session/prompt") {
      const running = events.findLast((e) => e.type === "status" || e.type === "end");
      await connection.send({
        role: "user",
        content: message.params!.prompt![0]!.text,
        clientId: `${message.id}`,
        ...(running?.type === "status" ? { immediate: true as const } : {}),
      });
      ids.set(message.id!, written.at(-1)!.id!);
    } else if (dir === "out" && message.method === "session/cancel") {
      stopping = connection.abort();
    } else if (dir === "in") {
      const id = message.method ? message.id : ids.get(message.id!);
      client.receive(`${JSON.stringify({ ...message, id })}\n`);
      await Bun.sleep(0);
    }
  }
  await stopping;
  await connection.disconnect();
  return { events, written };
}

function transcript(session: (typeof fixture)[keyof typeof fixture]) {
  return parseTranscript(session.transcript.map((step) => JSON.stringify(step)).join("\n"));
}

const messages = (events: SessionEvent[]) =>
  events
    .reduce(applySessionEvent, createInitialSessionState())
    .messages.map((message) =>
      JSON.parse(
        JSON.stringify(message, (key, value) =>
          key === "timestamp" || key === "clientId" ? undefined : value,
        ),
      ),
    );

test.each(["tools", "question"] as const)("a live %s session reads back the same", async (name) => {
  const session = fixture[name];
  const live = await replayLive(session.sessionId, session.live as Wire[]);
  const history = projectReplay(session.replay as SessionUpdate[], transcript(session));

  expect(messages(history)).toEqual(messages(live.events));
  expect(messages(live.events).length).toBeGreaterThan(1);
});

test("a steered turn ends once, and Stop cancels the running one", async () => {
  const { sessionId, live } = fixture.tools;
  const { events, written } = await replayLive(sessionId, live as Wire[]);

  // Four prompts started turns; the steer joined one of them.
  expect(events.filter((event) => event.type === "end")).toEqual(
    Array(4).fill({ type: "end", reason: "idle" }),
  );
  expect(written.filter(({ method }) => method === "session/cancel")).toHaveLength(1);
});

test("a steer that finds no running turn reports the turn ended, and starts nothing", async () => {
  const written: { method?: string }[] = [];
  const client = new AgyClient(
    (line) => written.push(JSON.parse(line)),
    async () => {},
  );
  const connection = new AgyConnection(client, "agy-ended", undefined, false, { dispose() {} });
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));

  await expect(
    connection.send({ role: "user", clientId: "late", content: "Late", immediate: true }),
  ).rejects.toBeInstanceOf(SessionTurnEndedError);
  expect(written).toEqual([]);
  expect(events).toEqual([]);

  await connection.send({ role: "user", clientId: "late", content: "Late" });
  expect(written).toMatchObject([{ method: "session/prompt" }]);
  await connection.disconnect();
});

test("history takes times and the model from the transcript", () => {
  const history = projectReplay(fixture.tools.replay as SessionUpdate[], transcript(fixture.tools));

  expect(history.slice(0, 2)).toMatchObject([
    { type: "user_message", timestamp: fixture.tools.transcript[0]!.created_at },
    { type: "model_changed", model: { name: "gemini-helium", reasoningEffort: "low" } },
  ]);
  expect(history.filter((event) => event.type === "tool_start").map((e) => e.toolName)).toEqual([
    "read",
    "edit",
    "bash",
    "read_channel",
    "read",
    "lookup_code",
    "fail_tool",
    "bash",
    "bash",
  ]);
});
