import { useEffect, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { Hash } from "lucide-react";
import { ChannelDialog } from "@channels/components/ChannelDialog";
import {
  CHANNELS_EMPTY_MESSAGE,
  CreateChannelButton,
  useChannelListItems,
} from "@channels/components/sidebar/ChannelsPanel";
import { createChannelPane } from "@channels/model";
import { channelQueries } from "@channels/queries";
import { useHasModels } from "@providers/useModels";
import type { Command } from "@/shared/commands/command";
import { CommandProvider } from "@/shared/commands/CommandProvider";
import { DialogHost, openDialog } from "@/shared/dialogs/DialogHost";
import { SidebarList } from "@/shared/sidebar/SidebarList";
import { WorkspacePager } from "@workspace/components/panes/hosts/WorkspacePager";
import { LayoutPrefsProvider, loadWorkspaceLayout } from "@workspace/hooks/layout/layoutPrefs";
import { WorkspaceRootsProvider } from "@workspace/hooks/layout/roots";
import {
  focusWorkspaceSurfacePane,
  useSurfacePanes,
  WorkspaceSurfaceProvider,
} from "@workspace/hooks/layout/surface";
import { useWorkspaceSync } from "@workspace/hooks/useWorkspaceSync";
import type { WorkspacePane } from "@workspace/model/panes";

/**
 * Channels alone, for another app to frame as a sidebar or tab: the list, and in its place the
 * open Channel with a way back. The open Channel lives in the URL so a reload keeps it.
 */
export const Route = createFileRoute("/embed/channels")({
  validateSearch: (search: Record<string, unknown>): { channel?: string } =>
    typeof search.channel === "string" && search.channel ? { channel: search.channel } : {},
  loader: loadWorkspaceLayout,
  component: () => (
    <LayoutPrefsProvider initialLayout={Route.useLoaderData()}>
      <EmbeddedChannels />
    </LayoutPrefsProvider>
  ),
});

function EmbeddedChannels() {
  const navigate = useNavigate({ from: Route.fullPath });
  const { workspaceRevision } = Route.useRouteContext();
  const { channel: channelId } = Route.useSearch();
  useWorkspaceSync(workspaceRevision);
  const hasModels = useHasModels();
  const { data: channelList } = useQuery(channelQueries.list);

  // Panes the open Channel reveals, such as a shared artifact, page beside it.
  const [opened, setOpened] = useState<{ channelId?: string; panes: WorkspacePane[] }>({
    panes: [],
  });
  const openedPanes = opened.channelId === channelId ? opened.panes : [];
  const channelPane = channelId ? createChannelPane(channelId) : undefined;
  const rootPanes = channelPane ? [channelPane, ...openedPanes] : [];
  const visiblePanes = useSurfacePanes("main", rootPanes);

  function showChannel(id: string | undefined) {
    void navigate({ search: id ? { channel: id } : {} });
  }

  function openPane(pane: WorkspacePane) {
    if (pane.kind === "channel") return showChannel(pane.channelId);
    if (!channelId) return;
    setOpened({
      channelId,
      panes: [...openedPanes.filter(({ id }) => id !== pane.id), pane],
    });
    focusWorkspaceSurfacePane("main", pane.id);
  }

  function closePane(pane: WorkspacePane) {
    setOpened({ channelId, panes: openedPanes.filter(({ id }) => id !== pane.id) });
  }

  // A deleted Channel returns to the list.
  const isStale =
    channelId !== undefined &&
    channelList !== undefined &&
    !channelList.channels.some(({ id }) => id === channelId);
  useEffect(() => {
    if (isStale) void navigate({ search: {}, replace: true });
  }, [isStale, navigate]);

  const commands: Command[] = [
    {
      id: "channel.create",
      title: "New channel",
      icon: Hash,
      disabled: !hasModels,
      run: () => openDialog(ChannelDialog),
    },
  ];

  return (
    <CommandProvider commands={commands}>
      <WorkspaceSurfaceProvider surface="main" panes={visiblePanes} onOpen={openPane}>
        <WorkspaceRootsProvider
          value={{
            selectRoot: (pane) => openPane(pane),
            openRoot: async (pane) => openPane(pane),
            isOpen: (pane) => visiblePanes.some(({ id }) => id === pane.id),
          }}
        >
          {channelPane ? (
            <WorkspacePager
              panes={visiblePanes}
              primaryPaneId={channelPane.id}
              onBack={() => showChannel(undefined)}
              backLabel="Channels"
              resolvePaneClose={(pane) =>
                openedPanes.some(({ id }) => id === pane.id) ? () => closePane(pane) : undefined
              }
            />
          ) : (
            <ChannelList />
          )}
          <DialogHost />
        </WorkspaceRootsProvider>
      </WorkspaceSurfaceProvider>
    </CommandProvider>
  );
}

function ChannelList() {
  const { items } = useChannelListItems(false);

  return (
    <div className="flex h-full min-h-0 flex-col bg-panel">
      <div className="flex min-h-11 shrink-0 items-center gap-2 border-b bg-background px-3">
        <span className="section-heading flex-1">Channels</span>
        <CreateChannelButton />
      </div>
      <SidebarList
        rootClassName="min-h-0 flex-1"
        className="px-3 py-2"
        emptyState={
          <p className="px-2 py-3 text-sm text-muted-foreground italic">{CHANNELS_EMPTY_MESSAGE}</p>
        }
      >
        {items}
      </SidebarList>
    </div>
  );
}
