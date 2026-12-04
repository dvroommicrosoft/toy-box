import { createFileRoute } from "@tanstack/react-router";
import { resolveUserChannelRequestInputSchema } from "@channels/model";
import { resolveChannelRequestForUser } from "@channels/server";
import { readInput, respond } from "@/shared/server/http";

/** Resolving is idempotent: a request that's no longer open, or a sequence that names none,
 *  changes nothing and still answers 204. */
export const Route = createFileRoute("/api/v1/channels/$channelId/requests/$sequence/resolve")({
  server: {
    handlers: {
      POST: ({ params: { channelId, sequence }, request }) =>
        respond(`resolve request ${sequence}`, async () => {
          const route = { channelId, requestId: Number(sequence) };
          const input = await readInput(request, resolveUserChannelRequestInputSchema, route, {
            optionalBody: true,
          });
          await resolveChannelRequestForUser(input);
        }),
    },
  },
});
