/** Pure geometry and overlay policy of the desktop grid host, which owns their effects. */

import type { WorkspacePane } from "@workspace/model/panes";

export type WorkspaceGridLayout = {
  rows: [top: number, bottom: number];
  top: [left: number, right: number];
  bottom: [left: number, right: number];
};

/** The canonical even-split layout for a pane count, before any user resizing. */
export function defaultWorkspaceGridLayout(count: number): WorkspaceGridLayout {
  return {
    rows: count >= 3 ? [50, 50] : [100, 0],
    top: count >= 2 ? [50, 50] : [100, 0],
    bottom: count >= 4 ? [50, 50] : [100, 0],
  };
}

/** A split keeps its user-set sizes while it stays split; every other split takes the new count's canonical size. */
export function applyWorkspaceGridCountChange(
  prevCount: number,
  nextCount: number,
  layout: WorkspaceGridLayout,
): WorkspaceGridLayout {
  if (nextCount === prevCount) return layout;

  const canonical = defaultWorkspaceGridLayout(nextCount);
  const staysSplit = (minCount: number) => prevCount >= minCount && nextCount >= minCount;
  return {
    rows: staysSplit(3) ? layout.rows : canonical.rows,
    top: staysSplit(2) ? layout.top : canonical.top,
    bottom: staysSplit(4) ? layout.bottom : canonical.bottom,
  };
}

export function resolveGridSessionOverlayId(
  pane: WorkspacePane,
  panes: readonly WorkspacePane[],
  isMaximized: boolean,
): string | undefined {
  const sourceSessionId = pane.sessionId;
  if (pane.kind === "session" || sourceSessionId === undefined) return undefined;

  const sourceSessionIsVisible = panes.some(
    (candidate) => candidate.kind === "session" && candidate.sessionId === sourceSessionId,
  );
  return isMaximized || !sourceSessionIsVisible ? sourceSessionId : undefined;
}
