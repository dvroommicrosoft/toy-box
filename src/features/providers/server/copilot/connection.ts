import type {
  CopilotSession,
  MessageOptions,
  SessionEvent as SdkEvent,
} from "@microsoft/copilot-sdk";
import type { ModelConfiguration } from "@providers/model";
import {
  SessionConnectionUnavailableError,
  type SessionConnection,
} from "@providers/server/provider";
import { encodeSystemMessage } from "@sessions/model/systemMessages";
import { toSdkAttachments } from "./attachments";
import type { CopilotClientLifetime } from "./client";
import { createCopilotProjector } from "./projector";

/** The first subscriber receives persisted native events, such as start and resume, that precede it. */
export function holdNativeEvents() {
  let held: SdkEvent[] | undefined = [];
  return {
    onEvent: (event: SdkEvent) => {
      if (!event.ephemeral) held?.push(event);
    },
    release() {
      const events = held ?? [];
      held = undefined;
      return events;
    },
  };
}

/**
 * The Copilot CLI can strand input that arrives while a turn ends through a terminal tool, such as
 * finish_agent_turn, as a background shell runs: it logs the turn's end but never its idle, and
 * holds that send and every later one until the shell exits, which can take hours. A turn end
 * followed by this long a silence with sends it never recorded is that stall.
 */
export const STRANDED_SEND_CHECK_MS = 5_000;

/** Native SDK event and RPC details never cross the Sessions contract. A session whose client is
 *  lost ends its turn with that error, and its later calls ask Sessions to resume it afresh. */
