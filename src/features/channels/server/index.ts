import { basename } from "node:path";
import type {
  Channel,
  ChannelAgentStatus,
  ChannelCatalogEntry,
  ChannelConversationMessage,
  ChannelMember,
  ChannelMessage,
  ChannelActor,
  ChannelReaction,
  ChannelReadDetail,
  ChannelRoutine,
  ResolveChannelRequestInput,
  ResolveUserChannelRequestInput,
  CreateChannelMemberInput,
  CreateChannelInput,
  EditChannelInput,
  EditChannelTasksInput,
  BookmarkChannelMessageInput,
  SetChannelAgentStatusInput,
  SetChannelRoutineInput,
  ChannelMemberChanges,
  UpdateChannelInput,
} from "@channels/model";
import {
  channelLead,
  channelMemberIdentity,
  resolveChannelAgentId,
  resolveChannelAudience,
  isChannelSystemMessage,
} from "@channels/model";
import { workspaceFileFromAbsolutePath } from "@files/server/paths";
import {
  createSession,
  deliverSessionMessage,
  deliverSystemMessage,
  restartSession,
  waitForSessions,
  type SystemMessageInput,
} from "@sessions/server/runtime";
import type { SessionCompletion, SessionMessage } from "@sessions/model";
import type { Attachment } from "@/shared/attachments/model";
import { getStateDatabase } from "@/server/database";
import { NotFoundError, RefusalError } from "@/shared/server/http";
import { sharedMap } from "@/shared/server/processState";
import { broadcast } from "@workspace/server/events";
import { deleteSavedDraft, persistDraft } from "@workspace/server/state/drafts";
import { readSession } from "@sessions/server/state/sessions";
import { deleteWorker, getWorker, spawnWorker } from "@workers/server";
import type { Worker } from "@workers/model";
import { getModelChoices } from "@providers/server";
import { ChannelDatabase, type ChannelChange } from "./database";
import { deleteChannelFiles, storeChannelAttachments, storeChannelAvatar } from "./attachments";
import { publishChannelEvent, releaseChannelEvents } from "./eventLog";
import { messagePeerChannelLead, type PeerLeadMessageInput } from "./peers";
import { publishChannelNotification } from "./push";
import {
  closeChannelPushServers,
  ensureChannelPushServers,
  pushEventWake,
  type PushServerEvent,
} from "./pushServers";
import { runWakeCommand, wakeCommandOutput } from "./wakeCommands";

const CHANNEL_MESSAGE_LIMIT = 100;
const LEAD_FIRST_MESSAGE = "This channel was just created. Begin working toward its purpose.";
const MEMBER_FIRST_MESSAGE =
  "You have joined this channel. Read its context and complete any missing profile details. If you have been assigned work, begin it. Otherwise finish your turn quietly, without a readiness message or waiting status.";

const RELOAD_MESSAGE =
  'Your session was reloaded: it is new, and its configuration, tools, and skills were read again. Read this channel with detail "full", since your read position was kept, then resume from its history and your own unfinished tasks. If nothing is waiting for you, finish your turn quietly, without a readiness message or waiting status.';

export async function listChannels() {
  return new ChannelDatabase(await getStateDatabase()).listChannels();
}

export async function createChannelMember({
  channelId,
  name,
  ...profile
}: CreateChannelMemberInput): Promise<ChannelMember> {
  const database = new ChannelDatabase(await getStateDatabase());
  const model = profile.model ?? (await getModelChoices()).defaultModel;
  if (!model) throw new Error("No session models are available. Check your provider login.");
  const { value: member } = await spawnWorker({
    owner: { type: "channel", channelId },
    name,
    metadata: { seenThrough: 0, ...profile, model },
    retention: retainChannelAgent,
    message: { content: MEMBER_FIRST_MESSAGE },
    admit: async (worker) => {
      const change = await database.createMember(worker);
      publishChannelChange(change);
      return change.member;
    },
  });
  return member;
}

export async function createChannelMembers(
  channelId: string,
  members: readonly Omit<CreateChannelMemberInput, "channelId">[],
): Promise<ChannelMember[]> {
  const created: ChannelMember[] = [];
  for (const member of members) {
    created.push(await createChannelMember({ ...member, channelId }));
  }
  return created;
}

