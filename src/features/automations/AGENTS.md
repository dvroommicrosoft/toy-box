# Automations

An automation turns a prompt into recurring work that runs without an open browser and stays
observable as an ordinary session. Automations owns the durable definition and its schedule, and
reuses the session runtime for everything a run does, so a scheduled run behaves exactly like a
manual one and like any other session work.

Automations owns the `automations` table, the scheduler, the catalog, the panel, dialog, and
commands, and the agent tools and role instructions in `server/tools.ts`.
[Sessions](../sessions/AGENTS.md) owns execution, transcripts, and managed-session teardown, and
indexes automation ownership from `automation.upserted` and `automation.deleted`.
[`managedSessions.ts`](../../server/managedSessions.ts) recognizes an automation's session through
`getAutomation` and projects ownership from `listAutomations`.
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives every session the
automation tools, and automation sessions their instructions. Workspace mounts the panel in the
sidebar and offers the commands and dialog in the palette, and [Inbox](../inbox/AGENTS.md) lists a
run while it waits or is unread. Cron parsing and next-occurrence math
live in [`src/shared/cron.ts`](../../shared/cron.ts), which Channel routines share, so this feature
owns only the dialog's schedule-editing model.

## How a run unfolds

1. **Define.** Creating or updating an automation validates its cron and stores its next
   occurrence. Its UUID is also the public ID of the session it manages.
2. **Claim.** Every 30 seconds the scheduler claims due automations, advancing each one's
   `nextRunAt` and publishing it before dispatch.
3. **Start.** A claim and a manual Run both call `runAutomation`, which returns `started: false`
   for an automation that's already starting or running. Otherwise `recreateSession` replaces the
   previous idle conversation with a fresh one under the same ID, created from the saved prompt,
   model, directory, and title.
4. **Run and release.** The session runtime owns the run and publishes its status. On completion,
   Automations releases the idle provider connection, and the transcript stays for inspection and
   follow-up.
5. **Delete.** Deleting an automation deletes its session, then its definition.

## Policies

## Scheduling

A 30-second interval runs with the Nitro server and claims due work. `claimDue` runs inside an immediate SQLite transaction: it selects due definitions and advances each claimed `nextRunAt` before dispatch. Advancing while the claim is held prevents another tick from selecting the same occurrence, so a tick that starts while an earlier one is still dispatching finds nothing left to claim. Each committed claim is published before dispatch so clients receive its new schedule even if execution cannot start.

Missed intervals collapse into one current run instead of producing a catch-up storm. Cron validation and next-occurrence math live in `src/shared/cron.ts`, which Channel routines share. This feature owns only its dialog's schedule-editing model.

Manual requests and claimed schedules both call `runAutomation`. Whether a run was requested by a user or claimed by the scheduler does not change its execution semantics.

## Run lifecycle

Each run follows one path:

1. Concurrent start attempts for the same automation share the pending start. Later callers receive the same session ID with `started: false`.
2. If that stable session ID already has a live runtime, the attempt returns `started: false`; automation prompts never queue behind an overlapping run.
3. Otherwise, `recreateSession` privately tears down any idle persisted execution so the new run begins with a clean transcript, then publishes the replacement draft while its provider connection starts. The stable session identity is never published as deleted.
4. The runtime creates the fresh automation session through its first prompt with the configured model, working directory, and title.
5. The caller returns after delivery starts. On completion, it releases the now-idle provider
   connection while preserving the result for inspection and follow-up.

Failures nobody is watching surface as [workspace problems](../workspace/AGENTS.md) in the health
indicator rather than only in the server log. An automation has one problem, `automation:<id>`: a
start that throws or a run that ends failed or timed out reports it, and the next run that starts,
or deleting the automation, resolves it. A scheduler tick that cannot claim due work reports
`automation-scheduler`, which the next successful claim resolves.

The session runtime owns every execution transition: the first turn publishes running, and the execution's end publishes idle or unread. Automation events only synchronize durable definition and schedule metadata. Every run recreates the session, so its `createdAt` in the Sessions catalog is when the last run started; a creation failure deletes the replacement and leaves the automation never run.

## Client synchronization

`automationQueries.list` owns the Automation catalog independently of Workspace. `cache.ts`
preloads it for SSR and applies committed upsert/delete events to that
[`reducedQuery`](../../shared/query.ts) over `model/catalog.ts`, so a read in flight replays them
over the snapshot it returns; events never seed a partial catalog. `useWorkspaceSync` reuses SSR
data when the initial stream revision matches and refetches the catalog after reconnects or missed
updates.

`automationMutations` owns CRUD and run requests. Create and update rely on the
`automation.upserted` event their server operations publish. Deletion is an `optimisticMutation`
of `automation.deleted`, which drops the definition and its managed session together. `commands.tsx` defines what can be done to one automation (Run, Edit, and Delete), so its
sidebar menu and its command palette row offer the same actions. Both surfaces list only
automations whose provider isn't disabled, the same rule that hides sessions.

The mounted automation dialog owns one schedule draft. Daily, interval, and cron are editing modes; inactive tab inputs are remembered, and only the selected mode determines the saved cron. A saved cron opens in daily or interval mode only when that mode would save the same schedule; anything else opens as cron.

A run from its sidebar menu displays as running immediately through the mutation's pending state, without opening its pane. Only the automation ID accompanies the request; the server uses the saved definition, and an open pane follows the replacement session's events exactly as it does for a scheduled run. Automation list items combine the pending request with Session activity for presentation, and take their last run's start from the Sessions catalog. Run fires the request without waiting on it, so the palette closes immediately. A run started there shows as running in the sidebar once Session activity reports it running. Run is disabled while the automation runs.

Automation events synchronize definition and schedule metadata through the shared workspace
transport. Sessions consumes the same events to maintain ownership, without copying definitions.
That ownership excludes automation sessions from ordinary roots and draft reuse, and supplies
automation-specific editor and SDK behavior even before a backing session exists. They remain
ordinary sessions to the runtime and can be opened, streamed, and inspected through the same UI.

## Boundaries and invariants

- The [Sessions runtime](../sessions/server/runtime/AGENTS.md) owns delivery, execution, completion, and transcript streaming. Automation code schedules sessions and waits for their completion; it does not reproduce the runtime.
- [`../../server/database.ts`](../../server/database.ts) owns the shared database connection and
  composes feature schemas. `server/schema.ts` defines the Automation table, while
  `AutomationDatabase` owns its rows and schedule metadata. [Sessions](../sessions/AGENTS.md) owns
  managed session teardown and ownership projection. Automations owns its catalog cache;
  [Workspace](../workspace/AGENTS.md) coordinates SSR and the shared update transport.
- `server/tools.ts` owns the automation's model-facing tools and role instructions. Application
  composition supplies them to the [session provider boundary](../providers/AGENTS.md#policies), and
  tools share the UI's input schemas and call the same domain operations.
- One automation ID identifies the definition, its managed session, and its client status. Preserve that single identity across every layer.
- Prevent overlap before delivery and advance schedules before dispatch. Session status remains authoritative even if automation metadata persistence fails.
