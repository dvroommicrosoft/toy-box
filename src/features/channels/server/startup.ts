import { getStateDatabase } from "@/server/database";
import { subscribeWorkspaceEvents } from "@workspace/server/events";
import { getSessionActivity } from "@sessions/server/state/activity";
import { listWorkers } from "@workers/server";
import { channelAgentMetadataSchema } from "@channels/model";
import { ChannelDatabase, type ChannelChange } from "./database";
import {
  connectChannelPushServers,
  endWakeCommand,
  publishChannelChange,
  wakeDueChannelAgents,
} from "./index";
import { closeAllChannelPushServers } from "./pushServers";
import { startChannelPush } from "./push";
import { isWakeCommandRunning, stopWakeCommand, stopWakeCommands } from "./wakeCommands";

/** Working status belongs to an execution, and a failed run leaves its error, kept through reads
 *  and restarts, until the agent's next run starts. Waiting survives an execution and can schedule
 *  a wake. */
export default async function startChannels(): Promise<VoidFunction> {
  const db = await getStateDatabase();
  const channels = new ChannelDatabase(db);
  const unsubscribe = subscribeWorkspaceEvents((event) => {
    // A failed run records its error publicly; any other ended run clears its working status.
    if (event.type === "session.unread" && event.error) {
      void publishStatus(channels.appendAgentTurnFailure(event.sessionId, event.error));
    } else if (event.type === "session.idle" || event.type === "session.unread") {
      void publishStatus(channels.clearAgentStatus(event.sessionId, ["working", "error"]));
    } else if (event.type === "session.running") {
      // Each run starts clean, so a run that fails again records its own failure.
      void publishStatus(channels.clearAgentStatus(event.sessionId, ["error"]));
    }
    if (event.type === "session.deleted") void stopWakeCommand(event.sessionId);
  });
  for (const worker of await listWorkers("channel")) {
    const status = getSessionActivity(worker.sessionId)?.status;
    // Executions end with the server, but a failed run's error stays until the agent runs again.
    if (status !== "running" && status !== "waiting")
      await publishStatus(channels.clearAgentStatus(worker.sessionId, ["working"]));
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

  /** Callers start the write synchronously, so a subsequent turn's status write follows it. */
  function publishStatus(change: Promise<ChannelChange | null>) {
    return change
      .then((change) => {
        if (change) publishChannelChange(change);
      })
      .catch((error: unknown) => console.error("Failed to settle Channel agent status:", error));
  }
}
