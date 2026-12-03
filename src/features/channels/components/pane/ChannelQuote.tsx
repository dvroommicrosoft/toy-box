import { X } from "lucide-react";
import type { ChannelConversationMessage } from "@channels/model";
import { cn } from "@/shared/utils";
import { useChannelPane } from "./ChannelPaneContext";

/** The message a reply quotes: its sender and first lines, which show it in the transcript. A
 *  request quotes its ask, which is what an answer responds to. */
export function ChannelQuote({
  sequence,
  onClear,
  className,
}: {
  sequence: number;
  /** Shown while composing, to stop replying. */
  onClear?: () => void;
  className?: string;
}) {
  const { message, agent, showMessage } = useChannelPane();
  const quoted = message(sequence);
  const sender = !quoted
    ? undefined
    : quoted.sender.type === "agent"
      ? agent(quoted.sender.agentId).name
      : "You";
  return (
    <div
      className={cn(
        "flex max-w-full min-w-0 items-start gap-1 rounded-md border-l-2 border-muted-foreground/40 bg-muted/60 py-1 pr-1 pl-2 text-xs text-muted-foreground",
        className,
      )}
    >
      <button
        type="button"
        className="min-w-0 flex-1 text-left outline-none focus-visible:underline"
        aria-label={sender ? `Show the message from ${sender}` : "Show the earlier message"}
        onClick={() => showMessage(sequence)}
      >
        {quoted ? (
          <>
            <span className="font-medium text-foreground/80">{sender}</span>
            <span className="line-clamp-2 break-words">{quoteText(quoted)}</span>
          </>
        ) : (
          <span>Replying to an earlier message</span>
        )}
      </button>
      {onClear && (
        <button
          type="button"
          className="shrink-0 rounded p-0.5 hover:bg-muted hover:text-foreground"
          aria-label="Stop replying"
          onClick={onClear}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
}

/** Plain text for a two-line excerpt: Markdown marks would only take up its room. */
function quoteText({ action, content }: ChannelConversationMessage) {
  return (action ?? content)
    .replace(/```[^\n]*\n?/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
