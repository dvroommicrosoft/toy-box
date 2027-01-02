# Codex provider

This provider drives the installed `codex app-server` over bidirectional JSON-RPC with the owner's
existing CLI login. The published TypeScript exec SDK lacks the management and bidirectional
request surface it needs, so no OpenAI npm SDK or Toy Box login is involved. Codex allocates its own
thread IDs, which Sessions binds to the public IDs it reserved before creation.

## Native limits

- `protocol/transport.ts` owns JSONL JSON-RPC framing, correlated responses, independent native
  requests/notifications, process failure, and shutdown. It must continue reading while
  a host tool or user question waits for a response. Closing resolves once the app-server has
  exited, so shutdown leaves no zombie. It records the app-server's version from the initialize
  user agent and the threads with a turn running or starting, the root's and subagents' alike, so
  Update (`replaceOutdatedCodexClient`) closes an app-server on another version only once none runs.
  A closed app-server ends only a connection's running turn; an idle session's next send reports
  its connection unavailable, so Sessions resumes it on the new app-server.
- `history.ts` reads full native history without resuming or acquiring a writer. The provider
  projects it for snapshots; the connection also uses it to resolve rewind boundaries.
- `connection.ts` owns one native thread attachment, model selection, turn identity,
  steering, interruption, question batches, tool invocation, and ordered delivery.
  An immediate send finding no running root turn, or a `turn/steer` rejected because its turn
  completed, throws `SessionTurnEndedError`; the runtime then starts that message as the next turn.
  Browser subscriptions never own this connection or stop its execution.
- `provider.ts` registers the supplied tools once as native functions in the `toy_box`
  namespace, deferring all but `alwaysLoad` tools. Codex retains their definitions on resume; the connection
  handles `item/tool/call` over the same stdio transport. Each running turn, the
  root's or a direct subagent's, owns an abort controller that cancels its handlers when
  interrupted, completed, or disconnected.
- `projector.ts` exposes one native event-to-SessionEvents function for live notifications
  and history. `codexHistoryEvents` adapts stored turns into `turn/completed` notifications;
  the projector owns stable timestamps and native-ID deduplication. It projects one root
  thread and routes each subagent thread started by a `subAgentActivity` record into that
  record's agent card. The card completes when the subagent finishes its first turn or its
  thread closes; history replays readable subagent threads and closes the rest. `messages.ts` handles
  skill and image inputs. Native text-element display spans preserve structured system
  messages; native image inputs carry their own bytes. Live and reopened inputs use
  only native history, with no staged attachment files.
  Native image generation is on by default. Its items become `image_generation` tool calls whose
  PNG results are attachments; the revised prompt arrives only at completion, so it is the result.
  A host that stores generated images sends a file reference instead, which completes the call
  without its image; the local app-server keeps them inline.
  Failed turns project their `Turn.error.message` through the same `turn/completed` case
  live and during history replay. Retrying `error` notifications are not transcript
  failures; the final `turn/completed` outcome is authoritative. A session that fails outside a
  turn, when the app-server closes or a terminal tool's interrupt fails, ends with that error's
  message, so the transcript shows why instead of a generic error.
- `protocol/index.ts` is the checked-in Apache-2.0 upstream protocol generated against CLI
  0.170.0. Run `bun src/features/providers/server/codex/protocol/generate.ts` after a deliberate protocol
  upgrade and verify changed methods against the installed CLI. The generator formats its own output.
  Adding a request, server request, or notification takes only its wire method name; upstream's unions
  supply its types, so the transport delivers typed notifications and requests.

## Protocol upgrades

`protocol/index.ts` is upstream's Apache-2.0 protocol, generated against the CLI version its
header names. After a deliberate upgrade, run
`bun src/features/providers/server/codex/protocol/generate.ts`, then verify each changed method
against the installed CLI. The app-server includes experimental methods, so also check real CLI
create and resume, deferred tool discovery and invocation, questions, terminal results, subagents,
rename, and deletion alongside the protocol tests.
