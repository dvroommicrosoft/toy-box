import { useRef, useState } from "react";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { CatchBoundary } from "@tanstack/react-router";
import { AlertCircle, MessagesSquare, UserRound } from "lucide-react";
import {
  channelAgentIdentity,
  channelLead,
  isChannelSystemMessage,
  linkedArtifact,
  type ChannelConversationMessage,
} from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { channelQueries } from "@channels/queries";
import { useChannel } from "@channels/useChannel";
import { useMessageToShow } from "@channels/useShowChannelMessage";
import { useRevealFile } from "@files/useRevealFile";
import type { PaneVariant } from "@/shared/panes/PaneSlots";
import { PaneViewMenu } from "@/shared/panes/PaneViewMenu";
import { TranscriptSkeleton } from "@/shared/messages/TranscriptSkeleton";
import { AgentFailed, ChannelComposer, type ChannelComposerHandle } from "../ChannelComposer";
import { ChannelQuote } from "./ChannelQuote";
import { ChannelPaneTray } from "./ChannelPaneTray";
import { ChannelPaneProvider } from "./ChannelPaneContext";
import { ChannelOverview } from "./overview/ChannelOverview";
import { ChannelTranscript, type ChannelTranscriptHandle } from "./transcript/ChannelTranscript";
import type { TranscriptView } from "./transcript/transcriptRows";

const TRANSCRIPT_VIEWS = [
  { value: "all", label: "All messages", Icon: MessagesSquare },
  { value: "yours", label: "Your messages", Icon: UserRound },
] as const;

export function ChannelPane({
  channelId,
  isVisible,
  variant,
}: {
  channelId: string;
  isVisible: boolean;
  variant: PaneVariant;
}) {
  return (
    <CatchBoundary getResetKey={() => channelId} errorComponent={ChannelPaneError}>
      <ChannelContent
        key={channelId}
        channelId={channelId}
        isVisible={isVisible}
        variant={variant}
      />
    </CatchBoundary>
  );
}

