import { getStateDatabase } from "@/server/database";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import { getSessionActivity } from "@sessions/server/state/activity";
import { listWorkers } from "@workers/server";
import { channelAgentMetadataSchema } from "@channels/model";
import { getSessionSnapshot } from "@sessions/server/runtime";
import { ChannelDatabase } from "./database";
import {
  connectChannelPushServers,
  endWakeCommand,
  publishChannelChange,
  wakeDueChannelAgents,
} from "./index";
import { closeAllChannelPushServers } from "./pushServers";
import { startChannelPush } from "./push";
import { isWakeCommandRunning, stopWakeCommand, stopWakeCommands } from "./wakeCommands";

/** Working status belongs to an execution; waiting survives it and can schedule a wake. */
export default async function startChannels(): Promise<VoidFunction> {
  const db = await getStateDatabase();
  const channels = new ChannelDatabase(db);
  const unsubscribe = subscribeWorkspaceEvents((event) => {
    if (event.type === "session.idle") {
      void clearFinishedStatus(event.sessionId);
    } else if (event.type === "session.running") {
      void clearErrorStatus(event.sessionId);
    } else if (event.type === "session.unread") {
      void recordTurnFailure(event.sessionId);
    }
    if (event.type === "session.deleted") void stopWakeCommand(event.sessionId);
  });
  for (const worker of await listWorkers("channel")) {
    const status = getSessionActivity(worker.sessionId)?.status;
    if (status !== "running" && status !== "waiting") await clearWorkingStatus(worker.sessionId);
    // A recorded wake command was stopped with its server, unless a dev reload kept it running.
    const { wakeCommand } = channelAgentMetadataSchema.parse(worker.metadata);
    if (wakeCommand && !isWakeCommandRunning(worker.sessionId))
      void endWakeCommand(channels, worker.sessionId, null);
  }
  const timer = setInterval(() => void wakeDueChannelAgents(), 60_000);
  timer.unref?.();
  const stopPush = startChannelPush();
  for (const channel of (await channels.listChannels()).channels)
    if (channel.directory) void connectChannelPushServers(channel);
  return () => {
    stopPush();
    void closeAllChannelPushServers();
    unsubscribe();
    clearInterval(timer);
    return stopWakeCommands();
  };

  function clearWorkingStatus(agentId: string) {
    // Enqueue synchronously so a subsequent turn's status write follows this clear.
    return channels
      .clearAgentStatus(agentId, "working")
      .then((change) => {
        if (change) publishChannelChange(change);
      })
      .catch((error: unknown) => console.error("Failed to clear Channel working status:", error));
  }

  function clearFinishedStatus(agentId: string) {
    return clearWorkingStatus(agentId);
  }

  function clearErrorStatus(agentId: string) {
    return channels
      .clearAgentStatus(agentId, "error")
      .then((change) => {
        if (change) publishChannelChange(change);
      })
      .catch((error: unknown) => console.error("Failed to clear Channel error status:", error));
  }

  async function recordTurnFailure(agentId: string) {
    try {
      const agent = await channels.getAgent(agentId);
      if (!agent) {
        await clearWorkingStatus(agentId);
        return;
      }
      const snapshot = await getSessionSnapshot(agentId);
      const last = snapshot.messages.at(-1);
      if (last?.role !== "assistant" || !last.error) {
        await clearWorkingStatus(agentId);
        return;
      }
      const result = await channels.appendAgentTurnFailure(agent.channelId, agentId, last.error);
      if (result) {
        publishChannelChange(result);
      } else {
        await clearWorkingStatus(agentId);
      }
    } catch (error) {
      console.error("Failed to record Channel turn failure:", error);
      await clearWorkingStatus(agentId);
    }
  }
}
