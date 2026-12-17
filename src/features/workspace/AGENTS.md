# Workspace

Workspace is Toy Box's application composition feature. It owns three sibling capabilities:

- the shared update plane: Workspace's own shared facts, plus the update stream and sync that carry
  every feature's events to that feature's caches;
- the server resource: this server's identity and name, the release it runs, its peers, and
  updating and restarting into a newer release; and
- the shell: the browser-local composition of feature-owned panes into the desktop, mobile, and
  Hyper layouts, with the commands, palette, and dialogs around them.

Workspace is the highest-level feature. Sibling features contribute facts, panes, and commands, and
the main route assembles the product from them. Features in turn import a few narrow capabilities
from Workspace, none of which names a feature: the event plane (`broadcast` on the server, and
`applyWorkspaceEvent`, `optimisticMutation`, and `workspaceConnection` from `sync.ts`), connection
leases, the pane model with its surface's `reveal`, and bounded reads and posts to peers. The shell
mechanics Workspace keeps in `src/shared` (panes, sidebar, commands, and dialogs) import no feature
at all. Workspace also stewards the server core in `src/server` and the binary in `src/cli`, which
has [its own guide](../../cli/AGENTS.md).

## Shared state

The root AGENTS.md describes the update plane. Workspace's part in it is staying out of every other
feature's truth:

`WorkspaceState` is the aggregate read model delivered during SSR and refreshed after reconnects.
It holds only the facts Workspace owns: settings, including the `hyperSessionId` that names the
Hyper session, drafts, environment capabilities, the installed release, and problems. Every other feature's
shared state, including Sessions' activity, Workers' active workers, and Apps' installed
definitions, lives in that feature's own Query cache.

Problems are server-wide failures the user can act on, such as a provider whose discovery failed,
a push server that did not start, or an install whose push notifications keep failing. They are
process-local (a restart starts clean and the failing component reports again).
Features call `reportProblem(id, { source, message })` and `resolveProblems(idOrPrefix)` from
`server/state/problems.ts`; each real change broadcasts `problem.reported` or `problem.resolved`,
and re-reporting the same id and message is silent.
A feature's `server/startup.ts` (and the bundled skill install) that throws is reported as
`startup:<feature>` by the boot plugin, and resolved when a later start succeeds.
The sidebar footer shows a count and the full messages while any exist. A failure tied to one
session or channel belongs on that entity's own error state instead. The router's default error
component shows the underlying error message with a Retry.
Sessions, Channels, Automations, Inbox, Apps, Providers, and Workers have independent Query
catalogs, each preloaded for the first render by its own cache. The session catalog supplies durable ownership for generic session
classification; feature catalogs supply the records needed by their own surfaces.

The snapshot path reads those feature-owned facts once; the event path incrementally maintains the
owning caches. Each feature declares the events it publishes by augmenting `WorkspaceEvents` in
[`model/events.ts`](model/events.ts) from its own model, publishes them through
`server/events.ts`, and default-exports a `WorkspaceCache` from its `cache.ts` that applies events
to its queries and, when it owns a catalog, preloads it for the first render and refreshes it after a gap. A cache that reduces events into a query's
data declares that query as a [`reducedQuery`](../../shared/query.ts), which reduces the
events applied during a read over the snapshot it returns, so a read already in flight can't
overwrite them. [`sync.ts`](sync.ts) discovers those
caches by convention, Workspace's own included, so neither the event type nor the client fan-out lists features. Live, optimistic, and confirmed events all go through `applyWorkspaceEvent`, so no caller reaches into a feature's cache directly. A mutation whose effect is one event the server broadcasts, such as a delete, is an `optimisticMutation`: every cache applies the event as it starts, and a rejection refreshes the whole workspace. Meanwhile,
the central pure reducer owns only Workspace's facts, such as clearing a deleted session's draft. It
never performs a feature's persistence or lifecycle work.
General invalidation hints such as `session.touched` remain reducer no-ops and instead prompt the
owning feature cache to recover from its authoritative snapshot.
Inbox owns its list query and handles `inbox.changed` and `session.deleted` in its feature cache.
Its entries are absent from `WorkspaceState`; presentation combines the Inbox list with shared
Session activity where needed. The shared stream routes its events without another connection.
Apps owns its definitions, saved instances, and shares in one catalog query; its cache handles
app events and share cleanup. Workspace routes those events and refreshes the catalog on reconnect.
Each server value has one owning cache; cross-feature consumers compose those caches directly.