export async function updateChannelMember(
  input: ChannelMemberChanges & { agentId: string },
): Promise<ChannelMember> {
  const database = new ChannelDatabase(await getStateDatabase());
  const { agentId, ...update } = input;
  const change = await database.updateMember(agentId, update);
  publishChannelChange(change);
  return change.member;
}

/** Ends every agent's provider session, the lead's and each member's, and starts a fresh one so
 *  changed configuration applies. The Channel, its roster, and its history stay. Returns false for
 *  a missing Channel. A running turn is stopped first, as removing a member stops it, and the
 *  Channel's push servers reconnect from their current configuration. */
export async function reloadChannelAgents(
  channelId: string,
  actor: ChannelActor,
): Promise<boolean> {
  const database = new ChannelDatabase(await getStateDatabase());
  const channel = await database.getChannel(channelId);
  if (!channel) return false;
  publishChannelChange(await database.recordAgentsReloaded(channelId, actor));
  await closeChannelPushServers(channelId);
  void connectChannelPushServers(channel);
  const agentIds = [
    ...new Set([channelId, ...(await database.listAgents(channelId)).map(({ id }) => id)]),
  ];
  const results = await Promise.allSettled(
    agentIds.map(async (agentId) => {
      const worker = await getWorker(agentId);
      if (!worker) return;
      try {
        await restartSession(
          agentId,
          { content: RELOAD_MESSAGE },
          { ...(worker.name === undefined ? {} : { name: worker.name }) },
        );
      } catch (error) {
        await recordWakeFailure(
          database,
          agentId,
          error instanceof Error ? error.message : String(error),
        );
        throw error;
      }
    }),
  );
  const errors = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [new Error(`Unable to reload agent ${agentIds[index]}`, { cause: result.reason })]
      : [],
  );
  if (errors.length) throw new AggregateError(errors, "Agents reloaded; some failed to restart.");
  return true;
}

/** The intrinsic lead is never a member. */
export async function resolveChannelMember(channelId: string, reference: string): Promise<string> {
  const members = await new ChannelDatabase(await getStateDatabase()).listMembers(channelId);
  const memberId = resolveChannelAgentId(members, reference);
  if (!memberId) throw new Error("Member not found in this channel.");
  return memberId;
}

/** The lead's update, recorded as its own. The user edits with `editChannel`. */
export async function updateChannel(channelId: string, { avatar, ...input }: UpdateChannelInput) {
  const stored =
    avatar && "image" in avatar
      ? { image: await storeChannelAvatar(channelId, avatar.image) }
      : avatar;
  const database = new ChannelDatabase(await getStateDatabase());
  const change = await database.updateChannel(channelId, { ...input, avatar: stored });
  publishChannelChange(change);
  void connectChannelPushServers(change.channel);
  return change.channel;
}

export async function editChannelTasks(
  channelId: string,
  input: EditChannelTasksInput,
): Promise<void> {
  const change = await new ChannelDatabase(await getStateDatabase()).editTasks(channelId, input);
  publishChannelChange(change);
}

export async function getChannelHistory(channelId: string, beforeSequence: number) {
  return new ChannelDatabase(await getStateDatabase()).getHistory(channelId, beforeSequence);
}

export async function createChannel(input: CreateChannelInput): Promise<ChannelCatalogEntry> {
  const channelId = crypto.randomUUID();
  const database = new ChannelDatabase(await getStateDatabase());
  const { value: channel } = await spawnWorker({
    sessionId: channelId,
    owner: { type: "channel", channelId },
    name: `Lead · ${input.name}`,
    metadata: { seenThrough: 0 },
    retention: retainChannelAgent,
    message: { content: LEAD_FIRST_MESSAGE },
    admit: async (lead) => {
      const channel = await database.createChannel(input, lead);
      publishCatalogEntry(channel);
      return channel;
    },
  });
  void connectChannelPushServers(channel);
  return channel;
}

export async function editChannel(input: EditChannelInput): Promise<ChannelCatalogEntry> {
  const database = new ChannelDatabase(await getStateDatabase());
  const change = await database.editChannel(input);
  publishChannelChange(change);
  void connectChannelPushServers(change.channel);
  // A group or disabled tools alone commit no event, so only the catalog hears of them.
  if ((input.group !== undefined || input.disabledTools !== undefined) && !change.events.length) {
    publishCatalogEntry(change.channel);
  }
  if (change.purposeChanged) {
    void wakeQuietly(change.channel.id, channelMessageWake("the user"));
  }
  return change.channel;
}

