import { Check } from "lucide-react";
import { Button } from "@/shared/ui/button";

/** A pending request's responses: suggested replies, each answering it with its label, and a way
 *  to resolve it without replying. */
export function RequestReplies({
  replies = [],
  onReply,
  onResolve,
}: {
  replies?: readonly string[];
  onReply?: (reply: string) => void;
  onResolve?: () => void;
}) {
  const choices = onReply ? replies : [];
  if (!choices.length && !onResolve) return null;
  return (
    <div className="mt-2.5 flex flex-wrap gap-1.5">
      {choices.map((label) => (
        <Button key={label} variant="outline" size="sm" onClick={() => onReply?.(label)}>
          {label}
        </Button>
      ))}
      {onResolve && (
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onResolve}>
          <Check aria-hidden />
          Resolve
        </Button>
      )}
    </div>
  );
}
