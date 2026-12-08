# Sessions

A session is Toy Box's foundational unit of conversation and agent work: an addressable agent that
runs on the server, outlives the browser that started it, and serves any number of clients and
callers. Automations, Inbox, Workers, Hyper, Channels, and apps compose sessions rather than
introducing another transcript or execution model. They may govern a session's lifecycle, while
this feature defines what a session is, how it runs, and how it's shown.

## Where it ends

Sessions owns the isomorphic model and reducer, the server [runtime](server/runtime/AGENTS.md) and
[session state](server/state/AGENTS.md), each with its own guide, validated RPC ingress, the
browser's session queries, mutations, and stream, and the pane, transcript, composer, location
controls, and sidebar list. Inbox, Channels, Workspace, and other features reuse those queries,
previews, location controls, and output pills directly. Its neighbors own the rest:

- [Providers](../providers/AGENTS.md) defines the native contract, implementations, and model
  catalogs, and Sessions uses its model configuration.
- [Workspace](../workspace/AGENTS.md) owns pane identity, placement, focus, and host chrome,
  settings such as `hyperSessionId` and `defaultSessionView`, and saved drafts, which hold each
  session's unsent composer text under `session:<id>`.
- [Files](../files/AGENTS.md) owns the artifact watcher, and Screens owns what a Screen preview
  captures and controls.
- [Channels](../channels/AGENTS.md) owns collaboration identity and `@mention` delivery. It shares
  the composer in [`shared/composers/`](../../shared/composers/), the reference codec in
  [`shared/references.ts`](../../shared/references.ts), the event-stream reader in
  [`shared/sse.ts`](../../shared/sse.ts), the preview reference, and diff stats with Sessions.
