// The scripted provider's native history: one JSONL file of records per session, standing in for
// the transcript a provider CLI keeps. One projector turns records into canonical events, live and
// on replay.

import { appendFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { JSONType } from "zod";
import type { ModelConfiguration } from "@providers/model";
import type { SessionEvent, SessionSystemMessage } from "@sessions/model";
import { SessionNotFoundError, type NativeSession } from "@providers/server/provider";

export type ScriptedRecord =
  | { type: "session"; directory: string; createdAt: string }
  | { type: "title"; title: string; automatic?: true }
  | { type: "model"; model: ModelConfiguration }
  | { type: "user"; content: string; timestamp: string }
  | { type: "system"; content: SessionSystemMessage; timestamp: string }
  | { type: "assistant"; messageId: string; content: string }
  | {
      type: "tool_call";
      toolCallId: string;
      toolName: string;
      arguments: { [key: string]: JSONType };
    }
  | { type: "tool_result"; toolCallId: string; success: boolean; result: string }
  | { type: "idle" };

export function projectScriptedRecord(record: ScriptedRecord): SessionEvent[] {
  switch (record.type) {
    case "session":
    case "title":
      return [];
    case "model":
      return [{ type: "model_changed", model: record.model }];
    case "user":
      return [
        {
          type: "user_message",
          content: record.content,
          timestamp: record.timestamp,
          rewindable: false,
        },
      ];
    case "system":
      return [{ type: "system_message", content: record.content, timestamp: record.timestamp }];
    case "assistant":
      return [{ type: "assistant_message", content: record.content, messageId: record.messageId }];
    case "tool_call":
      return [
        {
          type: "tool_start",
          toolCallId: record.toolCallId,
          toolName: record.toolName,
          arguments: record.arguments,
        },
      ];
    case "tool_result":
      return [
        {
          type: "tool_end",
          toolCallId: record.toolCallId,
          success: record.success,
          result: record.result,
        },
      ];
    case "idle":
      return [{ type: "end", reason: "idle" }];
  }
}

/** Under Toy Box's own folder in HOME, so an isolated HOME isolates scripted histories too. */
function historyDirectory() {
  return join(homedir(), ".toy-box", "scripted");
}

function historyPath(nativeId: string) {
  return join(historyDirectory(), `${nativeId}.jsonl`);
}

export async function appendRecord(nativeId: string, record: ScriptedRecord): Promise<void> {
  await mkdir(historyDirectory(), { recursive: true });
  await appendFile(historyPath(nativeId), `${JSON.stringify(record)}\n`);
}

export async function readRecords(nativeId: string): Promise<ScriptedRecord[]> {
  const text = await readFile(historyPath(nativeId), "utf8").catch((error) => {
    if (error.code === "ENOENT") throw new SessionNotFoundError(nativeId);
    throw error;
  });
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ScriptedRecord);
}

export async function readNativeSession(nativeId: string): Promise<NativeSession | undefined> {
  const records: ScriptedRecord[] = await readRecords(nativeId).catch((error) => {
    if (error instanceof SessionNotFoundError) return [];
    throw error;
  });
  const session = records.find((record) => record.type === "session");
  const modifiedAt = await historyModifiedAt(nativeId);
  if (!session || modifiedAt === undefined) return undefined;
  return {
    nativeId,
    title: records.findLast((record) => record.type === "title")?.title,
    createdAt: new Date(session.createdAt),
    updatedAt: new Date(modifiedAt),
    context: { directory: session.directory },
  };
}

export async function listNativeSessions(): Promise<NativeSession[]> {
  const files = await readdir(historyDirectory()).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const sessions = await Promise.all(
    files
      .filter((file) => file.endsWith(".jsonl"))
      .map((file) => readNativeSession(file.slice(0, -".jsonl".length))),
  );
  return sessions
    .filter((session) => session !== undefined)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function historyModifiedAt(nativeId: string): Promise<number | undefined> {
  return (await stat(historyPath(nativeId)).catch(() => undefined))?.mtimeMs;
}

export async function deleteHistory(nativeId: string): Promise<void> {
  await rm(historyPath(nativeId), { force: true });
}
