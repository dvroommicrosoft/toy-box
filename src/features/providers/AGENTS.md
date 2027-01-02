# Providers

Providers owns the model catalog and adapts each installed agent CLI, with its existing login, to
the shared Sessions model: [Copilot](server/copilot/AGENTS.md) through its SDK,
[Codex](server/codex/AGENTS.md) through `codex app-server`, [Claude](server/claude/AGENTS.md)
through the Claude Agent SDK, [Antigravity](server/agy/AGENTS.md) through `agy acp`, and
[OpenCode](server/opencode/AGENTS.md) through `opencode serve`. It adds no login and no durable storage. A fact the CLI owns, such as
history, models, sign-in, or its version, is read from the CLI and never stored by Toy Box. Session
catalogs and versions are read on every request, and models and sign-in once per discovery. History
is read only through each SDK or protocol, never by parsing native files, except the workarounds
listed below.

- `model/` defines `ModelInfo`, the validated `ModelConfiguration`, model options, and the pure
  normalization, identity, and display helpers shared by every consumer.
- `queries.ts` and `server/functions.ts` expose one catalog of provider statuses and enabled
  models to the browser. A provider is unavailable when its CLI is missing, signed out when its
  runtime has no credentials, and otherwise ready. The workspace route preloads the query during
  SSR and hydrates it through the existing Query integration.
  Provider setting changes, successful CLI update checks, and workspace reconnects invalidate that query.
- `useModels.ts` exposes the catalog and its availability, composing Workspace's default-model
  preference through its settings hooks. `useHasModels` subscribes only to catalog availability.
- `useProviders.ts` combines catalog metadata with Workspace's `disabledProviders` preference.
  An installed provider is enabled unless the owner turns it off; signing out doesn't change that.
  Settings lists every registered provider; the sidebar filter lists enabled providers.
  Its `setEnabled` operation is used by Settings. Claude starts disabled. Sidebar filters are local
  UI state and never change provider enablement.
- `components/ModelPicker.tsx` owns the controlled model and configuration pickers.
- `components/ProviderSettings.tsx` owns enablement, CLI updates, and subscriptions in Settings. Version reads
  share one query for all installed providers while the section is open, outside catalog loading. Disabled
  providers still show their version but cannot be updated. A signed-out or failed provider is muted
  and shows no plan, with an icon beside its version that says why on hover or tap, quoting a
  failure's native discovery error. Its update check rechecks sign-in and retries a failed discovery.
  Each enabled, ready provider reads its account's subscription through its own query, at most once
  a minute, so a slow or failed read affects only its own row. The plan's name sits beside the
  version, with its limits beneath.
  `server/cli.ts` owns installation checks through `Bun.which(providerId)`, falling back to
  `~/.local/bin` for `agy` and `~/.opencode/bin` for `opencode`, and the shared `--version` and
  `update` commands (`upgrade` for `opencode`). A provider that runs inside Toy Box sets `version` instead: it is always
  installed, reports that version, and refuses Update. Updates compare versions before and after; unchanged does not prove an
  installation is current (some installers require manual updates). Restart Toy Box to use an
  updated Claude runtime; Copilot's CLI and Codex's app-server are replaced by Update itself.
- `server/provider.ts` defines `SessionProvider`, `SessionConnection`, and the configuration
  supplied by Sessions. The contract addresses each history by its native ID, and a connection
  exposes the one it runs; Sessions maps public IDs to native ones.
  `isSignedIn` translates the runtime's native credential check. `readSubscription` maps the
  signed-in account's native plan and limits to a `ProviderSubscription`; an account using an API
  key has none.
  `listSessions` lists at least the newest `limit` sessions, and `readSession` reads one without
  listing filters. Both report `NativeSession` metadata with the working directory the history
  records. `delete` resolves when the history is already gone.
  Native SDK and protocol types stay inside their implementations.
