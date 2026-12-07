import { createServerFn } from "@tanstack/react-start";
import type { ChannelCatalogEntry, ChannelList, ChannelMessage } from "@channels/model";
import {
  bookmarkChannelMessageInputSchema,
  channelIdentitySchema,
  createChannelMemberInputSchema,
  createChannelInputSchema,
  editChannelInputSchema,
  markChannelReadInputSchema,
  postChannelMessageInputSchema,
  removeChannelMemberInputSchema,
  resolveUserChannelRequestInputSchema,
  channelAgentIdentitySchema,
  channelArtifactIdentitySchema,
  channelRoutineIdentitySchema,
  updateChannelMemberInputSchema,
} from "@channels/model";
import * as channels from ".";
export const listChannels = createServerFn({ method: "GET" }).handler((): Promise<ChannelList> =>
  channels.listChannels(),
);

export const createChannel = createServerFn({ method: "POST" })
  .validator(createChannelInputSchema)
  .handler(({ data }): Promise<ChannelCatalogEntry> => channels.createChannel(data));

export const createChannelMember = createServerFn({ method: "POST" })
  .validator(createChannelMemberInputSchema)
  .handler(({ data }) => channels.createChannelMember(data));

export const updateChannelMember = createServerFn({ method: "POST" })
  .validator(updateChannelMemberInputSchema)
  .handler(({ data }) => channels.updateChannelMember(data));

export const editChannel = createServerFn({ method: "POST" })
  .validator(editChannelInputSchema)
  .handler(({ data }): Promise<ChannelCatalogEntry> => channels.editChannel(data));

export const deleteChannel = createServerFn({ method: "POST" })
  .validator(channelIdentitySchema)
  .handler(({ data }): Promise<boolean> => channels.deleteChannel(data.channelId));

export const reloadChannelAgents = createServerFn({ method: "POST" })
  .validator(channelIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.reloadChannelAgents(data.channelId, { type: "user" }),
  );

export const removeChannelMember = createServerFn({ method: "POST" })
  .validator(removeChannelMemberInputSchema)
  .handler(({ data }) => channels.removeChannelMember(data.agentId, { type: "user" }));

export const deleteChannelRoutine = createServerFn({ method: "POST" })
  .validator(channelRoutineIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.deleteChannelRoutine(data.channelId, data.routineId),
  );

export const removeChannelArtifact = createServerFn({ method: "POST" })
  .validator(channelArtifactIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.removeChannelArtifact(data.channelId, data.artifactId, { type: "user" }),
  );

export const runChannelRoutine = createServerFn({ method: "POST" })
  .validator(channelRoutineIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.runChannelRoutine(data.channelId, data.routineId),
  );

export const retryChannelAgent = createServerFn({ method: "POST" })
  .validator(channelAgentIdentitySchema)
  .handler(({ data }): Promise<boolean> =>
    channels.retryChannelAgent(data.channelId, data.agentId),
  );

export const markChannelRead = createServerFn({ method: "POST" })
  .validator(markChannelReadInputSchema)
  .handler(async ({ data }): Promise<void> => {
    await channels.markChannelRead(data.channelId, data.sequence);
  });

export const bookmarkChannelMessage = createServerFn({ method: "POST" })
  .validator(bookmarkChannelMessageInputSchema)
  .handler(({ data }): Promise<void> => channels.bookmarkChannelMessage(data));

export const postChannelMessage = createServerFn({ method: "POST" })
  .validator(postChannelMessageInputSchema)
  .handler(({ data }): Promise<ChannelMessage> =>
    channels.postChannelMessage(data, { type: "user" }),
  );

export const resolveChannelRequest = createServerFn({ method: "POST" })
  .validator(resolveUserChannelRequestInputSchema)
  .handler(({ data }): Promise<void> => channels.resolveChannelRequestForUser(data));
