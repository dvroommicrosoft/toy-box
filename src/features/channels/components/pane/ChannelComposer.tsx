import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { RequestAction } from "@channels/components/RequestAction";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";
import { RunningIndicator } from "@/shared/ui/running-indicator";
import { useImperativeHandle, useState, type RefObject } from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { AgentAvatar } from "@channels/components/agents/AgentAvatar";
import { AgentCompletionMenu } from "@channels/components/agents/AgentCompletionMenu";
import { agentCompletionSource } from "@channels/components/agents/agentCompletionSource";
import {
  agentHandleFromName,
  CHANNEL_ATTACHMENTS,
  channelArtifactsNewestFirst,
  channelAudienceLabel,
  channelTasksDiff,
  resolveChannelAudience,
  type ChannelAgent,
  type ChannelConversationMessage,
  type ChannelState,
  type PostChannelMessageInput,
} from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { useRevealFile } from "@files/useRevealFile";
import { ComposerTray } from "@sessions/components/outputs/ComposerTray";
import { ChannelQuote } from "./ChannelQuote";
import { RequestReplies } from "@channels/components/RequestReplies";
import { useSavedDraft } from "@workspace/hooks/useSavedDraft";
import { Composer, ComposerSendButton } from "@/shared/composers/Composer";
import { useComposerDraft } from "@/shared/composers/useComposerDraft";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/utils";
import { ChannelBookmarks } from "./ChannelBookmarks";
import { useChannelPane } from "./ChannelPaneContext";
import { useChannelTaskItems, TaskDiff } from "./channelTaskItems";
import { WorkspacePreview } from "@sessions/components/outputs/WorkspacePreview";

/** Starts a message from elsewhere in the pane, continuing whatever draft exists. */
export type ChannelComposerHandle = {
  /** Quotes a message in the draft, answering it while it's an open request. */
  reply: (message: ChannelConversationMessage) => void;
  /** Begins a mention, so its menu can address or add an agent. */
  mention: () => void;
  /** Answers a request without touching the draft; a failure shows in the composer. */
  answer: (sequence: number, content: string) => void;
};

export function ChannelComposer({
  channelId,
  state,
  handleRef,
  onSubmit,
  onShowMessage,
  onLoadPrevious,
}: {
  channelId: string;
  state?: ChannelState;
  handleRef: RefObject<ChannelComposerHandle | null>;
  onSubmit: (
    message: Pick<
      PostChannelMessageInput,
      "content" | "attachments" | "answersRequestSequence" | "replyToSequence"
    >,
  ) => Promise<unknown>;
  /** Shows a message in the transcript, loading older history through it first when needed. */
  onShowMessage: (sequence: number) => void;
  onLoadPrevious: (throughSequence: number) => void;
}) {
  const openArtifact = useRevealFile();
  const channel = state?.channel;
  const diff = channelTasksDiff(channel?.tasks ?? []);
  const requests = state?.requests ?? [];
  const needsReply = channel ? channel.requestSequence !== null : false;
  const [replyingTo, setReplyingTo] = useState<number>();
  const { lead, members, agents, bookmarks, presence, agent } = useChannelPane();
  // A reply answers its request while it's open, and otherwise only quotes it.
  const answering =
    replyingTo !== undefined && requests.some(({ sequence }) => sequence === replyingTo);
  const artifacts = channelArtifactsNewestFirst(state?.artifacts ?? []).map(
    ({ file, title, sharedAt }) => ({ file, label: title, time: Date.parse(sharedAt) }),
  );
  const draft = useComposerDraft({
    ...useSavedDraft(`channel:${channelId}`),
    onSend: async (message) => {
      await onSubmit({
        ...message,
        ...(replyingTo === undefined
          ? {}
          : answering
            ? { answersRequestSequence: replyingTo }
            : { replyToSequence: replyingTo }),
      });
      setReplyingTo(undefined);
    },
    disabled: !state,
    attachments: CHANNEL_ATTACHMENTS,
  });
  const answer = (sequence: number, content: string) =>
    void draft.track(onSubmit({ content, answersRequestSequence: sequence }));
  const createMember = useMutation(channelMutations.createMember());
  // Delivery resolves the same audience, so this is exactly who the message will wake.
  const audience = resolveChannelAudience({
    content: draft.value,
    sender: { type: "user" },
    lead,
    members,
    acknowledgedRequest: answering,
  });

  useImperativeHandle(handleRef, () => ({
    reply: (message) => {
      setReplyingTo(message.sequence);
      // An answer reaches the lead already; any other reply wakes its sender by mentioning it.
      const isOpenRequest = requests.some(({ sequence }) => sequence === message.sequence);
      if (!isOpenRequest && message.sender.type === "agent") {
        const mention = `@${agentHandleFromName(agent(message.sender.agentId).name)} `;
        if (!draft.value.startsWith(mention)) draft.setValue(`${mention}${draft.value}`);
      }
      draft.focus();
    },
    mention: () => {
      const { value } = draft;
      draft.setValue(value === "" || /\s$/.test(value) ? `${value}@` : `${value} @`);
      draft.focus();
    },
    answer,
  }));

  const checklist = useChannelTaskItems({
    tasks: channel?.tasks ?? [],
    owners: agents,
    artifacts: state?.artifacts ?? [],
    onArtifactOpen: ({ file }) => openArtifact(file),
    closeOnArtifactOpen: true,
  });

  return (
    <Composer
      draft={draft}
      tray={
        <>
          {replyingTo !== undefined && (
            <ChannelQuote
              sequence={replyingTo}
              onClear={() => setReplyingTo(undefined)}
              className="mx-2 mt-2 w-[calc(100%-1rem)]"
            />
          )}
          <ComposerTray
            artifacts={artifacts}
            checklist={checklist}
            artifactTimeLabel="Shared"
            checklistLabel="Tasks"
            checklistHeaderDetail={diff && <TaskDiff diff={diff} />}
            leadingOutput={
              state &&
              bookmarks.length > 0 && (
                <ChannelBookmarks
                  messages={state.messages}
                  onShow={onShowMessage}
                  onLoad={onLoadPrevious}
                />
              )
            }
            extraOutput={channel?.preview && <WorkspacePreview preview={channel.preview} />}
            onOpenArtifact={openArtifact}
          />
        </>
      }
      completions={{
        sources: [
          agentCompletionSource({
            lead,
            members,
            createMember: (name) => createMember.mutateAsync({ channelId, name }),
          }),
        ],
        menu: (completions) => <AgentCompletionMenu completions={completions} />,
      }}
      controls={
        <>
          <ChannelAudience audience={audience} agentCount={agents.length} />
          {agents.map((agent) => {
            const status = presence[agent.id];
            return (
              status?.state === "error" && (
                <AgentFailed
                  key={agent.id}
                  channelId={channelId}
                  agent={agent}
                  reason={status.text}
                />
              )
            );
          })}
          {requests.map((request) => (
            <InputNeeded
              key={request.sequence}
              request={request}
              onShow={() => onShowMessage(request.sequence)}
              onAnswer={(content) => answer(request.sequence, content)}
            />
          ))}
        </>
      }
      actions={<ComposerSendButton draft={draft} label="Send message" />}
      label="Channel message"
      placeholder={
        needsReply
          ? `Reply to ${lead.name}, or @mention an agent`
          : `Message ${channel ? `#${channel.name}` : "the channel"}, or @mention an agent`
      }
    />
  );
}