- `server/index.ts` registers the providers, aggregates their available catalogs,
  isolates discovery failures, and stops their shared processes on server shutdown.
  `getProviderCatalog` doesn't wait for discovery, so provider startup never holds a page load: a
  provider still being discovered reads as ready without models. `listModels` waits, and
  `getModelChoices` composes its models with the normalized workspace default, optionally scoped to
  one provider. A scoped default is null when the workspace default uses another provider.
  Discovery checks sign-in before reading models and shares one process-wide promise per provider
  until shutdown or a successful CLI update check. Every discovery broadcasts `providers.changed`
  once when it settles. A failed one reports `failed` with its native error, without models, until
  that update check or shutdown rediscovers it, and also reports a workspace problem `provider:<id>`
  that a successful discovery or disabling the provider resolves. Catalog reads only peek at discovery, so the hint
  never loops clients. A signed-out provider contributes no models but keeps its sessions.
  Disabled providers are never started to check. Updates evict only that
  provider's discovery and wait for rediscovery, so its broadcast is the one hint that refreshes
  client catalogs and versions.
  A provider with a shared native process implements `adoptInstalledVersion`: Update hands it the
  installed version, waits up to 30 s for it to replace an outdated process, then rediscovers, and
  rediscovers again when a deferred replacement lands. Other running native processes retain their
  version until restarted. Restart the server and reload the page after installing or removing a
  provider. Enabled providers are selected outside
  the cache, so toggling one never rediscovers the others. Session catalogs are read independently
  on every request. A provider that cannot discover its catalog contributes no entries and remains
  visible in Settings with its error. Disabling removes discovery and closes its open session
  panes; it does not delete history or stop server work already running.
- `routes/v1/models.ts` exposes `GET /api/v1/models` to external clients as
  `{ models, defaultModel }`. Channels reuses `getModelChoices` for member-scoped
  choices; the HTTP entry point does not introduce another catalog or cache.
- `routes/v1/providers.index.ts` lists providers with their status for native clients as
  `{ providers }`, `providers/$providerId.update.ts` runs a provider's CLI update and answers what
  changed, with `restartRequired` when the provider's running process keeps its old version (Copilot
  and Codex replace their shared process instead, see Lifecycle), and `providers/$providerId.subscription.ts` reads one provider's subscription.
- [`server/copilot/`](server/copilot/AGENTS.md) implements the contract through the
  GitHub Copilot SDK.
- [`server/codex/`](server/codex/AGENTS.md) implements it through the Codex app-server.
- [`server/claude/`](server/claude/AGENTS.md) implements it through the Claude Agent SDK.
- [`server/agy/`](server/agy/AGENTS.md) implements it through Antigravity's ACP server.
- [`server/opencode/`](server/opencode/AGENTS.md) implements it through OpenCode's HTTP server.
- `server/toolServer.ts` serves Toy Box tools to the providers that take them only as MCP servers,
  Antigravity and OpenCode: one loopback HTTP server, where each session's bearer token selects its
  tools.
- `server/scripted/` is a development provider, registered only when the server starts with
  `TOY_BOX_SCRIPTED_PROVIDER=1`; see [Scripted provider](#scripted-provider).

Sessions consumes the [provider contract](server/provider.ts) for native execution and history. It
owns public IDs, drafts, the binding to native IDs, role policy, tools, instructions, skills,
artifacts, connection retention, queues, completion, and broadcasts. Providers must not reach into
the Sessions registry, runtime, persistence, or resource layout. Copilot and Claude reuse the
public session UUID as their native ID, and the other CLIs allocate their own. Channel Workers arrive as
ordinary session configuration, so providers receive no Agent-specific protocol.

Every consumer of models, from composers and the palette to Apps, Automations, and Channels, reads
this one catalog and `ModelConfiguration` through `getModelChoices` or the query hooks. None adds
another catalog or cache. `/api/v1/models` and `/api/v1/providers` are a public contract for the
native clients. Subscriptions stay a separate route per provider, so one slow CLI can't hold up
the list.

Workspace owns the `defaultModel` and `disabledProviders` settings, and Claude starts disabled.
Disabling a provider hides it and closes its session panes. It doesn't delete history or stop
work already running. Signing out never changes enablement, and sidebar provider filters are local
UI.

## Lifecycle

Server startup begins discovery for each enabled provider, and a disabled one is never started.
Discovery checks sign-in, then reads models, and settles once per provider until shutdown or an
Update, broadcasting `providers.changed` when it does. Catalog reads only peek at it, so a page load
never waits on a CLI. A provider is unavailable when its CLI is missing, signed out without
credentials, failed when discovery throws, and otherwise ready. A failure keeps its native error
visible until an Update or restart rediscovers it, and a signed-out provider keeps its sessions but
offers no models.

A provider's shared process recovers without a server restart. When the Copilot CLI exits or its
connection closes, the client is retired and the log records the exit code or signal and the tail of
its stderr. The next caller spawns a fresh CLI, waiting 1s, 5s, then 30s when each CLI in a row died
within a minute. A turn running on the lost CLI ends with an error, and the session's next send
reports its connection unavailable, so Sessions resumes it on the fresh CLI and retries once.

An unchanged version after Update doesn't prove the CLI is current, since some installers need
manual updates. Update for Copilot and Codex compares the running shared process's version (the
Copilot CLI's status, the Codex app-server's initialize user agent) with the installed one and, when
they differ, replaces that process so its models appear without a restart; a matching version
restarts nothing. Running turns are never interrupted: the old process retires when its last
running turn ends, and the route waits up to 30 s for that before it answers with the old catalog,
then rediscovers and broadcasts `providers.changed` once the swap lands. Idle sessions and Channels
resume on the new process at their next send. Antigravity and OpenCode run a process per session,
and Update closes each outdated one once no turn runs on it. Claude's processes keep their version, so restart
Toy Box after installing, removing, or updating that CLI.