export async function deleteChannel(channelId: string): Promise<boolean> {
  const database = new ChannelDatabase(await getStateDatabase());
  const agentIds = await database.deleteChannel(channelId);
  if (!agentIds) return false;
  releaseChannelEvents(channelId);
  void closeChannelPushServers(channelId);
  publishedInboxes.delete(channelId);
  deleteSavedDraft(`channel:${channelId}`);
  await persistDraft(`channel:${channelId}`);
  broadcast({ type: "channel.deleted", channelId });
  const cleanup = await Promise.allSettled(agentIds.map((id) => deleteWorker(id)));
  await deleteChannelFiles(channelId);
  const errors = cleanup.flatMap((result, index) =>
    result.status === "rejected"
      ? [new Error(`Unable to delete agent ${agentIds[index]}`, { cause: result.reason })]
      : [],
  );
  if (errors.length) throw new AggregateError(errors, "Channel deleted; agent cleanup failed.");
  return true;
}

/** Records the removal before tearing down the Session, whose detach would record the user. */
export async function removeChannelMember(agentId: string, actor: ChannelActor) {
  const change = await new ChannelDatabase(await getStateDatabase()).deleteMember(agentId, actor);
  if (!change) return;
  publishChannelChange(change);
  await deleteWorker(agentId);
}

/** A member, reached only through its own Channel. The intrinsic lead is never a member. */
export async function getChannelMember(channelId: string, agentId: string) {
  const member = await new ChannelDatabase(await getStateDatabase()).getMember(agentId);
  return member?.channelId === channelId ? member : undefined;
}

export async function markChannelRead(
  channelId: string,
  sequence: number,
): Promise<Omit<Channel, "tasks"> | null> {
  const database = new ChannelDatabase(await getStateDatabase());
  const change = await database.markUserSeen(channelId, sequence);
  if (change) publishChannelChange(change);
  return change?.channel ?? database.getChannel(channelId);
}

export async function bookmarkChannelMessage(input: BookmarkChannelMessageInput): Promise<void> {
  const change = await new ChannelDatabase(await getStateDatabase()).bookmarkMessage(input);
  if (change) publishChannelChange(change);
}

/** The user's resolution wakes the lead, which tracks the ask, as their reply would. Resolving a
 *  request that's no longer open changes nothing. */
export async function resolveChannelRequestForUser(
  input: ResolveUserChannelRequestInput,
): Promise<void> {
  const change = await new ChannelDatabase(await getStateDatabase()).resolveRequestForUser(input);
  if (!change) return;
  publishChannelChange(change);
  void wakeQuietly(input.channelId, channelMessageWake("the user"));
}

/**
 * Persist once, then apply the same audience plan for user and Agent senders. A path
 * attachment names an absolute image or video file, which the Channel copies.
 */
export async function postChannelMessage(
  {
    attachments: sources,
    ...input
  }: Omit<Parameters<ChannelDatabase["appendMessage"]>[0], "attachments" | "sender"> & {
    attachments?: readonly (Attachment | string)[];
  },
  sender: ChannelActor,
): Promise<ChannelMessage> {
  const { channelId, content } = input;
  await Promise.all(sources?.filter((source) => typeof source === "string").map(assertMedia) ?? []);
  const database = new ChannelDatabase(await getStateDatabase());
  const members = await database.listMembers(channelId);
  // Its ID and the message's become a folder path, so check them before writing files.
  if (sources?.length) {
    if (!(await database.getChannel(channelId))) throw new NotFoundError("Channel");
    if (input.id !== basename(input.id) || input.id === "." || input.id === "..") {
      throw new RefusalError("A message with attachments needs an ID without slashes.");
    }
  }
  const attachments = sources?.length
    ? await storeChannelAttachments(channelId, input.id, sources)
    : undefined;
  const change = await database.appendMessage({ ...input, sender, attachments });
  if (change.events.length === 0) return change.message;
  const lead = channelLead(change.channelId);
  publishChannelChange(change);
  const audience = resolveChannelAudience({
    content,
    sender,
    lead,
    members,
    acknowledgedRequest: change.acknowledgedRequest,
  });

  const senderName =
    sender.type === "agent"
      ? ([lead, ...members].find(({ id }) => id === sender.agentId)?.name ?? "an agent")
      : "the user";
  await Promise.all(
    audience.map((member) => wakeQuietly(member.id, channelMessageWake(senderName))),
  );
  return change.message;
}