export function connectCopilotSession(
  native: CopilotSession,
  early: ReturnType<typeof holdNativeEvents>,
  client?: CopilotClientLifetime,
): SessionConnection {
  const unavailable = (error: unknown) =>
    client?.disconnected(error)
      ? new SessionConnectionUnavailableError("The Copilot CLI disconnected.", { cause: error })
      : error;
  let sending: Promise<unknown> | undefined;
  /** Settles once the CLI takes up the send that starts a turn. */
  let starting: (ReturnType<typeof Promise.withResolvers<void>> & { clientId: string }) | undefined;
  /** Sends the CLI hasn't recorded as user messages yet, in send order. */
  const unrecorded = new Map<string, MessageOptions>();
  let strandCheck: ReturnType<typeof setTimeout> | undefined;
  /** Counts turn ends and the events that settle them, so a check knows a turn has moved on. */
  let turnMoves = 0;
  let releasingStrandedSends = false;
  /** Ends the running turn's count on the client, so an outdated CLI waits only for live turns. */
  let endTurn: VoidFunction | undefined;
  const turnEnded = () => {
    endTurn?.();
    endTurn = undefined;
  };
  // A Stop releases the stalled CLI but drops what it held, so the sends it never recorded go
  // again, each with its own client ID, and the Stop's own abort ends no turn.
  const releaseStrandedSends = async (move: number) => {
    if (unrecorded.size === 0 || (await native.rpc.metadata.isProcessing()).processing) return;
    if (move !== turnMoves || unrecorded.size === 0) return;
    const stranded = [...unrecorded.values()];
    console.warn(
      `Copilot session ${native.sessionId}: the CLI ended a turn but held ${stranded.length} send(s) for ${STRANDED_SEND_CHECK_MS / 1000} s; stopping it to send them again.`,
    );
    releasingStrandedSends = true;
    try {
      await native.abort();
    } finally {
      releasingStrandedSends = false;
    }
    for (const { mode: _mode, ...input } of stranded) await native.send(input);
  };
  const watchTurnEnd = (event: SdkEvent) => {
    if (event.agentId) return;
    if (event.type === "assistant.turn_end") {
      const move = ++turnMoves;
      clearTimeout(strandCheck);
      strandCheck = setTimeout(() => {
        releaseStrandedSends(move).catch((error: unknown) =>
          console.error(`Copilot session ${native.sessionId}: stranded sends not released:`, error),
        );
      }, STRANDED_SEND_CHECK_MS);
    } else if (SETTLES_TURN_END.has(event.type)) {
      turnMoves++;
      clearTimeout(strandCheck);
    }
  };
  // Registered before onEvent's forward, so the idle that ends a turn settles before the runtime
  // drains the next send in response, which would otherwise lose its wait to that same idle.
  native.on((event) => {
    if (event.type === "user.message" && event.data.clientTurnId) {
      unrecorded.delete(event.data.clientTurnId);
    }
    watchTurnEnd(event);
    if (event.type === "session.idle" || (event.type === "abort" && !releasingStrandedSends))
      turnEnded();
    if (starting && takesUp(event, starting.clientId)) {
      starting.resolve();
      starting = undefined;
    }
  });
  // A lost CLI never takes up the send, so nothing waits for it.
  void client?.lost.then(() => {
    starting?.resolve();
    starting = undefined;
  });
  return {
    nativeId: native.sessionId,
    onEvent(listener) {
      const project = createCopilotProjector();
      const forward = (event: SdkEvent) => {
        if (event.type === "session.idle") listener({ type: "end", reason: "idle" });
        else if (event.type === "abort") {
          if (!releasingStrandedSends) listener({ type: "end", reason: "error" });
        } else for (const projected of project(event)) listener(projected);
      };
      for (const event of early.release()) forward(event);
      let subscribed = true;
      // Only a running turn ends with the loss: an outdated client retires once none runs.
      void client?.lost.then((error) => {
        if (subscribed && endTurn) listener({ type: "end", reason: "error", error: error.message });
      });
      const unsubscribe = native.on(forward);
      return () => {
        subscribed = false;
        unsubscribe();
      };
    },
    async send(message) {
      const turn = message.immediate
        ? undefined
        : (starting = { clientId: message.clientId, ...Promise.withResolvers<void>() });
      const input: MessageOptions = {
        ...(message.role === "system"
          ? {
              prompt: message.prompt,
              displayPrompt: encodeSystemMessage(message.content),
              source: "system",
            }
          : {
              prompt: message.content,
              attachments: toSdkAttachments(message.attachments),
            }),
        ...(message.immediate ? { mode: "immediate" } : {}),
        clientTurnId: message.clientId,
      };
      unrecorded.set(message.clientId, input);
      if (turn) endTurn ??= client?.beginTurn();
      sending = native.send(input);
      // A rejected send starts no turn.
      await sending.catch((error: unknown) => {
        unrecorded.delete(message.clientId);
        turn?.resolve();
        if (turn) turnEnded();
        throw unavailable(error);
      });
    },
    // The native switch keeps an effort it omits, so a configuration without one clears it.
    async setModel(model: ModelConfiguration) {
      await native.rpc.model
        .switchTo({
          modelId: model.name,
          ...toSdkSetModelOptions(model),
          reasoningEffort: model.reasoningEffort ?? null,
        })
        .catch((error: unknown) => {
          throw unavailable(error);
        });
    },
    async answerQuestion({ requestId, answer, wasFreeform }) {
      return (
        await native.rpc.ui.handlePendingUserInput({ requestId, response: { answer, wasFreeform } })
      ).success;
    },
    // Native abort cancels the input the CLI has admitted but not taken up, so the send that starts
    // a turn stays in history only once taken up. The SDK writes a send only after preparing it, so
    // steers wait for their admission.
    async abort() {
      await sending?.catch(() => undefined);
      await starting?.promise;
      // A lost CLI has nothing left to stop.
      await native.abort().catch((error: unknown) => {
        if (!client?.disconnected(error)) throw error;
      });
    },
    disconnect() {
      clearTimeout(strandCheck);
      starting?.resolve();
      turnEnded();
      return native.disconnect();
    },
    rename: (name, automatic) => renameCopilotSession(native, name, automatic),
  };
}

export async function renameCopilotSession(native: CopilotSession, name: string, automatic?: true) {
  if (automatic) return (await native.rpc.name.setAuto({ summary: name })).applied;
  await native.rpc.name.set({ name });
  return true;
}

/** Root events that show the CLI moved on from a turn's end. */
const SETTLES_TURN_END = new Set<SdkEvent["type"]>([
  "assistant.turn_start",
  "assistant.idle",
  "session.idle",
  "session.error",
  "user.message",
  "abort",
]);

/** The CLI takes up a send when it records it. A turn that ends retires one it never took up. */
function takesUp(event: SdkEvent, clientId: string): boolean {
  if (event.type === "user.message") return event.data.clientTurnId === clientId;
  return event.type === "session.idle" || (event.type === "session.error" && !event.agentId);
}

type SdkSetModelOptions = NonNullable<Parameters<CopilotSession["setModel"]>[1]>;

// The SDK's context tier union is narrower than live metadata, so it is cast at the boundary.
export function toSdkSetModelOptions(configuration?: ModelConfiguration): SdkSetModelOptions {
  return {
    ...(configuration?.reasoningEffort ? { reasoningEffort: configuration.reasoningEffort } : {}),
    ...(configuration?.contextTier
      ? { contextTier: configuration.contextTier as SdkSetModelOptions["contextTier"] }
      : {}),
  };
}
