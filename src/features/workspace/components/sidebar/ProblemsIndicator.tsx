import { TriangleAlert } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { useWorkspaceSelector } from "../../hooks/state";

/** Server-wide failures (a missing provider CLI, a failed MCP server); hidden when none. */
export function ProblemsIndicator() {
  const problems = useWorkspaceSelector((workspace) => workspace.problems);
  if (!problems.length) return null;

  const label = `${problems.length} server ${problems.length === 1 ? "problem" : "problems"}`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={label}
            className="flex items-center gap-1 text-xs text-destructive transition-colors hover:text-destructive/80"
          />
        }
      >
        <TriangleAlert className="size-4" aria-hidden="true" />
        <span>{problems.length}</span>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-96 max-w-[90vw] space-y-3">
        <p className="text-sm font-medium">{label}</p>
        <ul className="max-h-80 space-y-3 overflow-y-auto">
          {problems.map((problem) => (
            <li key={problem.id} className="space-y-0.5 text-xs select-text">
              <p className="font-medium">{problem.source}</p>
              <p className="break-words whitespace-pre-wrap text-muted-foreground">
                {problem.message}
              </p>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