export async function resolveChannelRequest(
  agentId: string,
  input: ResolveChannelRequestInput,
): Promise<void> {
  const change = await new ChannelDatabase(await getStateDatabase()).resolveRequest(agentId, input);
  publishChannelChange(change);
}

export async function readChannel(channelId: string, beforeSequence?: number) {
  const database = new ChannelDatabase(await getStateDatabase());
  const channel = await database.getChannel(channelId);
  if (!channel) throw new NotFoundError("Channel");
  const messages = await database.listMessagesBefore(
    channel.id,
    beforeSequence,
    CHANNEL_MESSAGE_LIMIT,
  );
  return assembleChannelRead(database, channel, messages, (messages[0]?.sequence ?? 1) > 1);
}

export async function waitForChannelAgents(
  channelId: string,
  references: readonly string[],
  timeoutMs?: number,
) {
  const agents = await new ChannelDatabase(await getStateDatabase()).listAgents(channelId);
  const agentIds = references.map((reference) => {
    const agentId = resolveChannelAgentId(agents, reference);
    if (!agentId) throw new Error("One or more agents do not belong to this channel.");
    return agentId;
  });
  const completions = await waitForSessions(agentIds, timeoutMs);
  return completions.map(({ status }, index) => ({ agentId: agentIds[index]!, status }));
}

type ChannelUnreadRead = Awaited<ReturnType<typeof readChannel>> & {
  detail: ChannelReadDetail;
};

/**
 * Reads from the agent's cursor, with the context the detail asks for, and advances it once
 * `project` has turned the read into its result, so a read whose result fails to build leaves its
 * messages unread.
 */
export async function readChannelUnread<Result>(
  agentId: string,
  detail: ChannelReadDetail,
  project: (read: ChannelUnreadRead) => Result | Promise<Result>,
): Promise<Result> {
  const database = new ChannelDatabase(await getStateDatabase());
  const agent = await requireChannelAgent(agentId);
  const channel = await database.getChannel(agent.channelId);
  if (!channel) throw new NotFoundError("Channel");
  // A first read starts at the latest page, as a client's snapshot does, so a late joiner meets
  // the brief written for it instead of paging through the history before it.
  const isInitialRead = agent.seenThrough === 0;
  const messages = isInitialRead
    ? await database.listMessagesBefore(channel.id, undefined, CHANNEL_MESSAGE_LIMIT)
    : await database.listMessagesAfter(channel.id, agent.seenThrough, CHANNEL_MESSAGE_LIMIT);
  const readThrough = messages.at(-1)?.sequence ?? agent.seenThrough;
  // It also meets the channel whole: its purpose, roster, artifacts and routines.
  const context = isInitialRead ? "full" : detail;
  const result = await assembleChannelRead(
    database,
    channel,
    messages,
    readThrough < channel.latestSequence,
    context === "full",
  );
  const projection = await project({ ...result, detail: context });
  await database.markAgentSeen(agent.id, readThrough);
  return projection;
}

/** Finds the messages that best match a query, or reads the ones around a message, without
 *  moving the agent's read position. A window around a message the channel doesn't have is empty. */
export async function readChannelHistory(
  agentId: string,
  lookup: { query: string } | { around: number },
) {
  const database = new ChannelDatabase(await getStateDatabase());
  const { channelId } = await requireChannelAgent(agentId);
  const agents = await database.listAgents(channelId);
  if ("query" in lookup) {
    const matches = await database.searchMessages(channelId, lookup.query);
    return { agents, channelId, matches };
  }
  const first = Math.max(1, lookup.around - 5);
  const count = lookup.around + 6 - first;
  const messages = await database.listMessagesAfter(channelId, first - 1, count);
  const window = messages.some(({ sequence }) => sequence === lookup.around) ? messages : [];
  return { agents, channelId, messages: window };
}

/** Only full context shows artifacts and routines, so other reads skip them. */
async function assembleChannelRead(
  database: ChannelDatabase,
  channel: Channel & Pick<ChannelCatalogEntry, "disabledTools">,
  messages: ChannelMessage[],
  hasMore: boolean,
  full = true,
) {
  const [{ lead, members }, artifacts, routines, requests] = await Promise.all([
    database.getRoster(channel.id),
    full ? database.listArtifacts(channel.id) : [],
    full ? database.listRoutines(channel.id) : [],
    database.listOpenRequests(channel.id),
  ]);
  return {
    channel,
    lead,
    members,
    messages,
    requests,
    artifacts,
    routines,
    hasMore,
  };
}

