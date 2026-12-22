# Copilot provider

This provider runs the installed GitHub Copilot CLI through `@microsoft/copilot-sdk` with the
owner's existing login. It reuses the Sessions UUID as its native session ID, and it owns no Toy Box
storage.

`client.ts` shares one CLI process with every session and catalog request, and replaces it when it
exits or its connection closes, backing off when CLIs keep dying. A connection learns its client
was lost: it ends the running turn with an error and reports later calls unavailable, so Sessions
resumes the session on the fresh CLI.

Update replaces a CLI whose version isn't the installed one (`replaceOutdatedCopilotClient`). Each
connection counts its running turn on its client, from a send that starts a turn until the CLI goes
idle or aborts, and an outdated client is stopped once that count is zero, so no turn is
interrupted. The replacement isn't a crash: the next CLI starts without backoff, and a loss ends a
connection's turn only while one runs. Idle sessions resume on the new CLI like after a crash.

The CLI can strand input. When a turn ends through a terminal tool, such as Channels'
`finish_agent_turn`, while a background shell from an earlier turn still runs, any send that arrives
during that turn, immediate or queued, is held: the CLI logs the turn's end, never goes idle, and
holds that send and every later one until the shell exits, which can take hours. The connection
tracks each send until the CLI records its `clientTurnId`. A root turn end followed by
`STRANDED_SEND_CHECK_MS` (5 s) with no further turn event, with the CLI not processing and sends
still unrecorded, is that stall: the connection logs a warning, aborts the native session, which
drops what it held but leaves background shells running, keeps that abort from ending the turn, and
sends the held inputs again in order, as queued sends with their original client IDs, so each is
delivered once.

Native SQL todos, event aliases, permissions, and non-authoritative background tool completions
stay inside this implementation, so nothing Copilot-specific crosses the Sessions contract.

Changes to native projection must keep the recorded fixtures under `tests/fixtures` producing the
same reducer state live and after reopen. See the [golden tests](../../../../../tests/AGENTS.md).
