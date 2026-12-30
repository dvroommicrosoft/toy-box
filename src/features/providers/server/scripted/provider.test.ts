import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import {
  applySessionEvent,
  createInitialSessionState,
  replaySessionHistory,
} from "@sessions/model/reducer";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import type { SessionConfiguration, SessionConnection } from "@providers/server/provider";
import { scriptedProvider } from "./provider";
import { parseScript } from "./connection";

const MODEL = { provider: "scripted", name: "scripted" };
let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(os.tmpdir(), "scripted-"));
  spyOn(os, "homedir").mockReturnValue(home);
});
afterEach(async () => {
  mock.restore();
  await rm(home, { recursive: true, force: true });
});

function configuration(tools: SessionConfiguration["tools"] = []): SessionConfiguration {
  return {
    model: MODEL,
    directory: home,
    allowUserQuestions: false,
    tools,
    instructions: "",
    skillDirectories: [],
  };
}

/** Sends one message and collects the turn's live events through its end. */
async function play(connection: SessionConnection, content: string): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  const ended = Promise.withResolvers<void>();
  const unsubscribe = connection.onEvent((event) => {
    events.push(event);
    if (event.type === "end") ended.resolve();
  });
  const message: SessionMessage = { role: "user", content, clientId: crypto.randomUUID() };
  await connection.send(message);
  await ended.promise;
  unsubscribe();
  return events;
}

// toEqual ignores undefined properties, so this matches events as history records them.
const withoutClientIds = <T extends object>(values: T[]) =>
  values.map((value) => ({ ...value, clientId: undefined }) as T);

test("a turn calls session tools live and replays the same transcript from history", async () => {
  const calls: unknown[] = [];
  const connection = await scriptedProvider.create("s1", {
    ...configuration([
      {
        name: "read_channel",
        handler: async (args) => {
          calls.push(args);
          return "No new messages.";
        },
      },
      {
        name: "post",
        handler: async () => {
          throw new Error("Channel is archived.");
        },
      },
    ]),
    name: "Scripted session",
  });

  const live = await play(
    connection,
    'hello\n/tool read_channel {"detail":"full"}\n/tool post\n/tool missing',
  );

  expect(calls).toEqual([{ detail: "full" }]);
  const tools = live.filter((event) => event.type === "tool_start" || event.type === "tool_end");
  expect(tools.map((event) => (event.type === "tool_start" ? event.toolName : event))).toEqual([
    "read_channel",
    expect.objectContaining({ success: true, result: "No new messages." }),
    "post",
    expect.objectContaining({ success: false, result: "Channel is archived." }),
    "missing",
    expect.objectContaining({ success: false, result: "Unknown tool: missing." }),
  ]);
  expect(live[0]).toEqual({ type: "model_changed", model: MODEL });
  expect(live.at(-1)).toEqual({ type: "end", reason: "idle" });

  const history = await scriptedProvider.readHistory("s1");
  expect(history).toEqual(withoutClientIds(live));
  const watched = live.reduce(applySessionEvent, createInitialSessionState());
  expect(withoutClientIds(watched.messages)).toEqual(replaySessionHistory(history).messages);
  expect(await scriptedProvider.listSessions()).toEqual([
    expect.objectContaining({
      nativeId: "s1",
      title: "Scripted session",
      context: { directory: home },
    }),
  ]);
});

test("a resumed session keeps its recorded model until it switches", async () => {
  await (await scriptedProvider.create("s2", configuration())).disconnect();
  await play(await scriptedProvider.resume("s2", configuration()), "first");

  const resumed = await scriptedProvider.resume("s2", { ...configuration(), model: undefined });
  expect((await play(resumed, "second")).map(({ type }) => type)).toEqual([
    "user_message",
    "assistant_message",
    "end",
  ]);
  const switched = { ...MODEL, reasoningEffort: "high" };
  await resumed.setModel(switched);
  expect((await play(resumed, "third"))[0]).toEqual({ type: "model_changed", model: switched });
});

test("a missing history is not found", async () => {
  expect(await scriptedProvider.readSession("gone")).toBeUndefined();
  await expect(scriptedProvider.readHistory("gone")).rejects.toThrow("Session not found: gone.");
  await expect(scriptedProvider.delete("gone")).resolves.toBeUndefined();
});

test("scripts echo plain lines together and explain invalid tool arguments", () => {
  expect(parseScript('one\n\ntwo\n/tool read {"path":"a"}\n/tool read [1]\n/tool read {')).toEqual([
    { type: "say", content: "one\n\ntwo" },
    { type: "tool", name: "read", arguments: { path: "a" } },
    { type: "say", content: "Invalid arguments for read: arguments must be a JSON object" },
    { type: "say", content: expect.stringMatching(/^Invalid arguments for read: /) },
  ]);
});
