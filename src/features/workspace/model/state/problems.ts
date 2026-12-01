/** A server-wide failure the user can act on, shown in the workspace health indicator. */
export type WorkspaceProblem = {
  /** Stable key so the same failure replaces itself and a recovery can resolve it. */
  id: string;
  /** What failed, e.g. a provider or channel name. */
  source: string;
  message: string;
};

export function sameProblem(a: WorkspaceProblem | undefined, b: WorkspaceProblem): boolean {
  return !!a && a.source === b.source && a.message === b.message;
}
