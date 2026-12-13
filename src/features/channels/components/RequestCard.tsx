import type { ReactNode } from "react";
import type { ChannelConversationMessage } from "@channels/model";
import { AttachmentGallery } from "@/shared/attachments/AttachmentGallery";
import { waitingOutlineClassName } from "@/shared/ui/running-indicator";
import { cn } from "@/shared/utils";
import { RequestAction } from "./RequestAction";
import { RequestReplies } from "./RequestReplies";

export const bubbleClassName =
  "relative rounded-xl border bg-secondary-background px-3.5 py-2.5 text-left text-sm";

/** An open request in an inbox: its message, then suggested replies that each answer just this
 *  request and a Resolve button, held by its action below the message when it has one. */
export function RequestCard(props: {
  message: ChannelConversationMessage;
  children: ReactNode;
  onReply: (reply: string) => void;
  onResolve: () => void;
  disabled?: boolean;
}) {
  const { message, children, onReply, onResolve, disabled } = props;
  if (message.action) {
    return (
      <>
        <div className={bubbleClassName}>
          {children}
          <AgentFilmstrip attachments={message.attachments} />
        </div>
        <RequestAction
          action={message.action}
          replies={message.replies}
          onReply={onReply}
          onResolve={onResolve}
          className="mt-2"
        />
      </>
    );
  }
  return (
    <div className={cn(bubbleClassName, waitingOutlineClassName)}>
      {children}
      <AgentFilmstrip attachments={message.attachments} />
      <RequestReplies
        replies={message.replies}
        onReply={onReply}
        onResolve={onResolve}
        disabled={disabled}
      />
    </div>
  );
}

export function AgentFilmstrip({ attachments }: Pick<ChannelConversationMessage, "attachments">) {
  return attachments?.length ? (
    <div className="mt-2 flex flex-wrap gap-1.5">
      <AttachmentGallery attachments={attachments} variant="filmstrip" />
    </div>
  ) : null;
}
