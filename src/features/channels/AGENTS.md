# Channels

A Channel is a standing team of agents that works toward a purpose on the user's behalf. The user
says what they want. The Channel's lead frames the work, keeps a public task list, and brings in
specialist members only when their work becomes actionable. The team coordinates in one shared
transcript, much like a team chat: agents mention one another to hand off work, react to
acknowledge it, post statuses while they work, and share artifacts and a runnable preview as the
result takes shape. The team lives on the server, so work continues after the browser closes, and
the sidebar draws the user back only when it matters: an unread update, a question the lead
flagged, or a task list it completed.

A Channel is not a filtered Session or several Sessions side by side. Its defining split is private
thinking versus public collaboration. The lead and every member are durable Channel-owned Workers
with private Sessions where they reason and use tools, and none of that private work enters the
Channel. The Channel transcript is the complete public coordination surface, so everything the team
shares, and everything the user sees, was deliberately published. The user is the team's
stakeholder rather than part of it: an unmentioned user message reaches the lead, and the lead stays
accountable for the purpose and for the quality of every member's outcome.

Channels owns its schema, database operations, sequence allocation, delivery policy, agent tools and
instructions, pane, and sidebar panel. [Workers](../workers/AGENTS.md) owns managed Session identity
and lifetime. [Sessions](../sessions/AGENTS.md) owns execution, history, streaming, completion, and
worktrees. [Workspace](../workspace/AGENTS.md) owns pane placement and cross-feature
synchronization, and [Push](../push/AGENTS.md) owns delivery to devices. Outside this folder,
[`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) grants ordinary Sessions the
Channel tools and resolves each agent's configuration, and
[`managedSessions.ts`](../../server/managedSessions.ts) detaches a deleted agent's Session.

## How a Channel unfolds

1. **Create.** The Channel and its lead commit together, and the lead starts immediately. With a
   purpose, it frames the work and posts a kickoff. Without one, it asks the user what to work on.
2. **Staff.** The lead creates a member, with a role, once its work is actionable. The member
   onboards by reading the Channel and designing its avatar. A member created without a role, as
   from the composer, defines its own once from its first request, and the lead owns it after that.
3. **Coordinate.** One audience policy routes every message, and mentions wake exactly the agents
   they name. A woken agent runs one private turn: it reads the Channel, acts publicly, and
   finishes, optionally leaving a waiting status.
4. **Involve the user.** The lead sends a question flagged as a request, or posts a result and
   completes the task list. The sidebar holds each request until the user answers or resolves it,
   or its author resolves it.
5. **Keep going.** Follow-ups privately wake waiting agents and routines wake the lead on a schedule,
   so ongoing work advances without anyone posting.
6. **Close.** Completing the task list is the lead's evidence-backed judgment that the work is done,
   not a relay of members' reports. Done work stays while its batch of work is current, so the list
   shows where that batch stands. When the next batch begins, the lead retires each done top-level
   task whose outcome is recorded elsewhere, such as in a commit or doc, along with the artifacts and
   the role and purpose text that only served it, so the Channel describes current work. A subtask
   never retires on its own, so unfinished work carries into the next batch whole.

## Domain model

```text
Channel        name, avatar, purpose, directory, lead model, tasks, preview, user read position
├─ Team        the Channel's agents
│  ├─ Lead     intrinsic and fixed; its Worker and Session ID is the Channel ID
│  └─ Members  created on demand; editable and removable
├─ Transcript  sequenced user, agent, and system messages, plus agent reactions
├─ Artifacts   shared workspace files
└─ Routines    scheduled prompts that privately wake the lead
```

- `Channel` owns its name, avatar, optional purpose and working directory, lead model, public tasks,
  optional URL-or-screen preview, the user's read position `seenThrough`, latest message sequence,
  and updated time. Its `requestSequence` points to the newest open request, and
  `completedSequence` points to the latest completion, which [Attention](#attention-and-completion)
  defines.
- `ChannelAvatar` is a mark the lead designs or the project's own icon. Until the lead sets one,
  every surface draws the cyan `#` mark, and the lead can replace an avatar but not clear it. An
  image is a PNG, JPEG, or WebP of at most 256 KB, kept at
  `~/.toy-box/channels/<channelId>/avatar-<hash>.<ext>` so a new image gets a new URL. The row and
  its `channel_avatar_changed` message store only that name, clients receive its server-relative
  URL, and the image stays until its Channel is deleted, so each announcement keeps showing it.
- `ChannelTask` has a short, stable, channel-unique ID such as `t12`, title, status, optional owner
  and subtasks. Its owner is a `ChannelActor`: an agent, or the user for a task that waits on the
  user, which checklists show as You. Its optional `artifactId` references a shared artifact. Its
  optional `diff: DiffStats` uses `shared/diffStats.ts`, like Session diffs, and measures directly
  attributed work. `channelTasksDiff` derives totals from direct and descendant diffs, never storing
  aggregates. Unreported work differs from a measured zero; totals summarize reported work, not
  necessarily the net repository diff.
- Task timing belongs to the committed tree: server-owned `startedAt` begins on entry to
  `in_progress`, survives edits and moves by ID while the task stays in progress, and clears when it
  leaves, so resuming starts a fresh timer. Clients derive age from this timestamp. No tool output
  carries it, and compact agent reads expose derived `elapsedMinutes`. The lead may independently
  set an optional UTC `checkInAt`, which [Scheduled wakes](#scheduled-wakes) consumes.
- `ChannelActor` is who acts in a Channel: the user, or an agent on the team by ID. It names a
  message's sender, a change's actor, and a task's owner. Only a sender may also be the system.
- `ChannelAgent` is the shared public identity of anyone on the team, the lead or a member: ID,
  name, role, avatar, and status. A Channel's agents, lead first, form its team. An avatar is
  `{ mark, color }`, the same shape as a Channel's mark avatar, and clients stroke the mark in black
  or white, whichever contrasts more with `color`. Only Toy Box's own profiles add `ink`, a fixed
  mark color such as the lead's gold star. `@user` and `@everyone` are reserved, so no agent can
  take either name.
- `ChannelLead` is the fixed public identity of the intrinsic lead, addressed as `@lead`. Its Worker,
  Session, and agent ID is the Channel ID, and its model belongs to the Channel. Its read position
  and status live in the lead Worker metadata. The lead exists for the Channel's lifetime, is not a
  member, and never produces membership messages.
- `ChannelMember` is the current public projection of one Channel-owned Worker. The Worker ID is also
  its private Session ID and public agent ID. The projection contains its name, optional role,
  model, avatar, and collaboration status.
- `ChannelMessage` has a durable ID and transactionally allocated sequence. User and agent messages
  contain Markdown and optional image or video attachments. Posting stores each as a file the
  Channel owns at `~/.toy-box/channels/<channelId>/attachments/<messageId>/<name>`, so it outlives
  its source, and a repeated name gains `-2`, `-3`. The message records only names; `attachments.ts`
  owns the rest of the path. A system message has no sender and records one typed change. Agent
  senders retain only their stable Worker ID, so deleting a member preserves prior content while the
  UI presents a deleted identity. A lead's message may be a request, which may also carry an `action`,
  up to 1,000 characters of Markdown holding everything the user must do themselves outside the
  reply, such as the exact command, a sign-in, or a value only they have, and `replies`, two to four
  labels of up to 80 characters that become one-tap answers. An action makes the message a request,
  and an action posted without `replies` is stored with `["Done"]`, so every client offers a
  one-tap Done that answers it. A decision or approval is a request with `replies` and no action,
  since an action reads as a task for the user.
- `ChannelReaction` is one agent's durable acknowledgement or sentiment on a user or agent message.
  It does not wake anyone or advance message sequence.
- A bookmark is the user's private mark on a user or agent message, stored only as its sequence.
  The list lives on the Channel row but stays off `Channel`, so the catalog, sidebar, push, and
  agent tools never see it.
- `ChannelArtifact` indexes a shared `WorkspaceFile` by its `id` (the file's identity), with its
  title and when it was first shared. Every artifact carries its `id`, which tasks reference as
  `artifactId`, so tasks, apps, and native clients never derive it. Files owns the address and
  editor. Channels owns only the shared index and the `artifact_shared` transcript event, whose own
  timestamp records the share.
- `ChannelRoutine` is scheduled, recurring work that serves the purpose: a short title, a prompt, and
  a local-time cron schedule with one fixed minute, so it runs at most hourly.
- `ChannelState` is the canonical reduced detail: Channel metadata, lead, members, messages, all
  open requests, bookmarks in sequence order, artifacts, routines, and revision. A snapshot is a
  state value at one instant, not a separate type. Earlier messages page by sequence; revision is
  the durable replay cursor.

## Policies

### Authority

Among Channel agents, only the lead changes the Channel's name, purpose, directory, tasks, preview,
avatar, and routines, flags requests, and creates, edits, and removes members. Receiving the lead
tool set is that authority, and lead writes check the Channel's intrinsic lead ID within their
transaction. The user edits the name, purpose, and lead model, and a user purpose change wakes the
lead. Ordinary Sessions can create and staff Channels, then read, post, share, and wait on the
user's behalf.

### Audience

- Create a Channel and its lead together, then start the lead. List, read, and delete Channels.
  The create dialog preselects the newest Copilot `gpt-<version>-astra` model for the lead, else
  the workspace default model.
- The user edits the name, purpose, and lead model, and a user purpose change wakes the lead. The
  lead edits the name, purpose, directory, preview, and avatar with `update_channel`. A directory
  is optional, and Channels records one without creating it.
- Name, purpose, directory, preview, avatar, membership, artifact, and routine changes each append a
  typed system message. Task, lead-model, read, and status changes stay out of the transcript, so
  they create no unread state or list movement.
- The user and the lead create, edit, and remove members through their owned Workers, and selecting
  an unknown mention creates one. A new member starts onboarding in its private Session immediately.
- Removing a member deletes its Worker and Session, appends `member_left` with its remover as actor
  (the user when its Session is deleted elsewhere), and clears it from task ownership. Members never
  exist outside their Channel.
- Reload agents (`reloadChannelAgents`, also the "Reload agents" command in the channel menu, sidebar,
  and palette) ends the provider session of the lead and every member and starts a fresh one for
  each under the same agent ID, so changed configuration (MCP servers, `.toy-box/push-servers.json`,
  skills, instructions) applies without recreating the Channel. Messages, tasks, artifacts, routines,
  roster, roles, models, purpose, wake commands, and read positions are kept. It appends one
  `agents_reloaded` system message, closes and reconnects the Channel's push servers, and for each
  agent calls Sessions' `restartSession`, which stops a running turn and the sessions it owns first,
  so no runtime or MCP child survives. Each new session onboards with a message telling it to read
  the Channel in full, resume its own unfinished tasks, and otherwise finish quietly. An agent that
  fails to restart shows an error status with Retry, as a failed wake does.
- Let ordinary Sessions create and staff Channels, then read, post, share, and wait for the lead or
  members on the user's behalf.

### What enters the transcript

Name, purpose, directory, preview, avatar, membership, artifact, and routine changes each append a
typed system message. Task, lead-model, read, reaction, bookmark, and status changes stay out of it,
so they create no unread state or list movement. Agent posts are capped at 3,000 characters, a
quarter of the user's limit, so durable long-form work goes into shared artifacts.

### Removal

Removing a member deletes its Worker and Session, appends `member_left` with its remover as the
actor, and releases its tasks. Removing an
artifact unshares it, leaves the file on disk, and unlinks the tasks that referenced it. Deleting a
Channel tears down every agent Session without recording any departures, then deletes its files.

### Attention and completion

- Let only the lead flag a request: `request: true` or an `action` on its `send_channel_message`
  commits the message and updates `requestSequence` in one transaction. Each request is identified
  by its message sequence. The database rejects an action on a message that isn't a request.
- A one-click reply or Reply action names the request it answers. A free-typed user post answers
  no request, so every open request stays open, however many there are. The message's
  `answersRequestSequence` records that relationship. An agent can resolve only its own request
  with `resolve_question`, optionally recording a reason, and the user can resolve any open request
  with its Resolve button; the compact `request_resolved` system message is the history record. The
  user's resolution wakes the lead, which tracks the ask; an agent's wakes nobody. Every path closes
  the request, and `ChannelState.requests` retains every unresolved request. Resolving a request
  that's no longer open changes nothing for the user and is refused for an agent. Reading never
  resolves a request.
- Reply on any other agent message records its sequence as the user message's `replyToSequence`
  and mentions the sender, so it wakes them. Only user messages reply, and only to an existing
  conversation message. The transcript and composer quote the replied-to message, or the request
  an answer names, as its sender and two lines of its text (a request's action when it has one).
- An agent's message is for the user when it mentions `@user`, the user's reserved handle, and a
  lead's is also for the user unless it opens with a mention, which hands work to agents. A request
  always is (`isForUser`). The transcript keeps those whole, and a Channel's inbox (`ChannelCatalogEntry.inbox`) is its
  unresolved requests plus up to five unread messages for the user. A Channel is unread only while its inbox holds
  one, so agents talking among themselves never mark it. Who wakes is separate: any mention wakes.
- When a lead's task batch takes the list from incomplete to complete, the same transaction appends
  `tasks_completed`. It compares the tree before and after the whole batch, so editing a complete
  list never repeats it, while reopening and finishing a task does.
- A completion is unread while it follows `seenThrough`, and reading it acknowledges it. A user
  message reads the Channel through itself, so a reply from the sidebar or a notification never
  leaves it unread.
- Both travel through the normal detail stream without ending the lead's turn.

### Scheduled wakes

- Wake an agent privately through ordinary Session delivery when its follow-up comes due, the lead
  when one of its routines comes due or the user runs it, and a task's owner when its check-in comes
  due. A wake adds nothing to the transcript.
- A follow-up is a waiting status's `wakeAt`, set by `finish_agent_turn`'s `wakeAfterMinutes`, so
  any earlier wake clears it. Only the lead adds or changes routines; the user can run one now,
  which leaves its schedule unchanged, or delete it. A check-in fires only on an assigned,
  in-progress task; completion clears it, null cancels it, and another needs another timestamp.
- A 60-second interval from `server/startup.ts` claims due follow-ups, routines, and check-ins in
  one transaction before delivery: a follow-up clears its waiting status, a routine moves its
  server-private `next_at` past now, and a check-in clears its timestamp. Routine runs missed while
  the server was stopped collapse into one.
- A wake command is a shell command an agent starts with `run_wake_command`, at most one per agent.
  `server/wakeCommands.ts` runs it in the agent's working directory in its own process group,
  writing stdout and stderr to `command.stdout` and `command.stderr` in the agent's state folder.
  The next command overwrites both, which the tool's result tells the agent.
  Its exit wakes the agent whether or not it's still waiting, with a `channel_wake_command` that
  names the command and carries its exit code and both paths, never the output, and that no other
  queued wake absorbs. A new command replaces it. Replacement, removal and shutdown kill its whole
  process group without a wake, at once rather than through `stopProcess`'s TERM and grace period,
  since no step after a stop may run. The group is frozen first so no shell in it starts another
  step, and shutdown awaits the exit. A server that dies without shutting down, as when a second
  Ctrl-C cuts Nitro's close short, its terminal closes, or it's killed, leaves that to a watcher: a
  detached `sh` the server holds a pipe to and never writes, which reads the pipe's end and kills
  the group. The command waits to start until the server has spawned its watcher, so a server that
  dies in between leaves a shell that exits without running it.
  Its Worker metadata keeps the command until then, so a boot wakes the owner of a command its
  server stopped, naming it, with a null exit code. A waiting status set while it runs names it as
  `wakeCommand`, which the member list shows in place of a follow-up's countdown.

A server restart drains first, so a turn running then usually finishes. One cut at the drain's bound,
or a wake that arrived during the drain, is recorded by Sessions and replayed on the next boot
through `resumeChannelAgent`: each recorded message wakes its agent through the usual wake path, so
wakes coalesce, an interrupted agent first hears a "Server restarted" system message, and its waiting status
clears.

### Across Channels

A lead coordinates with another Channel through that Channel's lead, never its transcript:
`message_channel_lead` delivers into the target lead's Session, and neither transcript records the
exchange. A lead can also create a Channel and brief its new lead the same way. Peer servers are
the owner's other Toy Box computers, which
[Workspace lists](../workspace/AGENTS.md#the-server), and only words cross them. Every agent lists
their Channels and can create one on a peer by its name, with a model from that server's
`list_models`, while the tools that act on one Channel by ID stay on this server. Peers trust each
other the way a server trusts its clients, on the owner's private network, without authentication.

### Push servers

A Channel's directory can name push servers in `.toy-box/push-servers.json`: MCP servers that speak
Claude Code's channel protocol and push `notifications/claude/channel` events into a running agent,
such as Guild's `ait mcp`. The file takes the push adapter's fields under `servers`:

```json
{ "servers": { "guild": { "command": "ait", "args": ["mcp", "--label", "toy-box channel lead"] } } }
```

- `server/pushServers.ts` keeps one stdio connection per server for each Channel with a directory,
  from startup and from creating or editing the Channel, until the directory changes or the Channel
  is deleted. It runs in the Channel's directory, which also resolves relative `cwd` and `./` args.
- A connected server whose process exits, as one does to redeploy on new code, is respawned alone
  without waiting for a lead turn: first after half a second, then with doubling waits capped at 30
  seconds while it keeps failing. Respawns stop once those connections are no longer the Channel's,
  because its servers closed, it was deleted, or its directory changed. The lead's next execution
  sees the respawned server's fresh tools and instructions. A tool the lead already holds calls
  whichever connection the Channel has for its server at call time, so it keeps working across a
  respawn or a reload: a call made while the server is down waits up to 10 seconds for it to come
  back, then fails naming the server, and a tool the respawned server no longer offers fails saying
  so.
- A server that fails to start, or an unreadable config, is reported as a workspace problem
  (`channel-push:<channelId>:<server|config>`) with the server's stderr tail; connecting it, or
  closing the Channel's servers, resolves it.
- Each event wakes the lead through `pushEventWake`, a system message labeled with its server whose
  prompt carries the `<channel>` tag with its body and identifier meta, coalesced like any wake. The lead alone receives the server's tools, proxied over that same
  connection as `<server>_<tool>` and deferred rather than always loaded, so the server sees one
  agent that both receives its pushes and answers them, whatever the lead's provider.
- `<push_servers>` instructions carry the server's own instructions and one rule: only an event
  starts work through a server. A server like Guild describes a working loop that claims work; a
  lead that began it unprompted would take work the owner meant for others, so it follows that loop
  only when an event says work is available, and treats event bodies as relayed requests rather
  than the owner's direction.
- Reloading the Channel's agents closes these connections and starts them again from the current
  file, so config changes apply even when the directory is unchanged.
- The file is Toy Box's own rather than `push-adapter.json` because the Copilot CLI loads the user's
  extensions into Copilot Sessions, and the push adapter extension would connect the same server a
  second time and clash on its tool names.

## Agents

Agent instructions live in `server/agent.ts`, and `server/tools.ts` defines one tool set each for
ordinary Sessions, the lead, and members. A tool's description and schema say how to call it and
what it does, including whom it wakes. The instructions say when to use it and why, keeping each
rule's reason beside it, and repeat a tool's constraint only when runs show a model ignores it
otherwise. Both ship to every Toy Box user, so this repository's conventions stay out of them.
Before landing a change to either, compare it against HEAD with the
[channel-lead scenario](../../../evals/scenarios/channel-lead.ts), which scores a lead and its
members, as the [evals README](../../../evals/README.md) describes. No scenario covers ordinary
Sessions' tools yet.

Channel agents see and name everyone by handle, never by agent ID, while ordinary Session tools keep
IDs except for task owners, and `resolveChannelAgentId` maps either form to the stored ID.

An agent reads forward from its own cursor with `read_channel`. Its first read starts at the latest
page, so a late member meets the Channel as it stands rather than its whole history, and
`read_channel_history` reaches anything older without moving the cursor. A search ranks authored
messages by BM25, OR-ing the query's words as quoted phrases so punctuation never reaches FTS5 as
syntax, and each match shows the next message as `next` when someone else wrote it, since the reply
that settles a question rarely repeats its words. A window returns one message and up to five on
each side in `read_channel`'s shape. Search misses what only system notices or the task list hold.

Agent `read_channel` moves forward from the agent's private `seenThrough` and advances it, so every
view shares one cursor. It advances only once the tool's result is built, so a failed read leaves
its messages unread for the next one. The compact default returns what's new and open for the caller,
`detail: "full"` adds what reorientation and final review need, `detail: "tasks"` returns just the
complete task tree, and a zero cursor always returns full context. The tool description owns the
exact fields. Passive Session reads page backward without changing read state.

Public messages, reactions, statuses, artifacts, and attachments are the only agent communication
contract. Model-facing message tools cap posts at 3,000 characters so durable long-form work stays
in shared artifacts; browser messages keep the Channel model's 12,000-character limit.

### Handles and presence

Channel agents see and name every agent by handle, `@user` or an agent's mention, never an agent ID:
senders, actors, membership notices, and task owners are handles, and reactions, rosters, and member
edits key one as `agent`. A removed agent has no handle, so the field is absent. Rosters carry roles
and effective statuses. Tool inputs that name an agent, `agent` and task owners, take its mention,
and a task owner also takes `@user`. Every reader, Sessions included, sees one task tree whose owners
are handles. Otherwise Session tools keep agent IDs: rosters, created members, and waits carry each
`agentId`, reads carry stored senders and actors, and waits accept an ID or a mention.
`resolveChannelAgentId` maps either to the ID, which is all that is stored, published, or served.
Channel agents' write results carry only what the call didn't already know: a share returns its
`artifactId`, created members their handles, a member edit its handle, and other writes a word.

Presence governs working, waiting, error, and idle for clients and tool projections; stored status
supplies text and message targets only while its state matches that presence. `channelAgentPresence` derives
it from stored status and whether the agent's Session is running, so no stream carries it: tools and
push read server Session activity, the browser reads its Session activity, and native clients read
the catalog's `working`.

### Turn status

A turn start clears only a prior waiting status. Session completion clears any remaining working
status, and startup clears working statuses left behind by inactive executions. `finish_agent_turn`
clears active status and its projected activity reaction, or leaves a waiting status, optionally
with a [follow-up](#scheduled-wakes). It is a terminal tool, so its successful result ends the turn,
though Copilot first waits for a sync shell called in the same batch. Every wake reaches a working
agent as an immediate message, which its provider takes up at its next step. A wake that misses
the turn's end becomes the agent's next turn instead of failing. When such a turn ends
while the agent's background shell from an earlier turn still runs, the Copilot CLI holds a wake
that arrived during it until that shell exits; the [Copilot connection](../providers/server/copilot/AGENTS.md)
notices the stall within seconds and sends the held wakes again. The Sessions runtime logs a session
quiet for ten minutes with its ID. When an agent is still stuck, "Reload agents", or
`POST /api/v1/channels/:channelId/reload` ([Management](#management)), restarts every agent's
session and keeps everything the Channel holds.
A run whose `session.unread` carries an error, a provider refusal or usage limit included, appends
an `agent_turn_failed` system message with the full error, sets an `error` status holding it on one
line, truncated to `CHANNEL_STATUS_TEXT_LIMIT`, and sends an error push. The status stays through
reads and restarts, since startup clears only working statuses, until the agent's next run starts;
a run that ends cleanly clears any status it left. A wake that can't start the agent, as when its provider's CLI isn't on the server's
PATH, fails its turn the same way, and so does a lead's or member's first start. Its worker stays
without a provider session, so its next wake starts it with its first message instead of
delivering one. Repeated failures with the same error leave the status unchanged
and append nothing more. A failed wake never advances the agent's read position, so retrying it,
which wakes it as a user message would, delivers every message that arrived meanwhile. A push
server's event isn't stored, so a lead that can't receive one fails its turn with an error that
names the server whose event was lost.

## Server

Channels spawns the lead and members through Workers with durable retention. Its admission callback
commits the Channel and lead together, or a member and its membership message together, before
execution begins, and returns the committed Channel or member as the spawn's `value`. Removing a
member deletes its Worker record and appends `member_left` in one transaction, then tears down its
Session. Deleting a Channel removes its rows and Worker ownership together, publishes one deletion,
then tears down every captured agent Session and deletes the Channel's files. Those teardowns cannot
produce member departures for the deleted Channel.

Each commit persists canonical rows and publishes its transitions, reusing the model's metadata
reducer. A metadata edit appends one typed system message per changed property in one transaction.
Tasks stay in the Channel's JSON column, and each edit batch publishes one full-tree `tasks` event;
unchanged edits allocate no revision. A read publishes only the committed cursor, a bookmark change
one `bookmarks` event that replaces the list, and profile and status changes update Worker metadata
and advance the Channel revision. Message, reaction, and artifact tables reference the stable agent
ID without a foreign key, so authored history survives member removal. Join and leave messages
recorded before a member's model was fixed at creation carry no model, so they decode with an
optional one and never add a member to the roster; the live roster still requires it.

Commits persist the reducer's tasks and its request and completion cursors alongside their events,
so a `tasks` event or an unlinking message is the only way tasks change, and reads select them
directly. The snapshot retains every open request, including requests outside the message window.
New user messages record the answered request sequence, while old messages without a reference keep
their former acknowledgement behavior. Agent and user resolutions are recorded as `request_resolved` system
messages. Row decoders produce the public messages, artifacts, and requests that reads, snapshots,
and live events share.

Message sequence is transcript order and the basis of paging and read positions. Revision is detail
state order and advances for every durable public change, including tasks, model, shared reads,
reactions, profiles, and statuses. Commits publish in revision order, so streams forward them
without repair, and any other order closes the stream. A bounded event log serves a reconnecting
client from its cursor, including reactions on older loaded messages.

One publisher forwards committed detail events and their catalog projections. The same catalog
projection supplies list snapshots and `channel.upserted` events for messages, reads, and metadata
edits. Member upserts and deletions patch identity-only catalog members (ID, Channel ID, name,
avatar) without refetching the list.

An external-content FTS5 index backs history search. It reads authored messages through the
`channel_message_text` view, so its `rebuild` and its `integrity-check` cover exactly what it
indexes, and insert and delete triggers keep it in step, including the cascade from a Channel's
deletion. Messages are never edited, so it needs no update trigger. It's keyed by each message's
implicit `rowid`, so a schema version that rebuilds `channel_messages` must also rebuild the index.

## Wire protocol

Native clients in toy-box-apple build against these routes, so a change here lands with theirs.
Each `routes/v1/` file answers with the same operation as browser RPC.

| Route                                              | Answers                                                                |
| -------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /channels`                                    | the catalog as JSON, or an SSE stream with `Accept: text/event-stream` |
| `POST /channels`                                   | creates a Channel and starts its lead (201)                            |
| `GET /channels/:id`                                | the detail SSE stream                                                  |
| `PATCH`, `DELETE /channels/:id`                    | edits its name, purpose, model, group, or tools, or deletes it (204)   |
| `GET …/messages?before=<sequence>`                 | up to 100 older messages with the revision they were read at           |
| `POST …/messages`                                  | posts a user message (201), idempotent by its client `id`              |
| `POST …/read`                                      | advances the user's read position and returns `seenThrough`            |
| `PUT`, `DELETE …/bookmarks/:sequence`              | bookmarks or unbookmarks a message (204)                               |
| `POST …/members`                                   | creates a member and starts its onboarding (201)                       |
| `PATCH`, `DELETE …/members/:agentId`               | edits a member's name, role, or model, or removes it (204)             |
| `GET …/members/:agentId/models`                    | the models that member may switch to                                   |
| `POST …/routines/:id/run`, `DELETE …/routines/:id` | runs a routine now or deletes it (204)                                 |
| `DELETE …/artifacts/:artifactId`                   | unshares an artifact (204); clients percent-encode the ID              |
| `POST …/lead-messages`                             | a peer lead's message, answered 204 once this lead accepts it          |

All paths are under `/api/v1`. The catalog is `{ channels, members, lead, working }`. Each entry
carries its detail revision, inbox, group, and `disabledTools` but no tasks, which only the detail
stream carries.
An inbox changes far less often than its entry, so `channel.upserted` carries it only when a commit
changes it, and otherwise the client keeps the one it has.
`lead` is the one profile every lead shares, and `working` lists the agents whose Sessions are
running, since native clients can't read Session activity. The catalog stream opens with a
`snapshot` equal to the JSON body, then forwards `channel.*` events in commit order and `working`
only when it changes. It has no cursor, so a reconnect replaces the client's catalog.

The detail stream sends a `snapshot` with the latest 100 messages and the open requests even
outside that window. With `after` (including zero), it replays from that revision and sends `resumed`, or sends a replacement snapshot when the log no
longer reaches it, and clients discard older loaded history. Deletion sends `deleted` and closes,
including when the Channel is already gone. Reading the stream never acknowledges the Channel.

A message `id` the Channel already has returns its stored message without delivering again, and an
`id` from another Channel returns 422. A post carries its images and videos inline as base64, each
at most 20 MB, so anything larger or of another type returns 400. An image attachment carries the
`width` and `height` it displays at, read once as it's stored, so a client can size its row before
it loads. Videos, and images whose header the server can't read, have neither. Reading
acknowledges completion but never answers a request.
A member's provider is fixed when it's created, so a model from another provider returns 422.

Errors follow every [`/api/v1` route](../workspace/AGENTS.md#ownership-and-extension). Bodies never
repeat the IDs their path names. A path ID that names nothing returns 404, and a domain refusal
such as a taken mention returns 422 with the message the browser shows. A failure can follow a
committed change, so clients refresh authoritative state rather than retrying writes.

## Clients

The browser's catalog is a [`reducedQuery`](../../shared/query.ts) that applies workspace events,
and each open Channel is one streamed Query, reduced by `reduceChannelState`, that every pane and
app showing it shares. `useChannels()` and `useChannel()` are also the app SDK's hooks, and a
visualization reads with `mode: "passive"` so it never moves the user's read position.

### Messages and reads

`GET /api/v1/channels/:channelId/messages?before=<sequence>` returns up to 100 older messages with
`{ revision, messages }` from one transaction.

`POST /api/v1/channels/:channelId/messages` accepts `{ id, content, attachments? }`, uses the normal
user-message schema and delivery policy, and returns HTTP 201 with the message. Attachments are
image uploads `{ mimeType, base64 }`. Retrying an ID the Channel already has returns its stored
message without delivering again, and an ID from another Channel returns 422.

`POST …/read` accepts `{ sequence }`, uses the same monotonic read operation as the browser, and
returns `{ seenThrough }`. Reading acknowledges completion but never resolves a request. `PUT` and
`DELETE …/bookmarks/:sequence` bookmark and unbookmark a message idempotently and return 204;
bookmarking a system or missing message returns 422.

`POST …/requests/:sequence/resolve` resolves an open request for the user without replying, as the
browser's resolve action does: it accepts `{ reason? }` or no body, records a `request_resolved`
system message, wakes the lead, and returns 204. A request that's already resolved, or a sequence
that names no open request, changes nothing and also returns 204.

### Management

Native clients manage Channels through the same operations as the browser's channel menu, member
editor, mention completion, and routine actions:

- `POST /api/v1/channels` creates a Channel from `{ name, purpose?, directory?, model,
  disabledTools? }` and starts its lead (201 with the Channel). `PATCH /api/v1/channels/:channelId`
  edits its name, purpose, lead model, group, or `disabledTools` and returns the Channel, and
  `DELETE` removes it (204).
- `disabledTools` names channel agent tools its lead and members don't get, such as
  `["set_routine", "delete_routine"]` for a Channel without routines. Names must come from
  `CHANNEL_DISABLEABLE_TOOLS`, every lead and member tool except `read_channel` and
  `finish_agent_turn`, or the request answers 400. `[]` turns them all back on, and a Channel
  without the field has every tool. A change reaches each agent on its next turn, which reconnects
  with the new tool set. With both routine tools off, the lead's instructions drop the routines
  guidance, and `read_channel` `detail: "full"` omits `routines` while the Channel has none.
- `POST …/members` creates a member from `{ name, role?, model? }` and starts its onboarding (201
  with the member). Its model is fixed when it's created, from the workspace default unless one is
  given, so changing the default never moves a member. `PATCH …/members/:agentId` changes its name,
  role, or model, and `DELETE` removes it (204). Both reach only members of the routed Channel; the
  intrinsic lead is never one. A member's provider never changes, so a model from another provider
  returns 422.
- `GET …/members/:agentId/models` returns `{ provider, models, defaultModel }` for the member's own
  provider, the choices the browser's member editor offers. `defaultModel` is null when no
  compatible workspace default is available.
- `POST …/routines/:routineId/run` wakes the lead with that routine now, and
  `DELETE …/routines/:routineId` removes it (204, or 404 when it is already gone).
- `POST …/agents/:agentId/retry` wakes the lead or a member of the routed Channel again after a
  failed wake or turn (204, or 404 when it isn't on that Channel's team). A wake that fails again
  answers 500 and keeps its `error` status.
- `POST /api/v1/channels/:channelId/reload` reloads the Channel's agents: every agent gets a fresh
  session under its own ID, picks up current configuration, and the Channel's push servers restart
  (204, or 404 for an unknown Channel). Everything the Channel holds is kept, and one
  `agents_reloaded` message appears on the detail stream. It answers 500 when some agent could not
  restart; that agent shows an `error` status and can be retried.
- `DELETE …/artifacts/:artifactId` removes a shared artifact (204, or 404 when it is not shared).
  Clients percent-encode the id, since it contains `/` and `:`, for example
  `machine%3A%2Ftmp%2Fnotes.md`.
- `GET /api/v1/models`, which Providers owns, returns `{ models, defaultModel }`, the provider
  catalog and normalized workspace default that the browser's model pickers offer.

### Peers

`POST /api/v1/channels/:channelId/lead-messages` accepts `{ from, channelName, server, content }`
from another server's lead and answers 204 once this Channel's lead has accepted the message, not
once it replies.

### Errors

These routes answer like every [`/api/v1` route](../workspace/AGENTS.md#ownership-and-extension).
Bodies cannot name the identities in their route. A path ID that names no Channel, member, routine,
or artifact returns 404, and the Channel stream sends `deleted` instead. Domain refusals such as a
taken mention return 422 with the same message the browser shows. A failure can follow a committed
change, so clients refresh authoritative state rather than automatically retrying writes.

## Client data

The route loads the catalog before subscribing to workspace events. Live events reduce into that
cache, a [`reducedQuery`](../../shared/query.ts), with the pure transitions in `model/catalog.ts`,
so a read in flight replays the events applied meanwhile over the snapshot it returns. Reconnects
refresh the complete catalog. Create and edit responses refresh it rather than replay potentially
older rows over live updates. Message and read cursors are not catalog versions.

`useChannels()` composes the catalog and Session activity into entries with a Channel, its agents
and their `isWorking` flags, and a derived `status`: waiting for a reply, unread completion, or
unread messages. The sidebar and app SDK share this hook and its caches. Descriptive agent status
belongs to the detail stream. `channelAttention(channel, isOpen)` owns which marks an open Channel
hides: a request stays while unresolved, and completion and unread messages clear. The sidebar and
palette both read it.

A visible pane subscribes to a `ChannelState` through one streamed Query: the first connection
supplies the snapshot, and later connections resume the cached revision. TanStack Query owns the
cached view, stream request, cancellation, and retries through `streamedQuery` with append
semantics. `stream.ts` adapts the public SSE endpoint into an async generator; each attempt reads
the latest cached revision, and unexpected EOF retries. A failed attempt records its error as the
cached view's `connectionError` until the next arrival, so the pane shows that it is reconnecting
rather than silently showing stale content; the server logs the cause and sends no detail.
Workspace deletion retires the detail query and removes closed panes.

`reduceChannelState` applies the complete public protocol: messages derive metadata and attention,
quiet events replace tasks, model, and read state, and `resumed` leaves the state unchanged. The
separately retained open requests follow individual replies and reactions even outside the message
window.

The browser's `ChannelQueryData` adds an arrival record to the state: a connection identity and the
unread boundary after its initial snapshot or post-replay `resumed` event. Replayed shared reads
therefore arrive before the browser captures that boundary, and paging, optimism, and later live
events cannot masquerade as arrival. A terminal deleted event leaves a null detail value.

The post mutation appends a pending message with its client-generated ID after the transcript,
leaving server cursors and attention alone, so the reducer takes only wire events. The committed
echo replaces that message and applies its authoritative position and metadata but keeps its
sender's local image URLs. A failed post removes its local copy unless the echo already replaced it.
History pages come from the public messages endpoint. The browser retries pages older than its
cached revision, merges already-materialized messages without replaying their events or advancing
the stream cursor, and pages through a target sequence to reveal a message, such as the pending
request or a bookmark.

`useChannel()` exposes the live state, its agents' presence, unread boundary, history paging, and
`postMessage` bound to that Channel. Posting supplies the message ID and invokes the shared
mutation; the composer owns only its draft and submission UI. The app SDK exports this same hook. A
visit defaults to `"active"`; visualizations use `mode: "passive"` to leave unread state untouched.

## Native push delivery

`server/push.ts` lazily publishes committed [request and completion](#attention-and-completion)
milestones; the three-second unread check runs only for subscribed topics. `channel:<id>` opens one
detail stream on first interest and closes it on last interest, retaining only metadata and roster
from its snapshot. A workspace listener publishes the catalog's waiting count after Channel upserts
and deletions, covering replies and removals without opening streams for every Channel. The same
listener republishes a topic from its retained state when a roster agent's Session activity changes,
and Push drops unchanged values. A followed topic does not resume from a cursor, so it stops
updating if its stream fails. Delivery belongs to [Push](../push/AGENTS.md). Channel payloads live
in `model/push.ts`, with four ChannelKit wire fixtures in `model/__fixtures__/push-*.apns`.

After the unread check, `model/notificationText.ts` builds alert text from the current Channel name,
the Mac's 400-grapheme plain-text request policy and attachment fallbacks, a request's action in
place of its body when it has one, completion task-count wording, the requester's handle, and a
request's suggested replies. Replies are non-body data, so
long labels can shorten the alert body. Deletion publishes an end through the normal 100ms debounce
and dismisses at its push timestamp. Completion and removed-task endings retain their content for
fifteen minutes.

## Presentation

`ChannelPane` takes a Channel ID and owns one cached `ChannelState` for its transcript, overview,
and composer, plus the presence `useChannel` derives for its agents. It does not read the workspace
catalog. `ChannelPaneContext` shares one roster, presence, and the composer actions inside the
pane. The roster exists from the first render, starting from the intrinsic lead, so the composer,
transcript, and overview never derive their own.

The workspace deduplicates Channel panes by Channel ID, and panes and apps share one Query stream.
`subscribed` detaches hidden views, and Query cancels when the last observer leaves; cached content
and mounted drafts remain. On return, replay catches up that cache and establishes the unread
boundary before read acknowledgement or initial unread scrolling. A reader joining an existing
observer captures the current shared read cursor. A deleted event ends the subscription and reaches
the pane's unavailable boundary.

The sidebar, overview, and command palette offer the same Channel commands from `commands.tsx`, and
open one create/edit form, which shows the directory read-only.

`/embed/channels` shows Channels alone for another app to frame as a sidebar or tab: the Channels
list, replaced by the open Channel's pager with a "Back to Channels" button, the way the mobile app
pushes a Channel onto its list. `?channel=<id>` holds the open Channel, so a reload keeps it, and a
deleted Channel returns to the list. Toy Box sends no framing restrictions, and the frame talks to
its own origin, so any page can frame it.

The composer shell and its intrinsic "To Lead" audience render during SSR; hydration starts the
subscription, and the first snapshot populates the tray and roster and enables input. It shares
Sessions' composer shell and native `ComposerInput`, and agent mentions stay plain `@handle` text,
so delivery sees what the user typed. The draft is the Workspace saved draft `channel:<id>`, so it
survives reloads and follows the user across clients; reply and mention actions edit it through the
draft's verbs. `agentCompletionSource.ts` owns the whole mention policy: everyone, the lead,
matching members by name, and an offer to create an unknown handle, whose acceptance creates the
member and resolves to its mention. Its trigger is the model's `AGENT_MENTION_TRIGGER`, built from
the mention grammar delivery uses, so the menu completes exactly what delivery wakes.
`AgentCompletionMenu` supplies avatars and opens a member's editor, which outlives the menu, through
the `CompletionMenu` it shares with Sessions.

`ChannelUserMessage` adds mentions, reactions, and timeline timestamps to the shared
[`UserMessage`](../../shared/messages/UserMessage.tsx); agent messages reuse the shared
[`CopyControl`](../../shared/messages/CopyControl.tsx). `ChannelReactions` takes a message and
shows its recorded and projected reactions, or nothing. A `file:` link in a message opens the shared
artifact it names, resolved by the model's `linkedArtifact`: a relative path against the channel's
directory, or without one the newest Session artifact at that path, and an absolute path by its
Session or machine file. Any other `file:` link shows its label as text, as every link does outside
the pane, such as in the sidebar's inbox card. Every agent reference, whether an author, reactor, task owner, or sharer, resolves through
`channelAgentIdentity`, so a removed agent presents one deleted identity everywhere.

- The transcript's rows come from `transcriptRows`, its pure presentation model: each user message
  stands alone, one agent's consecutive messages form a run, and matching system messages merge.
  Each message in a run carries its addressee, its body without the leading mentions that addressee
  names, its request state, whether it repeats the run's header, and whether it collapses: a message
  that addresses agents collapses unless it is a request without an action, whose body holds the ask. One
  optional divider precedes a row, labeling a new day, where unread messages begin, or both at once.
  `SystemMessageGroup` defines each kind's icon and presentation together; grouping and the durable
  message model stay separate.
  A pane-local view shows all messages or only the user's own, the agent messages that never
  collapse, and those the user bookmarked, so revealing a bookmark never changes the view. Rows form
  from the shown messages, so runs and dividers follow what the reader sees, and read state stays
  Channel-wide.
  `useTranscriptViewport` owns the virtualizer and where the reader looks: landing on the first
  unread row or the end, following the reader's own post, revealing a message on demand, and paging
  history. A revealed message is highlighted once the jump lands on it, and the reader's own
  scrolling, scroll-to-end, or next post cancels the jump. Paging continues while the first row, or an
  empty view, is in view, so a sparse view fetches pages instead of asking the server to filter.
  TanStack Virtual's mutable instance stays inside that hook, which the compiler skips.
  The unread divider comes from the read position on arrival and holds while it's read, so arrivals
  during reading are never marked. A flagged question is marked until a user message references it
  or a `request_resolved` closes it. That system line names the request by the truncated first
  plain-text line of its action, or else its body, which reveals the request when clicked; a request
  outside the loaded messages shows only its sequence. The activity row shows working agents; waiting shows in the
  overview, since a request already marks what the user needs to answer.
- Beside the composer's audience, each agent in an `error` status shows its name and error with a
  Retry button, until the agent next runs. The status lives in Worker metadata, so it survives a
  reload.
- The composer docks Sessions' [`ComposerTray`](../sessions/components/outputs/ComposerTray.tsx)
  for bookmarks and shared artifacts, newest first, plus the tasks and preview. URL previews show a
  sandboxed iframe on hover and open in a new tab. Screen previews show a passive live canvas and
  open or focus a Screen pane without opening a private agent Session or taking input control.
  Tray, overview, and historical preview messages share Workspace's preview presentation.
  While a request is pending, its `replies` and a Resolve button appear inside the question's
  bubble; tapping a reply posts its label directly with that request's sequence, and Resolve
  resolves it without one. A request with an `action` shows it instead in `RequestAction`, an amber
  container below the message and outside its collapse, holding the replies and Resolve; once
  resolved, it recedes to one muted line. The Channel's inbox offers the same replies and Resolve. An "Input needed" button beside the composer's audience previews each open request, its
  action first, and its attachments on hover and, on click, loads any older pages needed and
  scrolls to the question. Reply actions target their specific question.
- User and agent messages carry a bookmark toggle. While any bookmarks exist, a pill with their
  count leads the tray. Its list loads history through the oldest bookmark, and selecting one
  scrolls to its message the same way.
- The overview opens as a sheet or pins beside the transcript, which the workspace layout remembers.
  It shows the purpose, directory, and preview, then the team with its presence, the shared
  artifacts by when each was shared, the tasks, and any routines with their next run, prompt, and
  run and delete actions. Each artifact can be removed, and a waiting agent with a follow-up shows a
  bell and the minutes until it checks back, kept current by the clock that ages its tasks. Each
  section collapses independently, and its counts and task diff totals stay visible while collapsed.
  The Task list's count badge toggles an in-progress-only view, retaining and expanding every
  ancestor of an active task, and the Team members badge toggles working agents only. Filtering
  changes visibility only: count badges still describe their complete lists, and diff totals stay
  unfiltered.
- Both checklists share a task projection with stable identity and compact diff totals, with exact
  counts on hover and for assistive technology. The shared checklist owns filter visibility, the
  empty message its host supplies, and disclosure: a parent starts expanded only while a subtask at
  any depth is in progress, whatever its own status, and the rule reapplies when running work starts
  or stops beneath it. A running task shows `X / Y`, elapsed minutes over minutes until its
  check-in, then elapsed only once the check-in is consumed. Pending rows omit diff counts.
  Artifact references stay on their directly attributed tasks and never roll up, and open ordinary
  file panes without toggling the parent.
- Sidebar priority is waiting, unread completion, unread messages for the user, then live lead or
  member activity; open Channels suppress completion like unread, but never suppress an unresolved request.
- The collapsed sidebar's rail lists each Channel that is waiting, has an unread completion, or has
  a working agent, by its avatar with that mark, and opens it without expanding the sidebar.
- A Channel's inbox shows in `ChannelInbox`: its hover card on the sidebar row and the rail avatar
  (desktop only; touch only opens the Channel) and its tab in the Inbox pane. Each open request is a
  `RequestCard` with its replies and Resolve, or its action, as in the transcript, and the composer
  below posts to the lead; a typed message there answers the newest open request, unlike the pane,
  where a free-typed post answers none. Messages for the user follow; opening the inbox never reads the Channel, but clicking an unread
  message reads through it.

## Invariants

- SQLite is authoritative. The server and Push reduce with the model's reducer and never retain a
  second live Channel aggregate.
- Browser and native clients share one public protocol, the catalog and detail streams and the
  `/api/v1/channels` routes, and browser RPC is a thin entry point to the same operations.
- Private work never enters the Channel. Agent transcripts, tool logs, and read positions stay in
  Sessions and Worker metadata, and the transcript holds only what was deliberately published.
- Wakes are best effort. Mentions, follow-ups, wake commands, routines, check-ins, and lead messages
  use ordinary Session delivery, with no durable outbox.
- A group files the Channel in the user's lists. Pinned or archived, its `group` lives on the row
  and the catalog entry but not on `Channel`, so grouping moves no `updatedAt`, revision, or detail
  event, and an archived Channel works exactly as before. `disabledTools` is the same kind of
  catalog-only configuration: stored on the row and the catalog entry, never in the transcript.
- Agent IDs are unique across the server. An agent's ID is its Session ID, so clients join presence,
  rosters, and activity by ID alone.

## Code map

- `model/` is the isomorphic domain. `index.ts` owns the types, input schemas, audience policy, and
  public exports. `tasks.ts` owns task identity, outcome schemas, derived diff totals, tree edits,
  ownership release, and completion. `agent.ts` owns agent names, roles, avatars, the lead profile,
  mention handles, resolving a tool's agent reference, and the deleted identity an ID resolves to
  once its agent is removed. `worker.ts` projects Worker metadata into the lead, members, and
  roster. `reducer.ts` reduces the complete public snapshot and owns the metadata and roster
  transitions shared with the server. `catalog.ts` reduces the browser catalog over workspace
  events. `presence.ts` and `reactions.ts` derive how agents and reactions display. `push.ts` and
  `notificationText.ts` own push payloads and alert text.
- `server/` owns authority. `schema.ts` and `database.ts` own tables and transactions. `index.ts`
  composes the algebra for RPC, tools, and wakes, and each verb takes its Channel and actor as
  parameters. `functions.ts` is browser RPC ingress, and `stream.ts` composes public views and owns
  subscriptions over `eventLog.ts`, each Channel's bounded event log. `attachments.ts` owns the files
  messages attach and the avatar image. `peers.ts` lists the Channels on the owner's peer servers,
  creates one there, and delivers a lead's message to one once, through Workspace's peers. `pushServers.ts` owns
  [push server](#push-servers) connections and the lead's proxied tools. `tools.ts` owns agent-facing
  projections and the Session, lead, and member tool sets, and translates the calling Session into
  its Channel and actor. Relative paths resolve against the directory in each handler's `ToolContext`,
  the one its provider runs in. `agent.ts` composes each agent's execution and
  instructions. `wakeCommands.ts` owns the wake command processes this server runs. `push.ts`
  publishes push milestones and followed topics, and `startup.ts` clears finished working statuses,
  starts the wake interval and push, and recovers and stops wake commands.
- `routes/v1/`, at the feature root where the route convention discovers it, answers
  `/api/v1/channels` requests in place.
- `queries.ts`, `stream.ts`, `mutations.ts`, `cache.ts`, `useChannels.ts`, and `useChannel.ts` own
  client data: the catalog's `reducedQuery` and the streamed detail queries, the SSE adapter,
  mutations, workspace event routing and history paging, the catalog's entries with activity, and
  one open Channel's visibility and read lifecycle. `panes.tsx` contributes the Channel pane, and
  `commands.tsx` defines a Channel's commands.
- `components/pane/` holds the pane, composer, and shared pane context, with `transcript/` and
  `overview/` beneath it. `components/agents/` holds avatars, mention Markdown, the mention source
  and menu, the member editor, and working agents. `components/sidebar/` holds the Channels panel,
  the rail, `status.ts`'s label for each sidebar state, and the request preview. `components/`'s top
  level holds the create/edit dialog, `ChannelAvatar`, and the request's action container and reply
  buttons shared by the transcript and previews.
- Outside this folder, [Workers](../workers/AGENTS.md) owns agent identity and lifetime.
  [`sessionConfiguration.ts`](../../server/sessionConfiguration.ts) grants ordinary Sessions the
  Channel tools and resolves agent configuration, and
  [`managedSessions.ts`](../../server/managedSessions.ts) detaches a deleted agent's Session.
  [Workspace](../workspace/AGENTS.md) places the pane and sidebar panel and synchronizes
  `channel.*` events.