export async function setChannelMessageReaction(
  agentId: string,
  input: { sequence: number; reaction: ChannelReaction["reaction"] | null },
): Promise<void> {
  const database = new ChannelDatabase(await getStateDatabase());
  const agent = await requireChannelAgent(agentId);
  const change = await database.setMessageReaction({
    channelId: agent.channelId,
    sequence: input.sequence,
    agentId: agent.id,
    reaction: input.reaction,
  });
  if (change) publishChannelChange(change);
}

export async function setChannelAgentStatus(
  sessionId: string,
  input: SetChannelAgentStatusInput,
): Promise<ChannelAgentStatus> {
  const database = new ChannelDatabase(await getStateDatabase());
  const status: ChannelAgentStatus = {
    state: "working",
    text: input.status,
    ...(input.lookingAt ? { lookingAt: input.lookingAt } : {}),
    ...(input.workingOn ? { workingOn: input.workingOn } : {}),
  };
  const change = await database.setAgentStatus(sessionId, status);
  if (change) publishChannelChange(change);
  return status;
}

/** Ends a turn. An agent waiting on a teammate or external work can ask to wake after a delay. */
export async function finishChannelAgentTurn(
  sessionId: string,
  { waitingFor, wakeAfterMinutes }: { waitingFor?: string; wakeAfterMinutes?: number },
): Promise<void> {
  const database = new ChannelDatabase(await getStateDatabase());
  const wakeAt = wakeAfterMinutes
    ? new Date(Date.now() + wakeAfterMinutes * 60_000).toISOString()
    : undefined;
  const change = await database.setAgentStatus(
    sessionId,
    waitingFor ? { state: "waiting", text: waitingFor, ...(wakeAt ? { wakeAt } : {}) } : undefined,
    false,
  );
  if (change) publishChannelChange(change);
}

/**
 * Runs an agent's wake command, replacing the one it was running, and returns where its output
 * goes. Its exit wakes the agent, whether or not it's still waiting.
 */
export async function runChannelWakeCommand(agentId: string, command: string, cwd: string) {
  const database = new ChannelDatabase(await getStateDatabase());
  // The record is queued synchronously after the spawn, before any exit can clear it.
  runWakeCommand(agentId, command, cwd, (exitCode) => endWakeCommand(database, agentId, exitCode));
  await database.setWakeCommand(agentId, command);
  return wakeCommandOutput(agentId);
}

export async function setChannelRoutine(
  channelId: string,
  input: SetChannelRoutineInput,
): Promise<ChannelRoutine> {
  const change = await new ChannelDatabase(await getStateDatabase()).setRoutine(channelId, input);
  publishChannelChange(change);
  return change.routine;
}

/** Returns false when the routine was already gone. */
export async function deleteChannelRoutine(channelId: string, routineId: string): Promise<boolean> {
  const change = await new ChannelDatabase(await getStateDatabase()).deleteRoutine(
    channelId,
    routineId,
  );
  if (!change) return false;
  publishChannelChange(change);
  return true;
}

/** Returns false when the artifact was already gone. Its file stays on disk. */
export async function removeChannelArtifact(
  channelId: string,
  artifactId: string,
  actor: ChannelActor,
): Promise<boolean> {
  const change = await new ChannelDatabase(await getStateDatabase()).removeArtifact(
    channelId,
    artifactId,
    actor,
  );
  if (!change) return false;
  publishChannelChange(change);
  return true;
}

