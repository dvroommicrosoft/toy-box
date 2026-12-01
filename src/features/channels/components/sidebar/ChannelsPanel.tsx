import { useMutation } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { ChannelAvatar } from "@channels/components/ChannelAvatar";
import { WorkingAgents } from "@channels/components/agents/WorkingAgents";
import { channelCommands } from "@channels/commands";
import { channelAttention, createChannelPane } from "@channels/model";
import { channelMutations } from "@channels/mutations";
import { useChannels } from "@channels/useChannels";
import { CommandButton } from "@/shared/commands/CommandButton";
import { CommandMenuItems } from "@/shared/commands/CommandMenuItem";
import { groupEntities } from "@/shared/entityGroup";
import { SidebarListHeading } from "@/shared/sidebar/SidebarList";
import { SidebarListItem } from "@/shared/sidebar/SidebarListItem";
import { SidebarPanel } from "@/shared/sidebar/SidebarPanel";
import { RelativeTime } from "@/shared/ui/relative-time";
import { SessionLocationBadge } from "@sessions/components/location/SessionLocationBadge";
import { useWorkspaceRoots } from "@workspace/hooks/layout/roots";
import { channelSidebarStatus } from "./status";
import { ChannelRequestPreview } from "./ChannelRequestPreview";

export const CHANNELS_EMPTY_MESSAGE = "Channels keep a team of agents working together.";

export function ChannelsPanel({
  isExpanded,
  onExpandedChange,
  showArchived,
}: {
  isExpanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  showArchived: boolean;
}) {
  const { items, activity, count } = useChannelListItems(showArchived);

  return (
    <SidebarPanel
      title="Channels"
      isExpanded={isExpanded}
      onExpandedChange={onExpandedChange}
      activity={activity}
      action={<CreateChannelButton />}
      emptyMessage={CHANNELS_EMPTY_MESSAGE}
      count={count}
    >
      {items}
    </SidebarPanel>
  );
}

export function CreateChannelButton() {
  return (
    <CommandButton command="channel.create" size="icon" variant="ghost" className="h-6 w-6">
      <Plus className="h-4 w-4" />
    </CommandButton>
  );
}

/** Keyed rows per Channel under their group headings, opened through the workspace roots, what
 *  they're doing, and how many aren't archived. */
export function useChannelListItems(showArchived: boolean) {
  const { selectRoot, isOpen } = useWorkspaceRoots();
  const channels = useChannels();
  const { mutate: setGroup } = useMutation(channelMutations.setGroup());

  const rows = channels.map((entry) => {
    const attention = channelAttention(entry.channel, isOpen(createChannelPane(entry.channel.id)));
    return {
      ...entry,
      group: entry.channel.group,
      status: attention && channelSidebarStatus(entry.channel, attention),
    };
  });

  const activity = {
    waiting: rows.some(({ status }) => status?.kind === "waiting"),
    finished: rows.some(({ status }) => status?.kind === "finished"),
    unread: rows.some(({ status }) => status?.kind === "unread"),
    running: channels.some(({ agents }) => agents.some(({ isWorking }) => isWorking)),
  };

  function renderRow({ channel, agents, status }: (typeof rows)[number]) {
    const { directory, request } = channel;
    const row = (
      <SidebarListItem
        key={channel.id}
        title={channel.name}
        group={channel.group}
        titleContent={
          <span className="flex items-center gap-3">
            <span>{channel.name}</span>
            <WorkingAgents
              working={agents.filter(({ isWorking }) => isWorking).map((agent) => ({ agent }))}
              variant="compact"
            />
          </span>
        }
        icon={<ChannelAvatar avatar={channel.avatar} className="size-7" />}
        time={<RelativeTime date={channel.updatedAt} />}
        badge={directory ? <SessionLocationBadge cwd={directory} /> : undefined}
        menuItems={
          <CommandMenuItems
            commands={channelCommands(channel, (group) => setGroup({ channel, group }))}
          />
        }
        status={status}
        isActive={isOpen(createChannelPane(channel.id))}
        onClick={(event) =>
          selectRoot(createChannelPane(channel.id), event.metaKey || event.ctrlKey)
        }
      />
    );
    return request ? (
      <ChannelRequestPreview key={channel.id} channelId={channel.id} request={request}>
        <div>{row}</div>
      </ChannelRequestPreview>
    ) : (
      row
    );
  }

  const items = groupEntities(rows, {
    showArchived,
    groupRest: (rest) => [{ title: "Recent", entities: rest }],
  }).flatMap(({ title, entities }) => [
    title && <SidebarListHeading key={`section:${title}`} title={title} count={entities.length} />,
    ...entities.map(renderRow),
  ]);

  return { items, activity, count: rows.filter(({ group }) => group !== "archived").length };
}
