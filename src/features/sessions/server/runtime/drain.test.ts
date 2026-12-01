import { createStoredChannel } from "@channels/server/testFixtures";
import { describe, expect, mock, onTestFinished, spyOn, test } from "bun:test";
import { ChannelDatabase } from "@channels/server/database";
import { SessionNotFoundError, type SessionConnection } from "@providers/server/provider";
import type { SessionEvent, SessionMessage } from "@sessions/model";
import { createInitialSessionState } from "@sessions/model/reducer";
import { openTestDatabase } from "@/server/testFixtures";
import * as sdk from "../providers";
import * as registry from "../state/registry";
import * as snapshots from "../state/snapshots";
import { deleteSessionActivity, getSessionActivity } from "../state/activity";
import { resumeInterruptedSessions } from "../startup";
import { deleteSessionFiles } from "../artifacts";
import {
  abortSession,
  deliverSessionMessage,
  drainSessions,
  getSessionSnapshot,
  isSessionRunning,
} from "./index";

async function setup(options?: { lead?: true }) {
  let sessionId = `drain-${crypto.randomUUID()}`;
  const db = await openTestDatabase();
  onTestFinished(async () => {
    try {
      await abortSession(sessionId);
      registry.evictConnectionIfStale(sessionId, new SessionNotFoundError(sessionId));
      snapshots.evictCachedSnapshot(sessionId);
      deleteSessionActivity(sessionId);
      await deleteSessionFiles(sessionId);
    } finally {
      restartedServer();
      mock.restore();
    }
  });
  spyOn(snapshots, "loadSessionSnapshot").mockImplementation(async () =>
    createInitialSessionState(),
  );
  const handles: ReturnType<typeof makeSession>[] = [];
  const connect = async () => {
    const handle = makeSession();
    handles.push(handle);
    return handle.connection;
  };
  const resume = spyOn(sdk, "resumeSession").mockImplementation(connect);
  if (options?.lead) {
    const channel = await createStoredChannel(new ChannelDatabase(db), {
      name: "Drain",
      purpose: "Verify restarts resume the lead.",
      model: { provider: "copilot", name: "gpt-5.5" },
    });
    sessionId = channel.id;
  }
  return { sessionId, resume, handles };
}

function makeSession() {
  let listener: ((event: SessionEvent) => void) | undefined;
  const emit = (event: SessionEvent) => listener?.(event);
  const send = mock(async (message: SessionMessage) =>
    emit(
      message.role === "user"
        ? { type: "user_message", content: message.content, clientId: message.clientId }
        : { type: "system_message", content: message.content, clientId: message.clientId },
    ),
  );
  const connection: SessionConnection = {
    nativeId: "test",
    onEvent: (next) => {
      listener = next;
      return () => {
        if (listener === next) listener = undefined;
      };
    },
    setModel: async () => {},
    answerQuestion: async () => false,
    abort: async () => {},
    rename: async () => true,
    send,
    disconnect: async () => {},
    rewind: async () => {},
  };
  return { connection, send, finish: () => emit({ type: "end", reason: "idle" }) };
}

/** A new process starts out admitting turns again. */
function restartedServer() {
  const drain = (globalThis as Record<symbol, { phase: string } | undefined>)[
    Symbol.for("toy-box.session-drain")
  ];
  if (drain) drain.phase = "running";
}

function sentSystemTypes(send: ReturnType<typeof makeSession>["send"], from = 0) {
  return send.mock.calls
    .slice(from)
    .map(([message]) => message)
    .flatMap((message) => (message.role === "system" ? [message.content.type] : []));
}

describe("Draining sessions", () => {
  test("an idle server drains at once", async () => {
    await setup();
    expect(await drainSessions(60_000)).toEqual({ interrupted: [] });
  });

  test("a running turn that finishes in time is not interrupted", async () => {
    const { sessionId, handles } = await setup();
    await deliverSessionMessage(sessionId, { content: "Work" });
    const drained = drainSessions(60_000);
    handles[0]!.finish();
    expect(await drained).toEqual({ interrupted: [] });
    expect(isSessionRunning(sessionId)).toBe(false);
  });

  test("a turn still running at the deadline resumes once, told the server restarted", async () => {
    const { sessionId, handles } = await setup();
    await deliverSessionMessage(sessionId, { content: "Work" });
    await deliverSessionMessage(sessionId, { content: "Then this" });
    expect(await drainSessions(0)).toEqual({ interrupted: [sessionId] });

    // The stop ends the old execution, and the new server boots with the records.
    await abortSession(sessionId);
    restartedServer();
    const sent = handles[0]!.send.mock.calls.length;
    await resumeInterruptedSessions();
    expect(sentSystemTypes(handles[0]!.send, sent)).toEqual(["server_restarted"]);
    expect(
      (await getSessionSnapshot(sessionId)).queuedMessages.map(({ content }) => content),
    ).toEqual(["Then this"]);

    await resumeInterruptedSessions();
    expect(handles[0]!.send.mock.calls.length).toBe(sent + 1);
  });

  test("a message delivered during the drain waits for the next boot", async () => {
    const { sessionId, resume, handles } = await setup();
    await drainSessions(0);
    const receipt = await deliverSessionMessage(sessionId, { content: "While draining" });
    expect(receipt.disposition).toBe("queued");
    expect(resume).not.toHaveBeenCalled();

    restartedServer();
    await resumeInterruptedSessions();
    expect(handles[0]!.send).toHaveBeenCalledWith(
      expect.objectContaining({ role: "user", content: "While draining" }),
    );
    expect(sentSystemTypes(handles[0]!.send)).toEqual([]);
  });
});

describe("A resume that fails", () => {
  test("ends the session's transcript with its reason and marks the session unread", async () => {
    const { sessionId, resume } = await setup();
    await drainSessions(0);
    await deliverSessionMessage(sessionId, { content: "While draining" });

    restartedServer();
    resume.mockRejectedValue(new Error("Could not find `copilot` on PATH"));
    const cache = spyOn(snapshots, "cacheSnapshot");
    await resumeInterruptedSessions();

    expect(cache).toHaveBeenCalledWith(
      sessionId,
      expect.objectContaining({
        status: "idle",
        messages: [
          expect.objectContaining({
            role: "assistant",
            error:
              "Couldn't resume after the server restarted, so 1 queued message was not sent: " +
              "Could not find `copilot` on PATH",
          }),
        ],
      }),
    );
    expect(getSessionActivity(sessionId)).toEqual({ status: "unread" });
  });
});

describe("Resuming a Channel lead", () => {
  test("an interrupted lead is woken on boot to continue its work", async () => {
    const { sessionId, handles } = await setup({ lead: true });
    await deliverSessionMessage(sessionId, { content: "Coordinate the release" });
    expect(await drainSessions(0)).toEqual({ interrupted: [sessionId] });

    await abortSession(sessionId);
    restartedServer();
    const sent = handles[0]!.send.mock.calls.length;
    await resumeInterruptedSessions();

    expect(sentSystemTypes(handles[0]!.send, sent)).toEqual(["server_restarted"]);
  });
});
