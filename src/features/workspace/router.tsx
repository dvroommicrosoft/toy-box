import { QueryClient } from "@tanstack/react-query";
import { createRouter, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";

import { routeTree } from "./routeTree.gen";

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error);
}

function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="font-medium">Something went wrong!</p>
      <p className="max-w-xl break-words whitespace-pre-wrap text-sm text-muted-foreground select-text">
        {errorMessage(error)}
      </p>
      <button
        type="button"
        className="rounded-md border px-3 py-1 text-sm hover:bg-accent"
        onClick={() => {
          reset();
          void router.invalidate();
        }}
      >
        Retry
      </button>
    </div>
  );
}

export function getRouter() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // Data is fresh for 30 seconds, then background refetch
        staleTime: 30_000,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },

    // The app shell never scrolls the window, and the one scroll surface that
    // tracks navigation — the session list — derives its position from the URL
    // (it scrolls the active session into view). So there is nothing to restore,
    // and restoration actively fought that centering on back/forward.
    scrollRestoration: false,

    defaultPreload: "intent",
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: () => (
      <div className="flex h-full items-center justify-center">
        <p className="text-muted-foreground">Page not found</p>
      </div>
    ),
  });

  // Integrates TanStack Query with TanStack Router for SSR
  // - Automatic dehydration/hydration
  // - Streaming support
  // - QueryClientProvider wrapping
  setupRouterSsrQueryIntegration({ router, queryClient });

  return router;
}