function ChannelContent({
  channelId,
  isVisible,
  variant,
}: {
  channelId: string;
  isVisible: boolean;
  variant: PaneVariant;
}) {
  const { state, presence, unreadAfter, connectionError, loadPrevious, postMessage } = useChannel(
    channelId,
    { visible: isVisible },
  );
  const { data: entry } = useSuspenseQuery({
    ...channelQueries.list,
    select: ({ channels }) => channels.find(({ id }) => id === channelId),
  });
  const transcriptRef = useRef<ChannelTranscriptHandle>(null);
  const showMessage = (sequence: number) => transcriptRef.current?.showMessage(sequence);
  const messageToShow = useMessageToShow(channelId);
  const composerRef = useRef<ChannelComposerHandle>(null);
  const [view, setView] = useState<TranscriptView>("all");
  const { mutate: bookmark } = useMutation(channelMutations.bookmark());
  const { mutate: resolveRequest } = useMutation(channelMutations.resolveRequest());
  const revealFile = useRevealFile();
  // The lead is intrinsic, so the composer can address it before the first snapshot arrives.
  const lead = state?.lead ?? channelLead(channelId);
  const members = state?.members ?? [];
  const agents = [lead, ...members];
  const requests = state?.requests ?? [];
  const [replyingTo, setReplyingTo] = useState<number>();
  // A reply answers its request while it's open, and otherwise only quotes it.
  const answering =
    replyingTo !== undefined && requests.some(({ sequence }) => sequence === replyingTo);
  const send = (message: Parameters<typeof postMessage>[0]) => {
    transcriptRef.current?.followNextPost();
    return postMessage(message);
  };

  return (
    <ChannelPaneProvider
      value={{
        lead,
        members,
        agents,
        requests,
        agent: (id) => channelAgentIdentity(agents, id),
        presence,
        bookmarks: state?.bookmarks ?? [],
        bookmark: (sequence, bookmarked) => bookmark({ channelId, sequence, bookmarked }),
        message: (sequence) =>
          state?.messages.find(
            (message): message is ChannelConversationMessage =>
              message.sequence === sequence && !isChannelSystemMessage(message),
          ),
        showMessage,
        reply: (message) => {
          setReplyingTo(message.sequence);
          // An answer reaches the lead already; any other reply wakes its sender by mentioning it.
          const isOpenRequest = requests.some(({ sequence }) => sequence === message.sequence);
          composerRef.current?.reply(
            !isOpenRequest && message.sender.type === "agent"
              ? channelAgentIdentity(agents, message.sender.agentId)
              : undefined,
          );
        },
        answer: (sequence, content) => composerRef.current?.answer(sequence, content),
        resolve: (sequence) => resolveRequest({ channelId, requestId: sequence }),
        mention: () => composerRef.current?.mention(),
        openArtifactLink: (href) => {
          const artifact =
            state &&
            linkedArtifact(href, {
              artifacts: state.artifacts,
              directory: state.channel.directory,
            });
          return artifact && (() => revealFile(artifact.file));
        },
      }}
    >
      <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)_auto] grid-rows-[minmax(0,1fr)_auto] bg-background">
        {state && (
          <ChannelOverview
            channel={state.channel}
            entry={entry}
            artifacts={state.artifacts}
            routines={state.routines}
            variant={variant}
            actions={<PaneViewMenu view={view} views={TRANSCRIPT_VIEWS} onViewChange={setView} />}
          />
        )}
        <div className="col-start-1 row-start-1 min-h-0">
          {state ? (
            <ChannelTranscript
              // Each view lands afresh, since its rows and their keys differ.
              key={view}
              messages={state.messages}
              view={view}
              unreadAfter={unreadAfter}
              handleRef={transcriptRef}
              onLoadPrevious={loadPrevious}
              messageToShow={messageToShow}
            />
          ) : (
            <TranscriptSkeleton />
          )}
        </div>
        <div className="col-start-1 row-start-2 shrink-0 border-t bg-background px-4 pt-4 md:pb-4">
          {connectionError && (
            <p
              role="status"
              className="mb-2 flex items-center gap-1.5 text-xs text-destructive select-text"
            >
              <AlertCircle className="size-3.5 shrink-0" />
              Not connected: {connectionError} Reconnecting…
            </p>
          )}
          {entry && (
            <ChannelComposer
              channel={entry}
              agents={{ lead, members }}
              handleRef={composerRef}
              answering={answering}
              onSubmit={async (message) => {
                // A suggested reply answers its own request and leaves the draft's quote alone.
                if (message.answersRequestSequence !== undefined || replyingTo === undefined) {
                  return send(message);
                }
                await send({
                  ...message,
                  ...(answering
                    ? { answersRequestSequence: replyingTo }
                    : { replyToSequence: replyingTo }),
                });
                setReplyingTo(undefined);
              }}
              onShowRequest={showMessage}
              alerts={agents.map((agent) => {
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
              tray={
                <>
                  {replyingTo !== undefined && (
                    <ChannelQuote
                      sequence={replyingTo}
                      onClear={() => setReplyingTo(undefined)}
                      className="mx-2 mt-2 w-[calc(100%-1rem)]"
                    />
                  )}
                  <ChannelPaneTray
                    state={state}
                    onShowMessage={showMessage}
                    onLoadPrevious={loadPrevious}
                  />
                </>
              }
            />
          )}
        </div>
      </div>
    </ChannelPaneProvider>
  );
}

function ChannelPaneError({ error }: { error: unknown }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
      <AlertCircle className="size-6 text-destructive" />
      <p className="font-medium">Channel unavailable</p>
      <p className="text-sm text-muted-foreground">
        {error instanceof Error ? error.message : "It may have been deleted."}
      </p>
    </div>
  );
}
