import type { SessionMessage } from "@sessions/model";
import { fileWatcher } from "@files/server/watcher";
import { resumeOwnedSession } from "@/server/managedSessions";
import { logQuietSessions, recordSessionFailure, refreshSessionArtifacts } from "./runtime";
import { takeInterruptions } from "./state/interruptions";
import { readGroupedSessionIds } from "./state/sessions";
import { retainSessionSnapshots } from "./state/snapshots";

const QUIET_SESSION_CHECK_MS = 60_000;

/** Keep artifacts current, keep pinned sessions' snapshots warm as durable interest, and log
 *  live sessions that have gone quiet. */
export default async function startSessions(): Promise<VoidFunction> {
  const stopObserving = fileWatcher.observeArtifacts(refreshSessionArtifacts);
  const quietCheck = setInterval(() => logQuietSessions(), QUIET_SESSION_CHECK_MS);
  void retainSessionSnapshots(await readGroupedSessionIds("pinned"));
  void resumeInterruptedSessions();
  return () => {
    clearInterval(quietCheck);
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
                content: { label: "Server restarted" },
                prompt:
                  "The Toy Box server restarted while you were mid-turn, so your last turn was interrupted. Review where you left off and continue your work, without repeating steps you already completed.",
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
