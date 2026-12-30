// A development provider that plays each message as a script, so a dogfood instance runs agent
// turns, Toy Box tools included, with no provider CLI or credentials. Registered only when
// TOY_BOX_SCRIPTED_PROVIDER=1.

import type { Model } from "@providers/model";
import type { SessionProvider } from "@providers/server/provider";
import { ScriptedConnection } from "./connection";
import {
  appendRecord,
  deleteHistory,
  historyModifiedAt,
  listNativeSessions,
  projectScriptedRecord,
  readNativeSession,
  readRecords,
} from "./history";

const MODEL: Model = { id: "scripted", name: "Scripted", provider: "scripted" };

export const scriptedProvider: SessionProvider = {
  id: "scripted",
  name: "Scripted",
  version: "dev",
  isSignedIn: async () => true,
  listModels: async () => [MODEL],
  readSubscription: async () => undefined,
  listSkills: async () => [],
  async listSessions(limit) {
    return (await listNativeSessions()).slice(0, limit);
  },
  readSession: readNativeSession,
  async readHistory(nativeId) {
    return (await readRecords(nativeId)).flatMap(projectScriptedRecord);
  },
  async create(sessionId, configuration) {
    await appendRecord(sessionId, {
      type: "session",
      directory: configuration.directory,
      createdAt: new Date().toISOString(),
    });
    if (configuration.name)
      await appendRecord(sessionId, { type: "title", title: configuration.name });
    return new ScriptedConnection(sessionId, configuration);
  },
  async resume(nativeId, configuration) {
    const model = (await readRecords(nativeId)).findLast((record) => record.type === "model");
    return new ScriptedConnection(nativeId, configuration, model?.model);
  },
  async isHistoryCurrent(nativeId, capturedAt) {
    const modifiedAt = await historyModifiedAt(nativeId);
    return modifiedAt !== undefined && modifiedAt < capturedAt;
  },
  async rename(nativeId, name, automatic) {
    const records = await readRecords(nativeId);
    // An automatic title never replaces one the owner chose.
    if (automatic && records.some((record) => record.type === "title" && !record.automatic))
      return false;
    await appendRecord(nativeId, {
      type: "title",
      title: name,
      ...(automatic ? { automatic } : {}),
    });
    return true;
  },
  async rewind() {
    throw new Error("Scripted does not support rewind.");
  },
  delete: deleteHistory,
  async stop() {},
};
