import type { CopilotSession, SessionEvent as SdkEvent } from "@microsoft/copilot-sdk";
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
  // Registered before onEvent's forward, so the idle that ends a turn settles before the runtime
  // drains the next send in response, which would otherwise lose its wait to that same idle.
  native.on((event) => {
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
        else if (event.type === "abort") listener({ type: "end", reason: "error" });
        else for (const projected of project(event)) listener(projected);
      };
      for (const event of early.release()) forward(event);
      let subscribed = true;
      void client?.lost.then((error) => {
        if (subscribed) listener({ type: "end", reason: "error", error: error.message });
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
      sending = native.send({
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
      });
      // A rejected send starts no turn.
      await sending.catch((error: unknown) => {
        turn?.resolve();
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
      starting?.resolve();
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
