import { Check } from "lucide-react";
import { Button } from "@/shared/ui/button";

/** A pending request's responses: suggested replies, each answering it with its label, and a way
 *  to resolve it without replying. */
export function RequestReplies({
  replies = [],
  onReply,
  onResolve,
  disabled,
}: {
  replies?: readonly string[];
  onReply?: (reply: string) => void;
  onResolve?: () => void;
  disabled?: boolean;
}) {
  const choices = onReply ? replies : [];
  if (!choices.length && !onResolve) return null;
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {choices.map((label) => (
        <Button
          key={label}
          variant="outline"
          size="sm"
          className="h-auto min-h-8 max-w-full whitespace-normal py-1 text-left max-md:min-h-10"
          disabled={disabled}
          aria-label={`Send: ${label}`}
          onClick={() => onReply?.(label)}
        >
          <span className="min-w-0 wrap-anywhere">{label}</span>
        </Button>
      ))}
      {onResolve && (
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          disabled={disabled}
          onClick={onResolve}
        >
          <Check aria-hidden />
          Resolve
        </Button>
      )}
    </div>
  );
}