## Policies

One projector per provider serves both the live stream and history, so a transcript agrees whether
it's watched or reopened, and native types stay inside each implementation. Every provider holds
to the same `SessionEvent` semantics:

- `delta`, `reasoning_delta`, and `tool_output_delta` carry incremental text, while
  `assistant_message` carries complete text and `reasoning` replaces the current reasoning. Native
  block assembly belongs in the projector, so canonical text never mixes the two.
- `context_usage_changed` reports only the root conversation's occupancy against its model's
  window. Subagent usage isn't the parent's.
- `retrying` means a root model request failed and the provider is backing off, until the root's
  next output or the turn's end. Subagent retries stay off the root, except Claude's CLI reports a
  background agent's usage-limit wait there.
- `end` ends the root's native work, and a subagent's failure shows on its agent call. Sessions
  drains its queue before publishing completion, and disconnecting a browser never disconnects the
  provider.
- Live tool output is a preview the result replaces, since native histories keep only results.
  Copilot streams it, Codex streams all but each command's first chunk, and OpenCode
  streams its shell's, and Claude and Antigravity stream none.
- Copilot, Codex, Claude, Antigravity, and OpenCode compact long conversations automatically, Claude because
  Toy Box turns it on. Transcripts keep every message across compactions, live and in history,
  except within Claude subagent transcripts.
- Optional presentation, such as Copilot canvases, stays in its provider's projection, so shared
  consumers never require every provider to emit it.

Sessions supplies each tool already bound to its session. Every provider registers it with
`toolInputSchema`, the one JSON Schema all models receive, and reports a rejection as a native
failed call carrying the error's message, so the model always sees why a tool failed. Providers
report Toy Box tools as plain tool calls, and Sessions applies their policy live and on replay.
Native permissions follow Toy Box's trusted-owner policy, so a new approval flow belongs in the
Sessions contract before any provider exposes one. Imported conversations keep their native tool
catalog with best-effort support.

A model's identity is `{ provider, name }`, since catalogs can share names. A session keeps its
provider and can switch models within it between turns. Sessions calls `setModel` only when a
turn's model differs, and each provider emits `model_changed` with the model it applies. Context
tiers are offered only for Copilot. Codex doesn't restore a `model_context_window` override on
resume, and its history and catalog omit windows. Claude's `CLAUDE_CODE_DISABLE_1M_CONTEXT` cap is
neither in history nor restored.

A subscription shows only the limits the signed-in account reports, never invented ones.

Projector changes are proven with real SDK fixtures and replay tests, never hand-written events.
See the [golden tests](../../../tests/AGENTS.md) for adding a fixture.

## Scripted provider

Scripted lets a dogfood instance run agent turns with no provider CLI or login, so a change to
Toy Box's agent tools can be exercised end to end. Start the instance with the flag:

```sh
TOY_BOX_SCRIPTED_PROVIDER=1 env -u COPILOT_HOME -u CODEX_HOME -u CLAUDE_CONFIG_DIR HOME=$(mktemp -d) bun --bun vite dev --port 3101
```

It lists one model, Scripted, and plays each message as a script. A line
`/tool <name> <JSON arguments>` calls that session tool, such as
`/tool read_channel {"detail":"full"}` in a channel member, and every other line is echoed back as
the reply. A failed or unknown tool shows as a failed call with its error, as it would for a model.
History is one JSONL file of native records per session in `~/.toy-box/scripted/`, standing in for
a CLI's transcript, and one projector serves the live stream and replay. Rewind is unsupported.
`scripts/server-env.ts` drops the flag, so `bun run restart` and deploys never register it on 3100.

