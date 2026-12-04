import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { type ChannelConversationMessage } from "@channels/model";
import { UserMessage } from "@/shared/messages/UserMessage";
import { ClockTime } from "@/shared/ui/clock-time";
import { BookmarkToggle } from "../ChannelBookmarks";
import { ChannelQuote } from "../ChannelQuote";
import { ChannelReactions } from "./ChannelReactions";

/** The user's message, shown as in a session, under any message it quotes and with the reactions
 *  agents gave it. */
export function ChannelUserMessage({ message }: { message: ChannelConversationMessage }) {
  const quoted = message.answersRequestSequence ?? message.replyToSequence;
  return (
    <div data-sequence={message.sequence} className="flex flex-col items-end gap-1">
      {quoted !== undefined && (
        <ChannelQuote sequence={quoted} className="max-w-[min(80%,28rem)]" />
      )}
      <UserMessage
        message={message}
        time={<ClockTime className="text-xs text-muted-foreground" date={message.timestamp} />}
        extraActions={
          <>
            <ChannelReactions message={message} className="mr-1" />
            <BookmarkToggle sequence={message.sequence} />
          </>
        }
      >
        <AgentMentionMarkdown content={message.content} onAccent />
      </UserMessage>
    </div>
  );
}