`disabledProviders` controls model and session discovery, with Claude disabled by default.
Provider availability and pin changes are published after persistence, then invalidate session
catalog membership on every client. Provider changes also invalidate the provider catalog.
Other preferences retain their existing optimistic updates.
The update schema omits `serverId`, which only Workspace's startup writes.
`serverName` is trimmed and at most 64 characters. Its rule, like `accentColor`'s, sits on the
field, so Settings, `update_settings` and `PATCH /api/v1/server` share it.
`defaultSessionView` seeds each newly opened active session pane, including historical sessions,
without changing the view in already-mounted panes. It defaults to All messages; each pane can
independently switch to Responses without writing the preference.
Sidebar text, provider, and external-session filters are browser-local route state; they do not
write workspace settings or alter open panes.
The sidebar's primary entity, Sessions or Channels, is the `primaryEntity` server setting, Channels by default, so every client follows it: its
list fills the sidebar, the header's filter, count, and "+" act on it, Ctrl+N runs its create
command (`PRIMARY_CREATE_COMMANDS`), and the other becomes a collapsible panel.

[`model/state/reducer.ts`](model/state/reducer.ts) applies `WorkspaceEvent` transitions to each
browser's workspace state. Whether a session is running, waiting, in the background, or
unread is Sessions' activity, not workspace state; see
[`../sessions/AGENTS.md`](../sessions/AGENTS.md).

[`model/state/drafts.ts`](model/state/drafts.ts) defines saved drafts: each composer's unsent
text, keyed by its owner (`session:<id>`, `channel:<id>`, or `inbox`). `updateDraft` sends a
client's edit; the server stamps it, keeps it for a day after its last edit, and broadcasts it as
`draft.changed`. Reads come from a process-local map; each edit is written through to the state
database's `drafts` table, which `server/startup.ts` restores at boot, so drafts survive a restart.
Deleting a session or channel drops its draft. A session's draft
marks its sidebar row and keeps it in the catalog. [`hooks/useSavedDraft.ts`](hooks/useSavedDraft.ts)
is the composer-facing hook: it applies edits locally, debounces them out, adopts other clients'
edits but not its own echoes, syncs a cleared draft at once, and flushes on unmount. It returns
the `value` and `onValueChange` a composer draft takes; images stay local to each client.

[`queries.ts`](queries.ts) is the canonical TanStack Query interface to that projection. It owns
snapshot identity as a `reducedQuery`, so an in-flight snapshot never overwrites
newer events. [`cache.ts`](cache.ts) is Workspace's own `WorkspaceCache`: it reduces
each event into the snapshot and refreshes provider and session catalogs when the settings they
depend on change. [`sync.ts`](sync.ts) applies each event to every cache and refreshes them all
after a gap, and [`mutations.ts`](mutations.ts) issues optimistic workspace commands and setting
updates. [`hooks/state.ts`](hooks/state.ts) exposes
narrow reactive selectors and the two client command hooks; it does not copy server state.

[`hooks/useWorkspaceSync.ts`](hooks/useWorkspaceSync.ts) is the single browser sink for the
at-most-once workspace SSE stream. The root route captures the process-scoped broadcast revision
before its SSR loaders run. The stream's opening message checks that revision without another
request: an unchanged initial connection reuses the hydrated queries, while a mismatch refreshes
the aggregate snapshot and every feature's caches in the background. Reconnects always refresh, including after page visibility changes, so native history
changed outside Toy Box is rediscovered. Subsequent events update their owning Query caches. The revision survives HMR,
changes after a server restart, and requires no event buffer. The opening message also carries
the server's release, and a tab built from another release reloads onto it. That happens only when
the server restarts onto a different release, because HMR keeps both in step during development.
Events announce accepted changes; they are synchronization hints, not durable truth or a replay log.

