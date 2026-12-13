import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { RequestAction } from "@channels/components/RequestAction";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { PreviewCard, PreviewCardContent, PreviewCardTrigger } from "@/shared/ui/preview-card";
import { RunningIndicator } from "@/shared/ui/running-indicator";
import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  type ReactNode,
  type RefObject,
} from "react";
import { useMutation } from "@tanstack/react-query";
import { CircleAlert } from "lucide-react";
import { AgentAvatar } from "@channels/components/agents/AgentAvatar";
import { AgentCompletionMenu } from "@channels/components/agents/AgentCompletionMenu";
import { agentCompletionSource } from "@channels/components/agents/agentCompletionSource";
import { RequestReplies } from "@channels/components/RequestReplies";
import {
  agentHandleFromName,
  CHANNEL_ATTACHMENTS,
  channelAudienceLabel,
  resolveChannelAudience,
  type ChannelAgent,
  type ChannelCatalogEntry,
  type ChannelConversationMessage,
  type ChannelLead,
  type ChannelMember,
  type PostChannelMessageInput,
} from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { useSavedDraft } from "@workspace/hooks/useSavedDraft";
import { Composer, ComposerSendButton } from "@/shared/composers/Composer";
import { useComposerDraft, type ComposerMessage } from "@/shared/composers/useComposerDraft";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { cn } from "@/shared/utils";

/** A message the composer delivers, which may answer a request or quote another message. */
export type ChannelComposerMessage = ComposerMessage &
  Pick<PostChannelMessageInput, "answersRequestSequence" | "replyToSequence">;

/** Starts a message from elsewhere, continuing whatever draft exists. */
export type ChannelComposerHandle = {
  /** Addresses the draft to an agent by mentioning it first, or just focuses it without one. */
  reply: (agent?: ChannelAgent) => void;
  /** Begins a mention, so its menu can address or add an agent. */
  mention: () => void;
  /** Answers a request without touching the draft; a failure shows in the composer. */
  answer: (sequence: number, content: string) => void;
};

/** Writes to a Channel from anywhere: its pane, its sidebar row, or the Inbox. Every host shares
 *  the Channel's saved draft and reads its open requests from the catalog. */
export function ChannelComposer({
  channel,
  agents: { lead, members },
  handleRef,
  autoFocus,
  tray,
  alerts,
  answering = false,
  onShowRequest,
  onIdle,
  onSubmit,
}: {
  channel: Pick<ChannelCatalogEntry, "id" | "name" | "inbox">;
  /** The pane's full roster, or the catalog's identities, which can't be edited from the menu. */
  agents: { lead: ChannelLead; members: readonly (ChannelMember | ChannelAgent)[] };
  handleRef: RefObject<ChannelComposerHandle | null>;
  autoFocus?: boolean;
  tray?: ReactNode;
  /** The host's own notices beside the audience, such as an agent that couldn't run. */
  alerts?: ReactNode;
  /** Whether the draft answers a request, which reaches the lead without a mention. */
  answering?: boolean;
  /** Shows the request in the pane's transcript, from an "Input needed" chip that only a pane has,
   *  since an inbox shows its requests above the composer. */
  onShowRequest?: (sequence: number) => void;
  /** A caught-up inbox dismisses after three seconds with no text or files in the composer. */
  onIdle?: () => void;
  onSubmit: (message: ChannelComposerMessage) => Promise<unknown>;
}) {
  const requests = channel.inbox.filter(({ request }) => request);
  const draft = useComposerDraft({
    ...useSavedDraft(`channel:${channel.id}`),
    onSend: onSubmit,
    autoFocus,
    attachments: CHANNEL_ATTACHMENTS,
  });
  const idle = !!onIdle && !draft.canSubmit && !draft.attachments.pendingCount;
  const dismiss = useEffectEvent(() => onIdle?.());
  useEffect(() => {
    if (!idle) return;
    const timer = setTimeout(dismiss, 3000);
    return () => clearTimeout(timer);
  }, [idle]);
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
    reply: (agent) => {
      const mention = agent && `@${agentHandleFromName(agent.name)} `;
      if (mention && !draft.value.startsWith(mention)) draft.setValue(`${mention}${draft.value}`);
      draft.focus();
    },
    mention: () => {
      const { value } = draft;
      draft.setValue(value === "" || /\s$/.test(value) ? `${value}@` : `${value} @`);
      draft.focus();
    },
    answer,
  }));

  return (
    <Composer
      draft={draft}
      tray={tray}
      completions={{
        sources: [
          agentCompletionSource({
            lead,
            members,
            createMember: (name) => createMember.mutateAsync({ channelId: channel.id, name }),
          }),
        ],
        menu: (completions) => <AgentCompletionMenu completions={completions} />,
      }}
      controls={
        <>
          <ChannelAudience audience={audience} agentCount={members.length + 1} />
          {alerts}
          {onShowRequest &&
            requests.map((request) => (
              <InputNeeded
                key={request.sequence}
                request={request}
                onShow={() => onShowRequest(request.sequence)}
                onAnswer={(content) => answer(request.sequence, content)}
              />
            ))}
        </>
      }
      actions={<ComposerSendButton draft={draft} label="Send message" />}
      label="Channel message"
      placeholder={
        requests.length > 0
          ? `Reply to ${lead.name}, or @mention an agent`
          : `Message #${channel.name}, or @mention an agent`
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
              audience.length === 0 && "bg-waiting/4 text-waiting dark:bg-waiting/10",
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
export function AgentFailed({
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
