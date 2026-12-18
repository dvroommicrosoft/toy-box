import { expect, jest, mock, onTestFinished, test } from "bun:test";
import type { CopilotSession, SessionEvent as SdkEvent } from "@microsoft/copilot-sdk";
import type { SessionEvent } from "@sessions/model";
import { connectCopilotSession, holdNativeEvents, STRANDED_SEND_CHECK_MS } from "./connection";
import { encodeSystemMessage } from "@sessions/model/systemMessages";

test("native inputs carry their payloads and client IDs", async () => {
  const send = mock(async () => "native");
  const native = { sessionId: "native", on: () => () => {}, send } as unknown as CopilotSession;
  const connection = connectCopilotSession(native, holdNativeEvents());
  await connection.send({
    role: "user",
    clientId: "client",
    content: "prompt",
  });
  const content = { label: "Message from Ada" };
  const prompt = "Call `read_channel`.";
  await connection.send({ role: "system", clientId: "system", content, prompt, immediate: true });
  expect(send).toHaveBeenNthCalledWith(1, {
    prompt: "prompt",
    attachments: undefined,
    clientTurnId: "client",
  });
  expect(send).toHaveBeenLastCalledWith({
    prompt,
    displayPrompt: encodeSystemMessage(content),
    source: "system",
    mode: "immediate",
    clientTurnId: "system",
  });
});

test("Stop right after a send that starts a turn aborts once the CLI records it, so the prompt stays in history", async () => {
  let record!: (event: SdkEvent) => void;
  const calls: string[] = [];
  const native = {
    sessionId: "native",
    on: (handler: typeof record) => ((record = handler), () => {}),
    send: async () => void calls.push("send"),
    abort: async () => void calls.push("abort"),
  } as unknown as CopilotSession;
  const connection = connectCopilotSession(native, holdNativeEvents());

  await connection.send({ role: "user", clientId: "first", content: "Start" });
  const stopped = connection.abort();
  await Bun.sleep(10);
  expect(calls).toEqual(["send"]);

  record({ type: "user.message", data: { content: "Start", clientTurnId: "first" } } as SdkEvent);
  await stopped;
  expect(calls).toEqual(["send", "abort"]);
});

test("Stop during a steer aborts once the CLI has admitted it", async () => {
  const admitted = Promise.withResolvers<void>();
  const calls: string[] = [];
  const native = {
    sessionId: "native",
    on: () => () => {},
    send: () => admitted.promise.then(() => calls.push("send")),
    abort: async () => calls.push("abort"),
  } as unknown as CopilotSession;
  const connection = connectCopilotSession(native, holdNativeEvents());
  const sending = connection.send({
    role: "user",
    clientId: "steer",
    content: "Also",
    immediate: true,
  });
  const stopping = connection.abort();
  admitted.resolve();
  await Promise.all([sending, stopping]);
  expect(calls).toEqual(["send", "abort"]);
});

test("native lifecycle events end live turns", () => {
  let emit!: (event: SdkEvent) => void;
  const connection = connectCopilotSession(
    {
      sessionId: "native",
      on(handler: typeof emit) {
        emit = handler;
        return () => {};
      },
    } as unknown as CopilotSession,
    holdNativeEvents(),
  );
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));

  emit({ type: "assistant.turn_end", data: { turnId: "1" } } as SdkEvent);
  emit({ type: "assistant.idle", data: {} } as SdkEvent);
  emit({ type: "session.idle", data: {} } as SdkEvent);
  emit({
    type: "session.error",
    data: { message: "Native model history is incompatible." },
  } as SdkEvent);
  emit({ type: "abort", data: {} } as SdkEvent);

  expect(events).toEqual([
    { type: "status", status: "background" },
    { type: "end", reason: "idle" },
    { type: "end", reason: "error", error: "Native model history is incompatible." },
    { type: "end", reason: "error" },
  ]);
});