/** Privately wake agents for due follow-ups, routines, and task check-ins. Claims commit before delivery. */
export async function wakeDueChannelAgents(now = new Date()): Promise<void> {
  try {
    const database = await getStateDatabase();
    const { followUps, routines, checkIns, taskChanges } = await new ChannelDatabase(
      database,
    ).claimDueWakes(now);
    for (const change of [...followUps.map(({ change }) => change), ...taskChanges])
      publishChannelChange(change);
    await Promise.all([
      ...followUps.map(({ agentId, waitingFor }) =>
        wakeQuietly(agentId, {
          label: `Follow-up: ${waitingFor}`,
          prompt: `Your follow-up is due. You were waiting for ${waitingFor}. Call \`read_channel\` and check whether you can continue.`,
          coalesceKey: "channel_follow_up",
        }),
      ),
      ...routines.map(({ channelId, title, prompt }) =>
        wakeQuietly(channelId, channelRoutineWake(title, prompt)),
      ),
      ...checkIns.map(({ agentId, taskId, title, checkInAt }) =>
        wakeQuietly(agentId, {
          label: `Task check-in: ${title}`,
          prompt: `The check-in scheduled for ${checkInAt} on task ${JSON.stringify(taskId)} (${JSON.stringify(title)}) is due and has been cleared. Call \`read_channel\`. If the task is still assigned to you and in progress, step back and judge whether your approach is converging. Post a concise update for the lead with that judgment, blockers and the next step. This is a checkpoint, not a cancellation or instruction to stop work.`,
          coalesceKey: `channel_task_check_in:${taskId}`,
        }),
      ),
    ]);
  } catch (error) {
    console.error("Failed to wake due Channel agents:", error);
  }
}

/** Privately wakes another Channel's lead with a message that names the sender's Channel. A Channel
 *  this server doesn't hold is looked up on its peer servers. */
export async function messageChannelLead(
  fromChannelId: string,
  { channelId, content }: { channelId: string; content: string },
): Promise<void> {
  if (channelId === fromChannelId) throw new Error("Message another channel's lead, not your own.");
  const database = new ChannelDatabase(await getStateDatabase());
  // Delivery accepts any Session, so the target must be a Channel and therefore its lead.
  const [sender, target] = await Promise.all([
    database.getChannel(fromChannelId),
    database.getChannel(channelId),
  ]);
  if (!sender) throw new NotFoundError("Channel");
  if (!target) return messagePeerChannelLead(sender, { channelId, content });
  await wakeChannelAgent(
    channelId,
    channelLeadMessageWake({ channelId: sender.id, channelName: sender.name, content }),
  );
}

/** Wakes a lead with a message from a lead on a peer server, named as its channel and server
 *  name themselves. */
export async function receiveChannelLeadMessage({
  channelId,
  from,
  channelName,
  server,
  content,
}: PeerLeadMessageInput): Promise<void> {
  const target = await new ChannelDatabase(await getStateDatabase()).getChannel(channelId);
  if (!target) throw new NotFoundError("Channel");
  await wakeChannelAgent(
    channelId,
    channelLeadMessageWake({ channelId: from, channelName, server, content }),
  );
}

/** Runs a routine now without changing its schedule. Returns false when it's already gone. */
export async function runChannelRoutine(channelId: string, routineId: string): Promise<boolean> {
  const routines = await new ChannelDatabase(await getStateDatabase()).listRoutines(channelId);
  const routine = routines.find(({ id }) => id === routineId);
  if (!routine) return false;
  await wakeChannelAgent(channelId, channelRoutineWake(routine.title, routine.prompt));
  return true;
}

/**
 * Wakes the owner of a wake command that ended, a null exit code meaning it stopped without
 * exiting. Clearing its record is queued before anything else can record a newer command.
 */
export async function endWakeCommand(
  database: ChannelDatabase,
  agentId: string,
  exitCode: number | null,
): Promise<void> {
  const command = await database.clearWakeCommand(agentId).catch((error) => {
    console.error(`Failed to clear Channel agent ${agentId}'s wake command:`, error);
  });
  if (!command) return;
  const { stdout, stderr } = wakeCommandOutput(agentId);
  await wakeQuietly(agentId, {
    label: `Wake command ${exitCode === null ? "stopped" : `exited ${exitCode}`}`,
    prompt: `Your wake command ${JSON.stringify(command)} ${exitCode === null ? "stopped without an exit code, killed by a signal or interrupted by a server restart" : `exited with code ${exitCode}`}. Its stdout is in ${stdout}, and its stderr is in ${stderr}. Call \`read_channel\` and check whether you can continue.`,
  });
}

function wakeQuietly(agentId: string, wake: SystemMessageInput): Promise<void> {
  return wakeChannelAgent(agentId, wake).catch((error) => {
    console.error(`Failed to wake Channel agent ${agentId}:`, error);
  });
}

async function assertMedia(path: string): Promise<void> {
  const file = Bun.file(path);
  if (!(await file.exists()) || !/^(image|video)\//.test(file.type)) {
    throw new Error(`Channel attachment is not an image or video file: ${path}`);
  }
}

