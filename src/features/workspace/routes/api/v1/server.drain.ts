import { createFileRoute } from "@tanstack/react-router";
import { drainSessions } from "@sessions/server/runtime";
import { z } from "zod";
import { disableIdleTimeout, readInput, respond } from "@/shared/server/http";

const MAX_DRAIN_MS = 10 * 60_000;

export const Route = createFileRoute("/api/v1/server/drain")({
  server: {
    handlers: {
      POST: ({ request }) => {
        disableIdleTimeout(request);
        return respond("drain the server", async () => {
          const { timeoutMs } = await readInput(
            request,
            z.object({ timeoutMs: z.number().int().min(0).max(MAX_DRAIN_MS) }),
          );
          return drainSessions(timeoutMs);
        });
      },
    },
  },
});
