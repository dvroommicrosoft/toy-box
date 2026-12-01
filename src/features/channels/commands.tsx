import { FolderOpen, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { OpenFileDialog } from "@files/components/browser/OpenFileDialog";
import type { Command } from "@/shared/commands/command";
import { entityGroupCommands } from "@/shared/commands/entityGroupCommands";
import type { EntityGroup } from "@/shared/entityGroup";
import { DestructiveConfirmationDialog } from "@/shared/dialogs/DestructiveConfirmationDialog";
import { openDialog } from "@/shared/dialogs/DialogHost";
import { ChannelDialog } from "./components/ChannelDialog";
import type { ChannelCatalogEntry } from "./model";
import { channelMutations } from "./mutations";

/**
 * What can be done to a Channel wherever it's offered: its sidebar menu, its overview, or its row
 * in the command palette. Browsing files is offered only when it has a working directory.
 */
export function channelCommands(
  channel: ChannelCatalogEntry,
  setGroup: (group: EntityGroup) => void,
): Command[] {
  const { directory } = channel;

  return [
    ...entityGroupCommands("channel", channel.group, setGroup),
    {
      id: "channel.edit",
      title: "Edit channel",
      icon: Pencil,
      run: () => openDialog((dialog) => <ChannelDialog {...dialog} channel={channel} />),
    },
    ...(directory
      ? [
          {
            id: "channel.browseFiles",
            title: "Browse files",
            icon: FolderOpen,
            run: () => openDialog((dialog) => <OpenFileDialog {...dialog} directory={directory} />),
          },
        ]
      : []),
    {
      id: "channel.reloadAgents",
      title: "Reload agents",
      icon: RefreshCw,
      run: () =>
        openDialog((dialog) => (
          <DestructiveConfirmationDialog
            {...dialog}
            title={`Reload agents in #${channel.name}?`}
            description="This stops running turns and starts a fresh session for the lead and each member, so changes to their configuration apply. Messages, tasks, artifacts, and the roster are kept."
            confirmLabel="Reload"
            mutation={channelMutations.reloadAgents(channel.id)}
          />
        )),
    },
    {
      id: "channel.delete",
      title: "Delete channel",
      icon: Trash2,
      destructive: true,
      run: () =>
        openDialog((dialog) => (
          <DestructiveConfirmationDialog
            {...dialog}
            title={`Delete #${channel.name}?`}
            description="This removes the shared transcript and artifact index, and deletes the lead and each member's private channel session. Files in the working directory are not deleted."
            mutation={channelMutations.delete(channel.id)}
          />
        )),
    },
  ];
}