/** A native session whose CLI ends a turn after a terminal tool while a background shell runs. */
function stallingNative() {
  const handlers: ((event: SdkEvent) => void)[] = [];
  const emit = (event: SdkEvent) => handlers.forEach((handler) => handler(event));
  const calls: unknown[] = [];
  const native = {
    sessionId: "native",
    on(handler: (event: SdkEvent) => void) {
      handlers.push(handler);
      return () => {};
    },
    send: async (input: object) => void calls.push(["send", input]),
    abort: async () => {
      calls.push("abort");
      emit({ type: "abort", data: { reason: "user initiated" } } as unknown as SdkEvent);
      emit({ type: "assistant.idle", data: {}, ephemeral: true } as unknown as SdkEvent);
    },
    rpc: { metadata: { isProcessing: async () => ({ processing: false }) } },
  } as unknown as CopilotSession;
  const connection = connectCopilotSession(native, holdNativeEvents());
  const events: SessionEvent[] = [];
  connection.onEvent((event) => events.push(event));
  return { emit: (event: object) => emit(event as SdkEvent), calls, connection, events };
}

async function elapse(ms: number) {
  jest.advanceTimersByTime(ms);
  for (let tick = 0; tick < 10; tick++) await Promise.resolve();
}

test("wakes the CLI holds after a terminal tool's turn end are sent again once", async () => {
  jest.useFakeTimers();
  onTestFinished(() => jest.useRealTimers());
  const { emit, calls, connection, events } = stallingNative();
  const channelWake = { label: "Message from Ada" };
  const pushWake = { label: "Push to main" };
  emit({ type: "assistant.turn_start", data: { turnId: "2" } });
  await connection.send({
    role: "system",
    clientId: "channel-wake",
    content: channelWake,
    prompt: "Call `read_channel`.",
    immediate: true,
  });
  await connection.send({
    role: "system",
    clientId: "push-wake",
    content: pushWake,
    prompt: "Look at the push.",
    immediate: true,
  });
  emit({ type: "assistant.turn_end", data: { turnId: "2" } });
  await elapse(STRANDED_SEND_CHECK_MS - 1);
  expect(calls).toHaveLength(2);

  await elapse(1);
  expect(calls.slice(2)).toEqual([
    "abort",
    [
      "send",
      {
        prompt: "Call `read_channel`.",
        displayPrompt: encodeSystemMessage(channelWake),
        source: "system",
        clientTurnId: "channel-wake",
      },
    ],
    [
      "send",
      {
        prompt: "Look at the push.",
        displayPrompt: encodeSystemMessage(pushWake),
        source: "system",
        clientTurnId: "push-wake",
      },
    ],
  ]);
  expect(events).toEqual([
    { type: "status", status: "thinking" },
    { type: "status", status: "background" },
  ]);

  emit({ type: "user.message", data: { content: "", clientTurnId: "channel-wake" } });
  emit({ type: "assistant.turn_start", data: { turnId: "3" } });
  emit({ type: "assistant.turn_end", data: { turnId: "3" } });
  emit({ type: "user.message", data: { content: "", clientTurnId: "push-wake" } });
  emit({ type: "assistant.turn_end", data: { turnId: "4" } });
  await elapse(STRANDED_SEND_CHECK_MS);
  expect(calls).toHaveLength(5);
});

test("a turn end the CLI follows up leaves its sends alone", async () => {
  jest.useFakeTimers();
  onTestFinished(() => jest.useRealTimers());
  const { emit, calls, connection } = stallingNative();
  await connection.send({ role: "user", clientId: "steer", content: "Also", immediate: true });
  emit({ type: "assistant.turn_end", data: { turnId: "1" } });
  emit({ type: "assistant.idle", data: {}, ephemeral: true });
  await elapse(STRANDED_SEND_CHECK_MS);
  emit({ type: "assistant.turn_end", data: { turnId: "2" } });
  emit({ type: "user.message", data: { content: "Also", clientTurnId: "steer" } });
  await elapse(STRANDED_SEND_CHECK_MS);
  expect(calls).toHaveLength(1);
});

test("a model switch clears the session's effort when the configuration names none", async () => {
  const switchTo = mock(async (_request: object) => ({}));
  const connection = connectCopilotSession(
    { on: () => () => {}, rpc: { model: { switchTo } } } as unknown as CopilotSession,
    holdNativeEvents(),
  );
  await connection.setModel({
    provider: "copilot",
    name: "claude-opus-5.5",
    reasoningEffort: "xhigh",
  });
  await connection.setModel({ provider: "copilot", name: "claude-haiku-4.5" });
  expect(switchTo.mock.calls).toEqual([
    [{ modelId: "claude-opus-5.5", reasoningEffort: "xhigh" }],
    [{ modelId: "claude-haiku-4.5", reasoningEffort: null }],
  ]);
});