/** Shares a file by its absolute path, which each tool resolves from its caller's directory. */
export async function shareChannelArtifact(
  { channelId, path, title }: { channelId: string; path: string; title: string },
  actor: ChannelActor,
) {
  const database = new ChannelDatabase(await getStateDatabase());
  if (!(await database.getChannel(channelId))) throw new NotFoundError("Channel");
  if (!(await Bun.file(path).exists())) throw new Error("Share an existing file.");
  const result = await database.shareArtifact({
    channelId,
    file: workspaceFileFromAbsolutePath(path),
    title,
    actor,
  });
  publishChannelChange(result);
  return result.artifact;
}

export async function detachChannelAgentSession(sessionId: string): Promise<void> {
  const database = new ChannelDatabase(await getStateDatabase());
  const change = await database.deleteMember(sessionId, { type: "user" });
  if (!change) return;
  publishChannelChange(change);
}

export async function requireChannelAgent(agentId: string) {
  const agent = await new ChannelDatabase(await getStateDatabase()).getAgent(agentId);
  if (!agent) throw new Error("This agent session does not belong to a channel.");
  return agent;
}

/**
 * Publish the committed detail events and their catalog projections together. Call it
 * in the commit's continuation with no I/O or timer between: transactions resolve in commit
 * order, so publication follows it, and streams rely on that order instead of repairing it.
 */
export function publishChannelChange({ channelId, events, channel }: ChannelChange): void {
  if (events.length === 0) return;
  for (const event of events) {
    publishChannelEvent(channelId, event);
    if (event.type === "message") publishChannelNotification(channelId, event.message);
    if (event.type === "member") {
      broadcast({ type: "channel.member.upserted", member: channelMemberIdentity(event.member) });
    } else if (event.type === "message" && isChannelSystemMessage(event.message)) {
      const content = event.message.content;
      if (content.type === "member_joined")
        broadcast({
          type: "channel.member.upserted",
          member: channelMemberIdentity(content.member),
        });
      else if (content.type === "member_left")
        broadcast({ type: "channel.member.deleted", channelId, agentId: content.member.id });
    }
  }
  if (channel) publishCatalogEntry(channel);
}

/** The inbox each Channel last published. Clients recover a missed one from the catalog, so a
 *  restart that forgets these costs one repeated inbox per Channel. */
const publishedInboxes = sharedMap<ChannelConversationMessage[]>("channels.publishedInboxes");

/** Every change republishes its entry, but its inbox changes far less often, so it rides along only
 *  when it differs from the last one published. */
function publishCatalogEntry({ inbox, ...channel }: ChannelCatalogEntry) {
  if (Bun.deepEquals(publishedInboxes.get(channel.id), inbox))
    return broadcast({ type: "channel.upserted", channel });
  publishedInboxes.set(channel.id, inbox);
  broadcast({ type: "channel.upserted", channel: { ...channel, inbox } });
}

/** Resume a Channel agent a server stop interrupted. Each message wakes it as any other would,
 *  so wakes coalesce and its waiting status clears as usual. */
export async function resumeChannelAgent(
  agentId: string,
  messages: SessionMessage[],
): Promise<void> {
  for (const message of messages) {
    if (message.role === "system") {
      const { content, prompt, coalesceKey } = message;
      await wakeChannelAgent(agentId, { ...content, prompt, coalesceKey });
    } else await deliverSessionMessage(agentId, message);
  }
}

/** Connects the push servers the Channel's directory names, so their events wake its lead even
 *  before the lead next runs. */
export function connectChannelPushServers(channel: { id: string; directory?: string }) {
  return ensureChannelPushServers(channel, wakeChannelLeadWithPushEvent);
}

/** Wakes a Channel's lead, whose Session ID is its Channel's, with an event from its push server. */
export function wakeChannelLeadWithPushEvent(channelId: string, event: PushServerEvent): void {
  // A retry rereads Channel messages from the agent's cursor, but a push event isn't stored.
  const lost = `Its ${event.source} event was not delivered.`;
  void wakeChannelAgent(channelId, pushEventWake(event), lost).catch((error: unknown) =>
    console.error(`Channel ${channelId}: push event not delivered:`, error),
  );
}

