import type { SessionMessage } from "@sessions/model";
import { fileWatcher } from "@files/server/watcher";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import { getSettings } from "@workspace/server/state/settings";
import { resumeOwnedSession } from "@/server/managedSessions";
import { recordSessionFailure, refreshSessionArtifacts } from "./runtime";
import { takeInterruptions } from "./state/interruptions";
import { retainSessionSnapshots } from "./state/snapshots";

/** Keep artifacts current, and keep pinned sessions' snapshots warm as durable interest. */
export default async function startSessions(): Promise<VoidFunction> {
  const stopObserving = fileWatcher.observeArtifacts(refreshSessionArtifacts);
  const unsubscribe = subscribeWorkspaceEvents((event) => {
    if (event.type === "settings.changed") {
      void retainSessionSnapshots(event.settings.pinnedSessionIds);
    }
  });
  void retainSessionSnapshots((await getSettings()).pinnedSessionIds);
  void resumeInterruptedSessions();
  return () => {
    unsubscribe();
    stopObserving();
  };
}

/** Resume each session a server stop interrupted, once: its record is taken before it resumes.
 *  A resume that fails ends the session's transcript with the reason, since no turn will. */
export async function resumeInterruptedSessions(): Promise<void> {
  const interruptions = await takeInterruptions();
  await Promise.all(
    interruptions.map(async ({ sessionId, interrupted, messages }) => {
      const owed: SessionMessage[] = [
        ...(interrupted
          ? [
              {
                clientId: crypto.randomUUID(),
                role: "system" as const,
                content: { type: "server_restarted" as const },
                immediate: true as const,
              },
            ]
          : []),
        ...messages,
      ];
      await resumeOwnedSession(sessionId, owed).catch(async (error: unknown) => {
        console.error(`Unable to resume interrupted session ${sessionId}:`, error);
        await recordSessionFailure(sessionId, resumeFailure(error, messages)).catch(
          (recordError: unknown) =>
            console.error(`Unable to record session ${sessionId}'s resume failure:`, recordError),
        );
      });
    }),
  );
}

function resumeFailure(error: unknown, messages: SessionMessage[]): string {
  const reason = error instanceof Error ? error.message : String(error);
  const unsent = messages.filter(({ role }) => role === "user").length;
  const lost =
    unsent === 0
      ? ""
      : `, so ${unsent} queued ${unsent === 1 ? "message was" : "messages were"} not sent`;
  return `Couldn't resume after the server restarted${lost}: ${reason}`;
}
