import { createFileRoute } from "@tanstack/react-router";
import { retryChannelAgent } from "@channels/server";
import { NotFoundError, respond } from "@/shared/server/http";

export const Route = createFileRoute("/api/v1/channels/$channelId/agents/$agentId/retry")({
  server: {
    handlers: {
      POST: ({ params: { channelId, agentId } }) =>
        respond(`retry agent ${agentId}`, async () => {
          if (!(await retryChannelAgent(channelId, agentId))) throw new NotFoundError("Agent");
        }),
    },
  },
});