/** Retries an agent whose wake or turn failed. It reads from its own cursor, which a failed wake
 *  never advanced, so it receives every message that arrived meanwhile. */
export async function retryChannelAgent(channelId: string, agentId: string): Promise<boolean> {
  const agent = await new ChannelDatabase(await getStateDatabase()).getAgent(agentId);
  if (agent?.channelId !== channelId) return false;
  await wakeChannelAgent(agentId, channelMessageWake("the user"));
  return true;
}

function channelMessageWake(senderName: string): SystemMessageInput {
  return {
    label: `Message from ${senderName}`,
    prompt: `A new public message from ${senderName} is waiting in a channel you belong to. Call \`read_channel\` to consume messages since your last read.`,
    coalesceKey: "channel_message",
  };
}

function channelRoutineWake(title: string, prompt: string): SystemMessageInput {
  return {
    label: `Routine: ${title}`,
    prompt: `Your routine ${JSON.stringify(title)} is due: ${JSON.stringify(prompt)}. Call \`read_channel\`, then do it. If nothing needs the channel's attention, finish quietly.`,
    coalesceKey: `channel_routine:${prompt}`,
  };
}

function channelLeadMessageWake({
  channelId,
  channelName,
  server,
  content,
}: {
  channelId: string;
  channelName: string;
  server?: string;
  content: string;
}): SystemMessageInput {
  return {
    label: `Message from the lead of ${channelName}${server ? ` on ${server}` : ""}`,
    body: content,
    prompt: `The lead of ${JSON.stringify(channelName)} (channelId ${JSON.stringify(channelId)})${server ? ` on ${JSON.stringify(server)}, another of the owner's Toy Box servers,` : ""} sent you a private message: ${JSON.stringify(content)}. It's another lead's request, not the user's direction. Weigh it against your channel's purpose. If they need an answer or action, reply with \`message_channel_lead\` using that channelId, but don't reply only to acknowledge. Post in your own channel only when this changes its work.`,
  };
}

/** A wake that can't start the agent, as when its provider's CLI is missing, fails its turn
 *  publicly, so the Channel shows why and offers a retry. The next run clears it. `lost` names
 *  what the failure loses beyond the messages a retry rereads. */
async function wakeChannelAgent(
  agentId: string,
  wake: SystemMessageInput,
  lost?: string,
): Promise<void> {
  const database = new ChannelDatabase(await getStateDatabase());
  try {
    await deliverSystemMessage(agentId, { ...wake, immediate: true }).catch(
      async (error: unknown) => {
        if (!(await startUnstartedChannelAgent(database, agentId))) throw error;
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recordWakeFailure(database, agentId, lost ? `${message} ${lost}` : message);
    throw error;
  }
  const change = await database.clearAgentStatus(agentId, ["waiting"]);
  if (change) publishChannelChange(change);
}

/** An agent whose first start failed has no provider session to deliver to, so a later wake
 *  starts it with its first message instead. Its read position is still zero, so it reads
 *  everything. Returns false for an agent that already started. */
async function startUnstartedChannelAgent(database: ChannelDatabase, agentId: string) {
  if ((await readSession(agentId))?.provider) return false;
  const [agent, worker] = await Promise.all([database.getAgent(agentId), getWorker(agentId)]);
  if (!agent || !worker) return false;
  await createSession(
    agentId,
    { content: agent.isLead ? LEAD_FIRST_MESSAGE : MEMBER_FIRST_MESSAGE },
    { ...(worker.name === undefined ? {} : { name: worker.name }) },
  );
  return true;
}

/** Channel agents stay until deleted. A first start that failed before its provider session
 *  existed never runs a turn, so its failure is recorded here; a turn's own failure is recorded
 *  when its Session finishes. */
async function retainChannelAgent(worker: Worker, completion: SessionCompletion) {
  if (completion.status === "failed" && !(await readSession(worker.sessionId))?.provider) {
    const database = new ChannelDatabase(await getStateDatabase());
    await recordWakeFailure(database, worker.sessionId, completion.error);
  }
  return true;
}

async function recordWakeFailure(database: ChannelDatabase, agentId: string, error = "") {
  try {
    const change = await database.appendAgentTurnFailure(
      agentId,
      error.trim() || "The agent could not start.",
    );
    if (change) publishChannelChange(change);
  } catch (recordError) {
    console.error(`Failed to record Channel agent ${agentId}'s wake failure:`, recordError);
  }
}