## Upgrades

No test spawns a native CLI, so an SDK or CLI upgrade is verified only once the installed CLIs
complete a real handshake the way the server launches them:

1. `copilot --version` matches the CLI pinned in
   `node_modules/@microsoft/copilot-sdk/dist/cliVersion.js`.
2. Each provider discovers its models through the production modules, which skip the settings
   database. A protocol mismatch or failed start throws its native error:

   ```sh
   bun -e 'import { sessionProviders, stopProviders } from "@providers/server"; for (const p of sessionProviders) console.log(p.id, (await p.isSignedIn()) && (await p.listModels()).length); await stopProviders()'
   ```

For Antigravity and OpenCode, also re-record the session fixture
([Antigravity](server/agy/AGENTS.md#verification), [OpenCode](server/opencode/AGENTS.md#verification))
when the protocol changes.

Then check the workarounds below.

## Native workarounds

Code that compensates for a native SDK or CLI defect starts with a `Workaround` comment naming the
version where the defect was seen and when the code can be removed. Each one is listed here, so
check the list whenever a provider is upgraded:

- Claude resume (`server/claude/provider.ts`): the CLI never restores reasoning effort, and it
  restores the model only when it recognizes it, falling back to its default otherwise (seen
  through CLI 2.1.328). Resume starts with the model and effort of the last reply in history instead. A
  session with no successful reply still starts on the CLI default. Remove once the CLI restores
  both itself.
- Claude transcript directory (`server/claude/history.ts`): `getSessionInfo()` reads `cwd` only
  from a transcript's first 64 KB, so a large first message hides it (seen through SDK 0.3.333).
  `readSession` reads the first transcript entry that records one instead. Remove once the SDK
  finds it itself.
- Copilot computer use (`server/copilot/client.ts`): headless SDK servers load no bundled
  plugins (seen through CLI 1.0.117), so the client registers the running CLI version's cached
  computer-use plugin at start and the CLI applies the user's opt-in. Remove when headless servers
  load bundled plugins.
- Copilot CLI exit (`server/copilot/client.ts`): the SDK exposes neither its CLI process nor an
  event when that process exits, and reports a closed connection only through error messages (seen
  through SDK 2.0.5). The client reads the SDK's private `cliProcess` to log and retire a CLI as
  soon as it exits, and matches those messages to retire one whose connection closed. Remove once
  the SDK reports runtime exits and disconnections.
- Claude abort (`server/claude/connection.ts`): `Query.interrupt()` is typed without the
  `cancelQueued` option its runtime sends as `cancel_queued` (seen through SDK 0.3.333), so Stop
  expects a type error to cancel queued steers. Typecheck fails once the SDK types the option.
- Claude abort background shells (`server/claude/connection.ts`): `Query.interrupt()` leaves
  `local_bash` shells running (seen through CLI 2.1.328), so Stop calls `stopTask` for each live
  id from `background_tasks_changed`. Remove once interrupt ends those shells.
- Copilot and Claude delete (`server/copilot/provider.ts`, `server/claude/provider.ts`): a history
  that is already gone is reported only in the error's message (seen through Copilot CLI 1.0.117 and
  Claude Agent SDK 0.3.333), so `delete` matches that message to resolve. Remove once each reports
  it with a code.
- Copilot resume effort (`server/copilot/provider.ts`): resume keeps the session's last reasoning
  effort when its configuration names none, even one the resumed model rejects, so every turn
  fails (seen through CLI 1.0.114). A resume whose model has no effort reads the native one and clears
  it with a model switch. Remove once resume clears it.
- Codex abort (`server/codex/connection.ts`): `turn/interrupt` stops only one thread's turn (seen
  through CLI 0.172.0). Stop interrupts each loaded subagent with an empty `turnId`, the app-server's
  startup interrupt, so it needs no subagent turn IDs. Replace it with `thread/interrupt` once
  openai/codex#40953 ships.
- Antigravity history (`server/agy/history.ts`): `session/load` replays no message times, models,
  images, or question answers (seen through CLI 1.6.7), so they are read from the conversation's
  transcript file. Remove once replay carries them.