Each stream is also the tab's **connection**. Its opening message carries a connection id, which
[`sync.ts`](sync.ts) keeps as `workspaceConnection`. A feature attaches a server resource the tab
holds, such as a Files watch, to that id through [`server/connections.ts`](server/connections.ts)
and hands the tab a lease; the tab ends it early with the `releaseLease` RPC, and otherwise it ends
when the stream does. Reconnecting yields a new id, and holders attach again.

[`server/functions.ts`](server/functions.ts) validates remote ingress for hydration, shared
workspace actions, settings updates, and the server's release and peers, then delegates to plain operations.
[`server/state/`](server/state) assembles the cross-feature snapshot and owns only
workspace-wide coordination: drafts, settings, and environment capabilities.
[`server/tools.ts`](server/tools.ts) exposes Workspace-owned settings updates to model sessions.
[`server/events.ts`](server/events.ts) owns the process-local fan-out behind the shared
[`routes/api/workspace.ts`](routes/api/workspace.ts) SSE route.
Shared SQLite connection management and schema composition stay in [`../../server/`](../../server), while
each feature owns its schema, records, and lifecycle. Workspace's own `server/schema.ts`
defines the durable settings table. The server opens and migrates the state database at startup,
so readers simply await `getStateDatabase()`. Tests serve their own with `openTestDatabase()` from
[`../../server/testFixtures.ts`](../../server/testFixtures.ts).

Browser-local pane topology, focus, layout, and client identity are deliberately absent from the
server projection.

## The server

Each server installs new releases on its own, at boot and every six hours when a package manager
owns its install, but only its owner restarts it into one, since a restart ends live turns and
terminals. A restart is pending exactly while an installed release differs from the running one, as
`isRestartPending` decides for every client.

Peers are the owner's other devices on this server's tailnet. Each read asks Tailscale, nothing
stores them, and readers keep only those that answer as Toy Box servers. Only the web app fans out
to peers. Each server's own update and restart stay local, so no request bounces between servers.

Native clients reach the server resource at `/api/v1/server`:

| Route                         | Effect                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------- |
| `GET /api/v1/server`          | answers `{ id, name, accentColor, timeZone, version, installedVersion, peers }` |
| `PATCH /api/v1/server`        | changes only the `name` or `accentColor` it names, and answers the server       |
| `POST /api/v1/server/update`  | answers the server once the install finishes                                    |
| `POST /api/v1/server/restart` | answers 202 before the server goes down                                         |

`installedVersion` is `null` when no package manager owns the install, as under `bun dev`, and
both commands then refuse.

## Panes and surfaces

A `WorkspacePane` is presentation, never content. Each feature owns its pane kinds and everything
rendered inside them, and Workspace owns their placement, focus, and publication.

- **Roots.** The workspace URL is just its root panes, at most four, and Inbox shows when there are
  none.
- **Linked panes.** Any pane can publish linked panes, such as a session's selected artifact,
  canvases, and child sessions, through a browser-local graph its surface owns. The graph holds
  composition only and never copies transcripts, messages, file content, or app state.
- **Surfaces.** Main and Hyper are independent surfaces, each with its own focus and publication
  graph over the same hosts and pane views. Main's roots come from the URL, and Hyper's are its
  session and the apps opened in it. Pane content reaches either one through its surface's `reveal`.
- **Hyper** is a managed session's mini-workspace. Promoting it clears `hyperSessionId`, which
  keeps its transcript and live runtime and hands its lifecycle to the ordinary workspace.

The route is the composition root. It owns the roots, shared state, and commands, while the
responsive layouts and pane hosts own only placement, geometry, and transient presentation.

## Commands and dialogs

- A command is defined beside the state it acts on, and its ID names the capability
  (`files.browse`), not the module that defines it. Each feature defines its items' commands once,
  in its `commands.tsx`, and its sidebar menu, palette row, and every other menu for the item render
  that same list.
- Renaming and deleting reuse the shared `NameDialog` and `DestructiveConfirmationDialog` with the
  feature's own copy and mutation options, so the dialog host needs no branch per feature.
- A delete closes no pane itself. The route closes any root whose session, Channel, or app left its
  catalog, in every tab.
