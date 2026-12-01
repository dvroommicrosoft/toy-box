import { Check } from "lucide-react";
import { AgentMentionMarkdown } from "@channels/components/agents/AgentMentionMarkdown";
import { RequestReplies } from "@channels/components/RequestReplies";
import { notificationPlainText } from "@channels/model/notificationText";
import { RunningIndicator, waitingOutlineClassName } from "@/shared/ui/running-indicator";
import { cn } from "@/shared/utils";

/** Code blocks in an action offer only Copy: the command is there to be run, not saved. */
const actionControls = { code: { copy: true, download: false } } as const;

/** What a request needs the user to do, apart from its message so collapsing never hides it. While
 *  pending it shows the whole action, commands included, with the suggested replies and a Resolve
 *  button; once acknowledged it recedes to one muted line of its plain text. */
export function RequestAction({
  action,
  replies,
  answered = false,
  onReply,
  onResolve,
  className,
}: {
  action: string;
  replies?: readonly string[];
  answered?: boolean;
  onReply?: (reply: string) => void;
  onResolve?: () => void;
  className?: string;
}) {
  if (answered) {
    return (
      <div
        className={cn("flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground", className)}
      >
        <Check className="size-3 shrink-0" aria-label="Resolved" />
        <span className="min-w-0 truncate">{notificationPlainText(action).split("\n")[0]}</span>
      </div>
    );
  }
  return (
    <div
      className={cn(
        "rounded-xl border bg-amber-500/10 px-3.5 py-2.5 text-sm",
        waitingOutlineClassName,
        className,
      )}
    >
      <div className="flex gap-2">
        <RunningIndicator waiting className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 flex-1 font-medium [&_code]:font-normal [&_[data-streamdown=code-block-header]>span]:invisible">
          <AgentMentionMarkdown content={action} controls={actionControls} />
        </div>
      </div>
      <RequestReplies replies={replies} onReply={onReply} onResolve={onResolve} />
    </div>
  );
}
