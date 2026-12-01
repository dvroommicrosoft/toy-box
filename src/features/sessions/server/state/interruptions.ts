// Work a server stop cut off: sessions whose turn was running, and messages that arrived once the
// server stopped starting turns. The next boot takes each record once and resumes it.
import type { SessionMessage } from "@sessions/model";
import { getStateDatabase } from "@/server/database";

export type Interruption = {
  sessionId: string;
  /** A turn was cut mid-run, as opposed to only messages waiting for an idle session. */
  interrupted: boolean;
  messages: SessionMessage[];
};

/** Add to the session's record, keeping any earlier messages first. */
export async function recordInterruption({
  sessionId,
  interrupted,
  messages,
}: Interruption): Promise<void> {
  const db = await getStateDatabase();
  await db`
    INSERT INTO interrupted_sessions (session_id, interrupted, messages, recorded_at)
    VALUES (${sessionId}, ${interrupted ? 1 : 0}, ${JSON.stringify(messages)}, ${Date.now()})
    ON CONFLICT(session_id) DO UPDATE SET
      interrupted = MAX(interrupted, excluded.interrupted),
      messages = (
        SELECT json_group_array(json(value)) FROM (
          SELECT value FROM json_each(interrupted_sessions.messages)
          UNION ALL
          SELECT value FROM json_each(excluded.messages)
        )
      )
  `;
}

/** Remove and return every record, oldest first, so no record resumes twice. */
export async function takeInterruptions(): Promise<Interruption[]> {
  const db = await getStateDatabase();
  const rows = await db<
    { session_id: string; interrupted: number; messages: string; recorded_at: number }[]
  >`
    DELETE FROM interrupted_sessions RETURNING session_id, interrupted, messages, recorded_at
  `;
  return rows
    .sort((left, right) => left.recorded_at - right.recorded_at)
    .map((row) => ({
      sessionId: row.session_id,
      interrupted: row.interrupted === 1,
      // A system message recorded before system messages carried their prompt can't be sent.
      messages: (JSON.parse(row.messages) as SessionMessage[]).filter(
        (message) => message.role !== "system" || typeof message.prompt === "string",
      ),
    }));
}