- The palette composes feature queries with the provided commands. What it calls ready for you
  follows each feature's own attention rule rather than one of its own.

## Ownership and extension

- [`router.tsx`](router.tsx) constructs the TanStack Start router, while [`routes.ts`](routes.ts)
  assembles the application route tree from Workspace's routes and every feature's `routes/`
  folder, which it discovers and mounts under `/api`. Every `/api/v1` handler that isn't a stream
  answers through `respond` in [`src/shared/server/http.ts`](../../shared/server/http.ts): a value
  as `no-store` JSON, nothing as 204, and a `Response` as itself. A malformed request answers 400
  "Invalid request.", a `NotFoundError` 404, and any other `RefusalError` 422, each as `{ error }`
  in words a client can show. Anything else is logged and answers 500 "Unable to …", never an
  internal message. `readInput` reads a command's JSON object body; a command whose fields are all
  optional passes `optionalBody`, so an empty body reads as `{}`.
- [`routes/__root.tsx`](routes/__root.tsx) owns the document shell, global presentation providers,
  and initial Workspace hydration. Its stylesheet is co-located in the same route boundary.
- [`routes/index.tsx`](routes/index.tsx) is the main composition root. It derives root panes
  from the URL, owns the root verbs (`selectRoot`, `openRoot`, `closeRoot`), closes roots whose
  content left its catalog, and supplies shared state and commands to the responsive workspace
  shell. It provides the shell's chrome (the sidebar's panels, the palette, and dialogs) with
  [`hooks/layout/roots.ts`](hooks/layout/roots.ts): `selectRoot`, `openRoot`, and one `isOpen`
  rule, under which a pane is open while the workspace shows it, and a navigation's target root
  already is while it commits, in place of the root it leaves (`deriveOpenPaneIds`). Only the
  chrome renders for that pending frame, not the whole route. Panes reach their surface through
  `reveal` instead, since Hyper's surface has no roots.
- [`hooks/layout/surface.tsx`](hooks/layout/surface.tsx) owns the independent Main and Hyper surface
  stores, `reveal`, and `useSurfacePanes`, which derives a surface's visible panes from its roots
  and prunes publishers those roots no longer reach. [`hooks/layout/panePublications.ts`](hooks/layout/panePublications.ts) owns
  publication transitions.
- [`components/panes/WorkspacePaneView.tsx`](components/panes/WorkspacePaneView.tsx) is
  the single host-to-feature adapter. Feature components own content behavior; Workspace owns
  placement and focus. The pane model, publications, and surface that features import never
  import a feature.
- [Sessions](../sessions/AGENTS.md), [Channels](../channels/AGENTS.md),
  [Inbox](../inbox/AGENTS.md), [Files](../files/AGENTS.md), and
  [Apps](../apps/AGENTS.md) own the data and behavior rendered in their panes. Channels owns
  its Agent identity and membership UI.
- [Terminal](../terminal/AGENTS.md) owns its PTY and connection lifecycle; the drawer's visibility
  and size are layout preferences, while each responsive layout owns placement and transient
  presentation mechanics.

- To add a pane kind, declare its parameters in the owning feature's model with a constructor that
  names its content's key through `createPane`, then add the kind to that feature's `panes.tsx`,
  with a `root` if users can open it from the URL.
- To add a workflow, compose existing panes and choose its host, surface, and session interaction
  mode.
- To add a workbench command, define it in `commands.ts` over route state. The palette, shortcuts,
  and any `CommandButton` that references its ID pick it up.
- A cache that reduces events into a query declares it as a `reducedQuery`, and a mutation whose
  effect is one event the server broadcasts, such as a delete, is an `optimisticMutation`.

## Invariants

- Feature state remains authoritative; Workspace is an aggregate projection and composition shell.
- Pane IDs describe mounted content identity, and React keys follow them when content must remount.
- Passive previews may stream live work but must not acknowledge it as read.
- Secondary session surfaces must not recursively publish linked panes.
- Pane content publishes through its current surface and must not choose between Main and Hyper.
- Every session-backed pane carries its `sessionId` so overlays and follow-up stay generic.
