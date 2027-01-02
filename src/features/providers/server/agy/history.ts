// History is ACP's replay, completed from the conversation's transcript.
import { homedir } from "node:os";
import { join } from "node:path";
import { stat } from "node:fs/promises";
import type { SessionEvent } from "@sessions/model";
import { SessionNotFoundError } from "@providers/server/provider";
import { AcpClient } from "../acp/client";
import { agyAgent } from "./agent";
import { createAgyProjector, type AgyHistoryDetails } from "./projector";
import type { AcpMethods, SessionUpdate } from "../acp/protocol";

export type AgySession = AcpMethods["session/list"]["result"]["sessions"][number];

type TranscriptStep = {
  type: string;
  created_at?: string;
  model?: string;
  content?: string;
  tool_calls?: { name: string }[];
  media?: { mime_type: string; uri: string }[];
};

export async function listAgySessions(client: AcpClient): Promise<AgySession[]> {
  const sessions: AgySession[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.request("session/list", cursor ? { cursor } : {});
    sessions.push(...page.sessions);
    cursor = page.nextCursor;
  } while (cursor);
  return sessions;
}

/** Replay in a process of its own, which never disturbs the one running the session. */
export async function readAgyHistory(sessionId: string): Promise<SessionEvent[]> {
  const client = await AcpClient.start(agyAgent);
  try {
    const session = (await listAgySessions(client)).find((s) => s.sessionId === sessionId);
    if (!session) throw new SessionNotFoundError(sessionId);
    const updates: SessionUpdate[] = [];
    client.onNotification((notification) => updates.push(notification.update));
    await client.request("session/load", { sessionId, cwd: session.cwd, mcpServers: [] });
    return projectReplay(updates, await readTranscript(sessionId));
  } finally {
    await client.close();
  }
}

export function projectReplay(
  updates: readonly SessionUpdate[],
  details: AgyHistoryDetails,
): SessionEvent[] {
  const projector = createAgyProjector(details);
  return [...updates.flatMap(projector.project), ...projector.flush()];
}

// Workaround (agy 1.6.7; listed in providers/AGENTS.md): replay omits message times, models,
// images, and question answers, so they are read from the CLI's transcript file.
function transcriptPath(sessionId: string): string {
  return join(
    homedir(),
    ".gemini/antigravity-cli/brain",
    sessionId,
    ".system_generated/logs/transcript.jsonl",
  );
}

export async function transcriptModifiedAt(sessionId: string): Promise<number | undefined> {
  return stat(transcriptPath(sessionId)).then(
    ({ mtimeMs }) => mtimeMs,
    () => undefined,
  );
}

/** When the conversation's first step was recorded. */
export async function readCreatedAt(sessionId: string): Promise<Date | undefined> {
  const head = await Bun.file(transcriptPath(sessionId))
    .slice(0, 4096)
    .text()
    .catch(() => "");
  const createdAt = /"created_at":"([^"]+)"/.exec(head)?.[1];
  return createdAt ? new Date(createdAt) : undefined;
}

async function readTranscript(sessionId: string): Promise<AgyHistoryDetails> {
  const text = await Bun.file(transcriptPath(sessionId))
    .text()
    .catch(() => "");
  const details = parseTranscript(text);
  await Promise.all(
    details.media.map(async (media, index) => {
      const attachments = await Promise.all(
        media.map(async ({ mime_type, uri }) => {
          const data = await Bun.file(uri)
            .arrayBuffer()
            .catch(() => undefined);
          return data && { mimeType: mime_type, base64: Buffer.from(data).toString("base64") };
        }),
      );
      details.inputs[index]!.attachments = attachments.filter((image) => image !== undefined);
    }),
  );
  return details;
}

export function parseTranscript(
  text: string,
): AgyHistoryDetails & { media: NonNullable<TranscriptStep["media"]>[] } {
  const inputs: AgyHistoryDetails["inputs"] = [];
  const media: NonNullable<TranscriptStep["media"]>[] = [];
  const answers: AgyHistoryDetails["answers"] = [];
  let asking = false;
  for (const line of text.split("\n")) {
    let step: TranscriptStep;
    try {
      step = JSON.parse(line);
    } catch {
      // The last line may still be being written.
      continue;
    }
    if (step.type === "USER_INPUT") {
      inputs.push({ timestamp: step.created_at });
      media.push(step.media ?? []);
    } else if (step.type === "PLANNER_RESPONSE") {
      const input = inputs.at(-1);
      if (input) input.model ??= step.model;
      asking = step.tool_calls?.some((call) => call.name === "ask_question") ?? false;
    } else if (asking && step.type === "GENERIC") {
      const replies = [...(step.content ?? "").matchAll(/^A\d+: (.*)$/gm)];
      if (!replies.length) continue;
      answers.push(replies.map(([, reply]) => (reply === "User Skipped" ? undefined : reply)));
      asking = false;
    }
  }
  return { inputs, media, answers };
}
