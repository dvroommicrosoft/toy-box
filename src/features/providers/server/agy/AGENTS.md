# Google Antigravity provider

This provider drives the installed `agy acp`, the Agent Client Protocol over JSON lines, with the
owner's existing CLI sign-in. The CLI's ID is the session's native ID.

## Architecture

- [`../acp/`](../acp) holds what isn't Antigravity's: `client.ts` owns one process (framing,
  correlated requests, native requests, process failure, and shutdown), `tools.ts` serves Toy Box
  tools, and `protocol.ts` types the messages.
- `agent.ts` names the command. Each attached session has its own process, started in the session's
  directory because the CLI treats its working directory as a workspace. Catalog and history reads
  use short-lived ones. Processes start with `--dangerously-skip-permissions`, Toy Box's
  trusted-owner policy. Update closes a process on another version once no turn runs on it.
- `connection.ts` owns turns, steering, Stop, model switches, and questions. A second prompt steers
  the running turn and answers the first at once, so only the latest prompt ends it. The CLI never
  echoes live input, so the connection emits it.
- ACP takes Toy Box tools only as MCP servers: one loopback HTTP server, where each session's
  bearer token selects its tools. Every tool is `alwaysLoad`. A successful terminal tool cancels the
  turn once the CLI records its result.
- `history.ts` replays `session/load` in a process of its own and completes it from the CLI's
  transcript. `projector.ts` serves both that replay and the live stream.
- `models.ts` reads `agy models`, which lists one model per reasoning effort, into one model each.
- `provider.ts` reads sign-in (`login --status`), subscription (`usage --json`, which names no
  plan), and deletion (`conversations clean`, whose flags must precede the ID).

## Native limits

- Rewind and rename are unsupported. The CLI titles conversations itself.
- The CLI abandons any MCP tool call after 3 minutes, progress notifications or not, so a Toy Box
  tool that waits longer fails in this provider.
- Subagent work isn't nested under its `agent` call, memory can't be disabled, and only Toy Box's
  own skills are listed.

## Verification

`session.fixture.json` holds wire traffic and transcript steps recorded from the CLI, with paths
rewritten. `session.test.ts` drives the real client and connection with it and compares the result
with its replay.

An isolated HOME has no keychain sign-in. To dogfood this provider, put an `agy` shim first on the
isolated server's `PATH` that runs the real CLI with the real HOME and keeps conversations in the
isolated one:

```sh
#!/bin/sh
real=/path/to/real/agy
case "$1" in
  acp) shift; HOME=/path/to/real/home exec "$real" acp --gemini-dir "$HOME/.gemini" "$@" ;;
  conversations) exec "$real" "$@" ;;
  *) HOME=/path/to/real/home exec "$real" "$@" ;;
esac
```