- In `src/server/`, [`managedSessions.ts`](../../server/managedSessions.ts) selects the catalog and
  composes managed ownership and teardown, and
  [`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) gives each session type its
  tools and configuration.

## How a session unfolds

1. **Draft.** A new session has a public ID, an artifacts folder, and a catalog entry, but no
   provider. An untouched draft is reused rather than duplicated.
2. **First send.** The first message carries the session's location, its directory and worktree
   choice, and creates provider history that the public ID addresses. The browser shows the session running
   in its directory before creation completes. If the send fails, the browser reads the catalog and
   activity again, because creation may have failed before or after the provider recorded it.
3. **Run.** The runtime holds the one live execution, and messages sent meanwhile queue behind the
   turn unless sent immediately, which steers it. Clients watch through subscriptions, and ending
   one never stops server work. Aborting is a separate operation.
4. **Idle.** The session's truth returns to provider history, and a finished run stays unread until
   an active pane shows it. Reopening rebuilds the session from that history.
5. **Rewind.** An idle conversation rewind never rewinds files. The initiating client refreshes its
   snapshot, and a `session.touched` hint makes other clients refresh theirs and the catalog.
6. **Replace or delete.** Deletion clears the cached transcript. An upsert with a different
   `createdAt` is a new session under the same ID, such as an Automation's next run, and resets the
   same way. The public ID and any mounted pane stay stable.

## Domain model

- **Identity.** Session IDs, including Automation IDs, are plain UUIDs. Imported histories use
  `provider:nativeId`, so the sidebar can tell external sessions apart without inspecting provider
  namespaces.
- **State.** `SessionState` is the reduced transcript and everything derived with it. Providers
  normalize native blocks into explicit events, so the reducer never guesses from overlapping text.
  Its status records provider activity, and the runtime projects the user-facing waiting activity
  from pending blocking questions.
- **Ownership.** `SessionCatalog.ownership` indexes Automation and Worker sessions, including a
  Worker's parent. Generic consumers use it for filtering, draft reuse, editor defaults, and SDK
  classification rather than consulting feature catalogs. Ownership can precede its backing session.
  Automation ownership outlives the backing session until the Automation is deleted, while Worker
  ownership ends with its session. Managed sessions stay addressable for linked children, previews,
  and activity. Hyper is Workspace's `hyperSessionId` setting, not ownership.
- **Activity.** Shared activity says whether a session is running, waiting on a blocking question,
  working in the background, or finished and unread. The same pure reducer runs in the server store
  and every browser, and no entry means idle. Background sessions are live but don't count as
  foreground work. A failed run's `session.unread` carries its error, for supervisors like Channels.
- **Location.** `Session.context` carries the execution directory and the catalog's Git metadata. A
  session with no chosen directory works in its artifacts folder and has no `directory`. Creation and
  parent inheritance carry only the directory and worktree choice, and a worktree keeps its own state.
- **Preview.** `SessionState.preview` references the current runnable result, a URL or Screen ID.
  Replacing or clearing it never stops the application, and only the reference replays.
- **System messages.** A feature tells a session something with one `deliverSystemMessage` call
  from its own folder, pairing what people see (a label and an optional Markdown body) with the
  `prompt` the agent reads. Provider history keeps only the display, so the card replays as it
  streamed, and a deferred message with a `coalesceKey` collapses into a queued one.
- **References.** A prompt names sessions and files in its own text, as `[Title](session:ID)` and
  `[Name](file:PATH)`. That source is self-contained, so drafts, queues, provider history, and copied
  messages keep it, and a relative file path resolves in the receiving session's directory. Only
  encoded references are recognized, and nothing infers one from a bare name or path.

## Policies

### The catalog

The browser's catalog holds the 250 most recent ordinary sessions plus every managed, grouped, and
Hyper session, every session with activity or an unsent draft, and providerless drafts. This bounds
browsing metadata without deleting history, so an older ordinary session outside the catalog doesn't
reopen through a URL until activity or a draft brings it back. The sidebar shows up to 50 ordinary
matches after filtering. Pinned sessions stay visible beyond that, above them, and archived ones
appear below them only when shown.

A session's `group`, pinned or archived, belongs to its record, so every client sees the same one.
Changing it is an edit like renaming: an upsert that leaves `updatedAt` alone, applied optimistically.
Grouping an imported history claims its record with its native creation time.

`model/activity.ts` owns session activity: whether a session is running, waiting on a blocking
question, working in the background, or finished with unread results, which `sessionAttention`
reports until it's opened. Its pure reducer is shared by the server store and every browser, and a
session without an entry is idle. Live activity carries `since`, stamped from the `at` of the event
that began the run; waiting and background keep it and a new run restarts it. Background sessions
remain live but do not count as foreground work. A session whose turn went idle while a background
agent still works stays running, so only background shells leave it in the background.
The runtime writes activity through `server/state/activity.ts`, which broadcasts each accepted
transition as a `session.*` workspace event. Browsers read it through `sessionQueries.activity`
and `useSessionActivity.ts`, and `sessionMutations.markRead` clears unread before the server confirms.

Worker children nest under their parent, follow its visibility, and don't count toward that limit.
The sidebar and app SDK share the catalog's child selector, so neither needs a Worker query.
Provider-native subagents stay transcript tool calls rather than sidebar rows, and spawning a Worker
never publishes a linked pane. An explicit `open_session` does.

### Browser state and streaming

A session's detail query is its one browser state, shared by every pane, preview, and overlay that
shows it. It subscribes while an enabled observer watches it, so a hidden pane stops watching, and a
pin retains its snapshot without ever watching.

The browser sends one way and subscribes one way. A delivery or Stop carries the detail's query key,
so the subscription waits for it rather than adopting a state that would undo its optimistic change,
and any new operation that changes the turn optimistically needs the same key. A rejected send
counts as never taken: the session returns to its pre-send state and the composer gets the message
back. Once a send is accepted, the server owns the turn. Only the opening subscription fails the
detail. A later failure keeps its state until the next activity hint or refresh resumes it.

A client snapshot carries only the transcript's latest page, about 1 MiB of messages, and earlier
pages load on demand. Everything else in it, such as the diff total, is reduced over the whole
transcript, so derive a whole-session value in the reducer rather than from loaded messages. Agent
tools and Workers read complete snapshots in process.

### The composer

Queued input never disappears: editing a queued message or stopping the turn returns it to the
draft. Every composer host's text is a Workspace saved draft, so it follows the session across
clients. Hosts own their draft text and send targets, and the shared composer owns editing,
completion, and keys. The `@` completion lists the sidebar's own sessions, so managed sessions and
Hyper stay out, and it never scans older provider history or reads transcripts.

## Server

- `server/runtime/` is the public server capability for creation, recreation, delivery, streaming,
  snapshots, completion, queue control, abort, rewind, and deletion. `SessionExecution` stays its
  internal implementation.
- `toolProjection.ts` applies Toy Box's tool policy to every provider's canonical events, both live
  and in history replay, so providers report plain tool calls and hide only their own machinery.
- `providers.ts` prepares provider configuration and binds public and native identities. Providers
  receive prepared directories and question policy rather than deriving them from session roles or
  storage conventions.
- `functions.ts` is the validated browser ingress, and it delegates to the same capabilities that
  trusted orchestration uses.

A client snapshot carries the transcript's latest page, about 1 MiB of messages, and `messageOffset`
counts the messages before it. Everything else in the snapshot, including the composer's diff, is
reduced over the whole transcript. `model/transcriptPages.ts` pages backward from `messageOffset`,
ending each page with the first loaded message as its seam. Live events write the reducer's result
directly, since it keeps every message an event leaves alone. Adopting a snapshot joins it with the
pages already loaded while the seam still matches, so refetches, rewinds, and stream ends keep the
reader's place; a mismatch keeps only the newer page. Agent tools and
Workers read complete snapshots in process.

The browser sends one way and subscribes one way. A send posts `deliverMessage`, keyed by the
detail's query key, and the detail waits for this client's deliveries before subscribing from the
revision it held before sending, so the replay carries the whole turn even when it started first.
A snapshot could hide the optimistic turn, so one that opens a subscription after a delivery started
is dropped, and the detail resubscribes once the delivery settles. A Stop carries the same key, so a
cold start's run hint that restarts the detail mid-Stop waits for it instead of replaying the
stopping run. A draft's first send carries its
location, which creates the session with that message, and `sessionMutations.startSession()` does
the same for a new ID without mounting a pane. A subscription reads `GET /api/sessions/$sessionId`
with `after` through the shared `readEventStream`, which Channels also uses. When nothing is live, it
brings the detail current and closes.

A subscription that fails after receiving events, such as when its replay backlog overflows the
transport, resubscribes from the last revision it received. A subscription that fails before any
event fails the detail, and a session the server reports `deleted` fails it as not found. A failure
after the detail opened keeps the state it reached: the session pane shows the error above the
composer with a Reconnect, and the next activity hint or refresh also resumes it. A rejected send
counts as never taken: `useSession` restores the session's pre-send state and rejects, so the
composer puts the message back and shows why, and the detail then resubscribes from that state.
Once the send is accepted the server owns the turn, and failures while subscribed take the rules
above.

Ordinary Sessions remain unbranded coordinators. Their Channel tools can create Channels with an
intrinsic lead, create channel-specific members, discover available model configurations, read
Channel context and rosters, post user-attributed messages, share artifacts, and wait for lead or
member work. Collaboration identity and `@mention` delivery belong to Channels.

`useSessions.ts` owns the catalog and optimistic creation, including reuse of an untouched
draft session. Unsent composer text is a Workspace saved draft keyed `session:<id>`. First submission in
`useSession.ts` adds the provider and context to the existing catalog entry and transitions the
same ID to running, so its timestamp and directory appear before provider creation completes.
A failed first submission ends the draft's subscription and repairs the catalog and session activity
from the server, since creation may have failed before or after the provider recorded the session.
When the repaired catalog shows the server created it, its subscription resumes and brings it current
with any run the send started.
Providers' `useModels.ts` composes the model catalog with the workspace default. `useWarmSessionSnapshots.ts`
retains explicitly pinned snapshots without creating UI output or a second cache. Desktop reads each
pinned snapshot once; a pin never watches its session, so it never keeps a subscription running.

## Presentation

`components/` owns the complete session presentation: `SessionPane`, passive previews, overlays,
SDK canvases, the transcript, composer, location controls, and sidebar list. Components own their
mutation observers and browser-local interaction state. Reusable managed-session surfaces such as
Inbox may consume the composer or location controls directly.

Active session panes offer a pane-local transcript view, initialized when the pane opens from
the workspace's `defaultSessionView` setting (All messages by default). Responses
shows user and assistant text without system messages, ordinary tool calls, or reasoning.
Question cards and their recorded answers remain conversation, and assistant errors
and the activity indicator stay visible. `components/transcript/transcriptView.ts` derives the
visible messages without changing session state; filtering precedes transcript windowing.
The window bounds rendered messages by transcript position, so a previous page loads beneath it
without moving the reader, and revealing past the first loaded message loads the next page.
Switching views lands the transcript afresh without restarting the session or its subscription.
The pane's override is neither persisted nor synchronized across clients. Changing the workspace
default does not change already-open panes; overlays and passive previews keep the full view.

The composer stacks what a session produced (artifacts newest first, plus todo progress and changed
files) and what is waiting (queued messages) above the message being written. Sessions and Channels
share [`ComposerTray`](components/outputs/ComposerTray.tsx). Its artifacts collapse into "+N" by
the room their row leaves beside the owner's leading output (such as a Channel's bookmarks), the
checklist, and extra output. [`components/outputs/`](components/outputs/)
holds that output presentation: artifact pills, the checklist popup, and page and screen previews.
`PagePreview` is the sandboxed thumbnail that HTML artifacts and a Channel's preview share. They
combine Files identity and previews with the current surface's pane focus and file-worker activity,
while callers supply their artifacts, checklist, and additional controls.
An active Session pane publishes only one selected artifact editor. Its initial choice is the
session's designated artifact, or otherwise the most recently updated file. That choice stays put
as other artifacts arrive or change; tray and transcript clicks replace it. If the selected file
disappears, the same initial-choice policy supplies a replacement. The full artifact catalog remains
available without mounting its other editors, and explicit file opens remain independent.
Queued user messages can be sent now, removed, or edited:
editing takes a message out of the queue and back into the draft, as does stopping the turn, so
queued input never disappears. Draft text is a Workspace saved draft, so it follows the
session across clients. `/` completes skills at the start of a prompt and `#` inserts working-directory file
references. `@` filters the existing session catalog by title, newest first, with relative
update times. It reuses the sidebar's `selectTopLevelSessions` selector, then excludes the current
session and providerless drafts. Workers, automations, and Hyper are excluded. It does not scan
older provider history or read transcripts while picking.
File completions retain the previous rows during search, disabling selection until the query
catches up. Skills are described by their purpose on a second line, and files show their folder
beside their name; session choices show the title and relative update time, without provider/ID
subtitles.
Empty session, file, and skill results share italic no-match text.

Sessions and Channels share one composer shell in `shared/composers/`. A `ComposerDraft`, from
`useComposerDraft`, is the message being written: host-owned text plus images, sent together to
its `onSend`, or another destination the host picks, and then cleared. Hosts edit it only
through its verbs: `setValue` replaces the text, `append` puts messages back after the text and
images, and `submit` sends. A send whose promise rejects appends its message back, unless another
draft has been started since, and the composer shows its reason as `error` until the next send.
`track` reports a delivery made outside the draft the same way, such as a Channel's one-tap answer.
It refuses to send while composing, while images are still being read, or when empty, and it
autofocuses on desktop. `<Composer draft>` edits that draft: it owns
image paste and drop, and the Enter, Shift+Enter, and empty-draft Backspace conventions after an
open menu's keys and the host's own; each handler in that chain defers by `defaultPrevented`.
Hosts configure it in its own terms through explicit props, since its layout is fixed: a `label`
and `placeholder`, a `tray` as the input's top band (inside its border and focus ring),
`completions` (sources plus the menu that renders their items), the `references` it shows as
pills, toolbar `controls`, and `actions`. The composer
matches, navigates, and inserts completions; hosts own their draft text and send targets. Every
host's text is a Workspace saved draft, spread into `useComposerDraft` from `useSavedDraft`.
`SessionComposer` reads `session:<id>`, or `inbox` when it composes new Inbox work, so neither
host passes it a prompt. Its draft runs Inbox work or delivers to the session by default;
delivery menus and Cmd+Enter send it elsewhere. `DeliveryControls.tsx` owns those choices:
Inbox's Run and Send, and a running session's Queue and Send now, whose `sendNowHotkey` the
placeholder and key handling share. Toolbar icon buttons are `ComposerAction`s, named by their
tooltips; `ComposerSendButton` is the one bound to the draft.
Dragging the composer's top edge (`resize/ComposerResizeHandle`) sets one input height for
every composer, written to the root's `--composer-input-height` so a drag renders nothing, kept
in localStorage, and clamped in CSS to 70dvh; dragging back to three lines or a double click
returns to growing with the text. A host's `inputClassName`, such as the session's expanded
editor, overrides it.

The shell's input is `shared/composers/input/ComposerInput`: a native editable surface
whose references render as atomic pills while its public value remains a string. Typing,
reference insertion, paste, and cut use native undo. Voice writes, queue restoration, and
Channel reply/mention actions replace or append through the draft's verbs;
these replacements start a new editing history, as does clearing the draft on submission.
Composition publishes typed text but defers an incoming replacement until composition ends;
the pending replacement takes precedence over provisional input. Plain-text paste and
canonical-source copy preserve reference identity without accepting HTML. `dom.ts` owns
browser editing mechanics; the input owns composition, focus, and value adoption, and reports
its selection, the caret's editable text run, to completions. Its handle exposes only focus and
composition state.
`beforeinput` is the single plain-text guard against formatting commands. `beforeinput` owns
pill deletion, from a key or not: a deletion that would separate a pill from its caret stop removes
both as one undoable edit. A final break after a deleted pill is removed unless it ends a newline.
The input grows through three rows before scrolling; measured overflow exposes session
expansion even for a single wrapping paragraph. Hosts can override sizing; expansion and
toolbar typing feedback remain separate presentation controls.
Typing a third backtick at the start of a line outside a code fence opens a fenced block with the
caret inside it. Inside a fence, Enter breaks the line instead of sending, while Cmd/Ctrl+Enter
still sends (the host's `onKeyDown` receives `insideCodeFence`); ArrowDown on the last line moves
past the closing fence, and Backspace in a draft that is only an empty block leaves the three
backticks typed.

[`shared/references.ts`](../../shared/references.ts) owns the host-independent
`Reference { kind, target, label }` primitive, its `[label](kind:target)` codec, and
`splitReferences`, which divides text into literal runs and the references a host accepts. It is
foundational to messages as well as the composer: the input builds its pills from that split,
given a host's `ComposerReferences` presentation, and queue summaries render and label from it.
Kinds are URI-scheme identifiers defined by hosts, not a shared catalog. An unlabeled reference
decodes with its target as its label. Sessions recognizes `session` and `file`, encoded as
`[Title](session:PUBLIC_ID)` and `[Name](file:PATH)`.
Completion triggers are not part of the encoding. Other kinds remain ordinary text or Markdown
in Sessions; Channels' `@handle` mentions retain their own addressing semantics.
The composer does not parse Markdown.
The target escapes only what a Markdown link destination cannot carry (`%`, whitespace,
parentheses, and backslash), so agents read ordinary paths and IDs; earlier fully encoded
sources still decode. The label is a snapshot, never a lookup key. File targets
retain the path returned by directory search; a relative path resolves in the receiving
session's working directory, including a new worktree, rather than identifying one physical
file across all sessions. Their labels use the basename. Drafts, queues,
provider history, and copied messages retain that self-contained source.
[`components/references/`](components/references/) groups the shared reference presentation,
styles, and tests for the composer, queue summaries, and sent user messages; queue text stays literal,
while sent messages retain their existing Markdown sanitization.
One `promptReferenceKinds` table gives each kind its title and icon. The icon is the
stylesheet's mask, so pills and completion menu items show the same one, and one class helper
distinguishes draft pills from message pills.
File and session pills share a 10rem ellipsis cap with their own icons; the tooltip and
accessible label retain the full file path or session title and public ID.
Their feature-owned stylesheet supplies pill layout; the shared input owns only atomic
selection and caret behavior.
Both use the configured accent color; queued and sent message pills add a thin accent border
and a slightly stronger tint.
The session-history instructions direct the agent to `read_session` using the public ID.
Only encoded references are recognized. Pills are constructed on insertion, paste, and
draft adoption; ordinary typing stays native rather than being re-parsed after each key.
The composer does not infer references from bare names/paths or apply Markdown rules.
`completions/completionSources.ts` is a pure `promptCompletionSources` over the prompt's scope
and the Hyper session, which `SessionComposer` reads and passes in. Each source declares its id,
trigger, and no-match text, and projects an existing catalog query (`skillQueries`, the session
catalog, or `fileQueries.search`) into menu items with `select`, so a catalog is observed only
while its menu is open. The composer passes its session ID, directory, and model provider
explicitly, including from Inbox before a session exists.
Shared `useCompletions(sources)` follows the selection reported by the input and owns matching,
Query observation, per-source previous-item retention, acceptance guards, and the input, menu,
and item props. A trigger is a token pattern: a one-character trigger, then the query as its
first capture; `wordTrigger` builds the common start-or-after-whitespace form. Accepting an item
inserts its value, or the text its source's `accept` returns; a promise defers insertion, holds
off other acceptances, and surfaces a rejection as the menu's error. A `CompletionItem` has a
value, a label, an optional detail shown muted beside the label (where it is), an optional
description shown as a second line (what it is or does), and an optional group. The shared
`CompletionMenu` owns the menu chrome, group headings, each item's text,
searching and no-match text, errors, and editing: a host's `edit` returns how to edit what an item
names, and the menu renders one "Edit" button that keeps focus and never accepts its item. Hosts
supply only an item's icon, trailing metadata, and edit handler. The Session menu supplies icons,
the Global badge, and update times, and edits a skill by opening its file, without dispatching on
its source. Query
errors use the existing error boundary, not per-source error messages. Draft writes remain
host-owned.
Pointer-down preserves the insertion target; a completed click/tap accepts an item.
Touch scroll/cancel does not select, and leaving the menu invalidates the preserved target.
Focus that a menu gesture moved into the menu ends the completion when it leaves, since the
input has already blurred.

`SessionUserMessage` adds session rewind to the feature-independent
[`UserMessage`](../../shared/messages/UserMessage.tsx), whose actions separate themselves from
the shared [`CopyControl`](../../shared/messages/CopyControl.tsx) only when they render.

Assistant Markdown keeps Streamdown's
HTML and protocol sanitization but omits URL hardening so relative links remain semantic anchors;
links that resolve to an already-published session artifact focus that artifact's editor pane.
Assistant messages can carry an optional error alongside their text and tools. A failed
terminal event preserves existing output and attaches its error for a transcript warning
card; a missing provider message uses the generic error notice.
Native assistant-message IDs distinguish streamed updates from new messages and survive
snapshot seeding. Text and reasoning deltas append verbatim; complete messages replace their
matching previews, and complete reasoning replaces the current reasoning text. Providers normalize
native blocks into these explicit meanings; the reducer never guesses from overlapping text.

The [workspace pane system](../workspace/AGENTS.md) still owns pane identity,
placement, focus, host chrome, and Main/Hyper composition. It renders `SessionPane` as a leaf but
does not own session data or streaming behavior.

## Server kernel

`server/` is Toy Box's foundational session implementation:

- [`runtime/`](server/runtime/AGENTS.md) is the public server capability for creation, recreation, delivery,
  streaming, snapshots, completion, queue control, abort, idle conversation rewind, and deletion.
  `SessionExecution` remains its live implementation detail.
- `providers.ts` prepares provider configuration, including tools bound to the public session,
  dispatches native operations, and binds public/native identities. [Providers](../providers/AGENTS.md)
  defines the native contract, registers implementations, and aggregates catalogs; Sessions owns the
  shared domain events and uses Providers' model configuration.
- `toolProjection.ts` applies Toy Box tool-call policy to every provider's canonical events, live in
  `SessionExecution` and in history replay. Coordination and session-artifact calls are omitted, and
  calls such as `open_file` and `open_session` become their domain events. Providers report plain
  tool calls and hide only their own native machinery.
- `instructions.ts`, `bundledSkills.ts`, and `artifacts.ts` own shared instructions, role-scoped
  skills, and provider-independent files. Provider implementations receive prepared directories and
  question policy rather than deriving them from session roles or storage conventions.
- Files' `server/watcher.ts` owns the shared artifact watcher used by discovery and open editors.
  It batches notifications by session ID; the runtime refreshes only affected active sessions.
  Artifact membership and modification times come from the filesystem; idle snapshots read the
  current directory.
- [`state/`](server/state/AGENTS.md) owns cached provider connections, snapshots, session records, worktrees, and session
  resource teardown.
- `tools.ts` defines the model-facing operations that belong to Sessions. Application-level modules
  in `src/server/sessionConfiguration.ts` and `src/server/managedSessions.ts` compose feature-owned Session
  configuration, role and presentation policy, and owned-resource teardown over narrow Session
  extension points.
- `functions.ts` is the validated browser ingress, including the short-lived voice token endpoint.
  It delegates to the same server capabilities used by trusted orchestration.

Automations and Workers build on `@sessions/server/runtime`; Inbox builds on Workers. They add scheduling, ownership,
admission, and retention policy without importing provider details, snapshot storage, or the registry
implementation. Channel leads and members are durable Channel-owned Workers whose configuration
carries their local identity and collaboration tools. Shared workspace projection and process
infrastructure remain outside the feature because they compose multiple domains rather than define
Session execution.

## Invariants

- One `SessionEvent` model and one reducer must produce the same transcript live, after reconnect,
  and from persisted history.
- Provider-native children are `agent` tool calls: providers keep native IDs private, route child
  activity with `parentToolCallId`, and the reducer stores the child's transcript in
  `ToolCall.subagent`.
- Active truth comes from the live runtime; idle truth comes from provider history. Query snapshots
  are cached `SessionState` values, not another authority or another state shape.
- Queries and mutations are the browser API for session operations; the detail query owns the
  connected stream lifecycle, and nothing awaits its fetch.
- Managed features may govern a session's lifecycle, but they do not redefine session execution,
  transcript state, native event projection, registry, or UI primitives.
- The application rebuilds private Channel agent configuration, including its working directory,
  for comparison between executions. Single-flight runtime acquisition replaces the idle provider
  connection only when that effective configuration changed; active delivery keeps its existing
  session. Callers do not coordinate configuration refresh. This preserves durable history,
  workspace identity, and worktree state.
- Generic workspace composition may render and arrange a session, but it must not copy session
  state into layout state.