/** Who the draft will wake. Mentions that match no agent leave a posted message unheard. */
function ChannelAudience({
  audience,
  agentCount,
}: {
  audience: readonly ChannelAgent[];
  agentCount: number;
}) {
  const summary =
    audience.length === 0
      ? "No agent matches these mentions"
      : `Wakes ${audience.map(({ name }) => name).join(", ")}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            tabIndex={0}
            aria-label={summary}
            className={cn(
              "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-muted px-2 text-xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring",
              audience.length === 0 && "bg-amber-500/10 text-amber-700 dark:text-amber-400",
            )}
          />
        }
      >
        {audience.length === 0 ? (
          "No one will be notified"
        ) : (
          <>
            To
            <span className="flex shrink-0 gap-0.5">
              {audience.map((agent) => (
                <AgentAvatar key={agent.id} agent={agent} className="size-4" />
              ))}
            </span>
            <span className="truncate font-medium text-foreground">
              {channelAudienceLabel(audience, agentCount)}
            </span>
          </>
        )}
      </TooltipTrigger>
      <TooltipContent sideOffset={6}>{summary}</TooltipContent>
    </Tooltip>
  );
}

/** An agent whose last wake or turn failed, which stays until it next runs. Its messages stay
 *  unread, so a retry that starts it delivers them all. */
function AgentFailed({
  channelId,
  agent,
  reason,
}: {
  channelId: string;
  agent: ChannelAgent;
  reason: string;
}) {
  const retry = useMutation(channelMutations.retryAgent(channelId));
  const summary = `${agent.name} couldn't run: ${reason}`;

  return (
    <span
      role="alert"
      title={summary}
      className="inline-flex h-6 min-w-0 items-center gap-1.5 rounded-full bg-destructive/10 pr-0.5 pl-2 text-xs text-destructive"
    >
      <CircleAlert aria-hidden className="size-3.5 shrink-0" />
      <span className="max-w-80 truncate">{summary}</span>
      <button
        type="button"
        disabled={retry.isPending}
        onClick={() => retry.mutate(agent.id)}
        className="shrink-0 rounded-full px-1.5 py-0.5 font-medium hover:bg-destructive/10 disabled:opacity-50"
      >
        {retry.isPending ? "Retrying…" : "Retry"}
      </button>
    </span>
  );
}

/** The lead's pending question: hovering previews it, and clicking scrolls to it. */
function InputNeeded({
  request,
  onShow,
  onAnswer,
}: {
  request: ChannelConversationMessage;
  onShow: () => void;
  onAnswer: (content: string) => void;
}) {
  return (
    <PreviewCard>
      <PreviewCardTrigger
        render={<button type="button" />}
        onClick={onShow}
        className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs hover:bg-muted"
      >
        <RunningIndicator waiting className="size-3.5" />
        Input needed · #{request.sequence}
      </PreviewCardTrigger>
      <PreviewCardContent
        side="top"
        align="start"
        className="max-h-72 w-80 overflow-y-auto text-sm"
      >
        {request.action && <RequestAction action={request.action} className="mb-2" />}
        <AgentMentionMarkdown content={request.content} />
        {request.attachments && (
          <div className="mt-2 flex flex-wrap gap-1">
            <AttachmentGallery attachments={request.attachments} />
          </div>
        )}
        {request.replies && <RequestReplies replies={request.replies} onReply={onAnswer} />}
      </PreviewCardContent>
    </PreviewCard>
  );
}
