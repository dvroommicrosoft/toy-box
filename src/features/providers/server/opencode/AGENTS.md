# OpenCode provider

This provider drives the installed OpenCode 1.x through `opencode serve`, its loopback HTTP server,
with the owner's existing CLI logins. The CLI's `ses_` ID is the session's native ID. Its ACP mode
is not used: it can't ask questions, rename, or rewind, and it doesn't nest subagent work.

## Architecture

- `client.ts` owns one process: its random password, requests, the event stream, process failure,
  and shutdown. Each attached session has its own, because the CLI shares MCP servers between all
  sessions of a directory. One more, started at first use, serves every list, history, rename,
  rewind, and delete. Sign-in, models, and skills use short-lived ones, which see the CLI's current
  logins and configuration. All of them share the CLI's database. Update closes a process on
  another version once no turn or request runs on it, and any major version but 1 is refused.
- `connection.ts` owns turns, steering, Stop, model switches, and questions. Each prompt carries the
  model and Toy Box's instructions. The CLI echoes prompts, so the echo takes the oldest submission
  that has none. A turn ends at an idle that follows its own work with no prompt left to echo: after
  Stop the CLI reports a second idle, which can arrive during the next turn.
- Toy Box tools come from the shared `../toolServer.ts`. They are added over HTTP rather than in the
  configuration, which the agent's shell can read, so the session's bearer token stays out of it. A
  successful terminal tool stops the turn once the CLI records its result.
- `projector.ts` serves live events and stored messages, which share messages, parts, and IDs. Part
  IDs identify text and tool calls, since models can repeat call IDs. A subagent is a session of its
  own, and everything under it nests under the root's `agent` call.
- `models.ts` lists every model that can call tools from each provider the owner has set up, named
  `<provider>/<model>`. A model's variants are its reasoning efforts. The free models OpenCode
  offers to everyone don't count as a login, but are listed beside one.
- `provider.ts` rewinds by deleting messages from the end, because the CLI's own revert also rolls
  back files.

Native permissions are all allowed, Toy Box's trusted-owner policy. A rule in the owner's own
configuration can still ask, and is answered with yes.

## Native limits

- There is no subscription to show, since the owner's logins belong to many services.
- `OPENCODE_CONFIG_CONTENT` carries Toy Box's settings, so the owner's own value of that variable is
  replaced. Configuration files still apply.
- The agent's shell can read its server's password, and so reach the owner's other OpenCode
  sessions, as it could through the CLI itself.
- A Toy Box server killed with SIGKILL leaves its `opencode serve` processes running.
- `opencode upgrade` reports success when it changes nothing, as for a copy from the `sst/tap`
  Homebrew tap. Upgrade such a copy with Homebrew.

## Verification

`session.fixture.json` holds events and stored messages recorded from CLI 1.19.6, with paths
rewritten: `tools` (Toy Box tools, steering, Stop, a question, a subagent), `files` (an image,
todos, edits, failures, a terminal tool, compaction), and `patch` (`apply_patch`, which the CLI
offers only to GPT models). `text.fixture.json` is a reply that writes text before a tool call,
recorded with free model `opencode/deepseek-v4.1-flash-free`. `session.test.ts` drives the real
connection with them and compares the result with the history.

An isolated HOME has no login. To dogfood this provider, link the real one's credentials, which
keeps sessions apart, and unset any `XDG_*` variables, which the CLI honours over HOME:

```sh
mkdir -p "$HOME/.local/share/opencode"
ln -s /path/to/real/home/.local/share/opencode/auth.json "$HOME/.local/share/opencode/auth.json"
```
