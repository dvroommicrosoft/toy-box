import { createFileRoute } from "@tanstack/react-router";
import { reloadChannelAgents } from "@channels/server";
import { NotFoundError, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/channels/$channelId/reload")({
  server: {
    handlers: {
      POST: ({ params: { channelId } }) =>
        respond(`reload agents in channel ${channelId}`, async () => {
          if (!(await reloadChannelAgents(channelId, { type: "user" })))
            throw new NotFoundError("Channel");
        }),
    },
  },
});
