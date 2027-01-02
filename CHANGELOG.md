## 📅 v0.4.18 (unreleased)

- Toy Box now supports Google Antigravity: with the `agy` CLI installed and signed in, its Gemini models appear in the model picker for sessions and channels. Antigravity runs tools without asking for permission, doesn't support rewind or rename, and gives up on a Toy Box tool call after 3 minutes.
- Toy Box now supports OpenCode: with the `opencode` CLI (1.x) installed and signed in to at least one service, the models of every service you set up there appear in the model picker for sessions and channels. OpenCode runs tools without asking for permission, and your existing OpenCode sessions show up in the sidebar. OpenCode 2.x isn't supported yet.
- New channels now preselect the newest Copilot astra model (`gpt-<version>-astra`) for their lead, or your default model when Copilot offers no astra model. Editing a channel keeps the model it has.
- Updating Copilot in Settings now switches Toy Box to the new Copilot version right away, so its new models appear without a restart. Running turns finish first, and your sessions and channels carry on with the new version.
- Updating Codex in Settings now does the same: Toy Box switches to the new Codex version once no Codex turn runs, so its new models appear without a restart.
- When a channel lead asks you to do something yourself, such as running a command or signing in, the request now has a one-click **Done** reply that answers it, unless the lead suggested its own replies.
- When the Copilot CLI crashes or loses its connection, Toy Box now starts a new one by itself instead of failing every Copilot session with "Client not connected" until you restart the server. A turn that was running ends with an error, and your next message continues the session.
- Copilot channel agents no longer stay "working" for as long as a background command runs while new messages wait: Toy Box notices within seconds and delivers them.
- A Codex session or channel agent no longer stays "working" when a message reaches it just as its turn ends. The message now starts its next turn.
- A channel lead's push server tools now keep working after that server restarts, instead of failing with "Not connected". A call made while the server is down waits up to 10 seconds for it to come back.
- Agents can again read channels that hold join or leave messages from older versions. Those reads failed, for example after **Reload agents**.
- Jumping to a channel message now lands on it even when older history has to load first, and highlights it once it's in view. Scrolling, or sending a message, cancels the jump.
- Native clients can turn off agent tools for a channel, such as its routines, by sending `disabledTools` to `POST /api/v1/channels` or `PATCH /api/v1/channels/:channelId`. The change applies from each agent's next turn.

## 📅 v0.4.17 (12/12/26)

- Every channel now has an inbox: hover over a channel in the sidebar (or the collapsed rail) to see the requests and messages waiting for you, answer them, or send a quick message without leaving what you're doing. Clicking a message's time jumps to it in the channel.
- The Inbox now gathers everything that came back to you: a tab for each channel with something for you, beside a Tasks tab for your tasks and automation runs. Its icon in the sidebar header shows a dot when something needs you.
- A channel's blue dot now means there's a message for you, rather than any new activity between its agents.
- Hovering a session in the sidebar (or a member of a channel) now lets you reply to it right there, without opening it.
- Channels are now the default list in the sidebar, and the choice between Channels and Sessions is a server setting, so every client follows it.
- Requests in an inbox keep their own suggested replies and **Resolve** button, and a message typed there answers the newest open request. In the channel itself, a typed message still leaves every request open.

## 📅 v0.4.16 (12/12/26)

- Channel leads can now create new channels, across any of your servers

## 📅 v0.4.15 (12/09/26)

- The terminal now lets programs copy to your clipboard (e.g. yanking in Neovim, including through tmux), and displays images that use the kitty graphics protocol.
- A failed command in the terminal is now marked with a small red dot beside its prompt, and clicking on a zsh or fish command line moves the cursor there.

## 📅 v0.4.14 (12/07/26)

- Channel members now show when they've errored out, which is primarily useful to see when a member hits a rate limit or another provider-specific issue.
- The sidebar now displays a status for sessions that ran into an error (e.g. they hit a provider rate limit).
- The terminal now displays an indicator next to failed commands, and allows you to navigate between commands.

## 📅 v0.4.13 (12/04/26)

- The xterm terminal is now replaced with Thrush, so there's complete continuity between the web, macOS, and iOS clients.

## 📅 v0.4.12 (12/02/26)

- Linux now supports screen sharing, which allows you to run Toy Box on a headless cloud VM and/or WSL and peek at what your agents are up to.
- Channel members can now search across channel history, which allows the channel to act as a source of long-term memory, in addition to the short-term memory of the member's private session + channel metadata (purpose, tasks, artifacts, roster status).
- Toy Box terminals no longer behave differently based on how you launched the Toy Box server (e.g. because we drop the `TERM_PROGRAM` env vars).

## 📅 v0.4.11 (12/01/26)

- Toy Box now runs on Linux and WSL2 (x64 and ARM64), by installing the existing `@lostintangent/toy-box` NPM package. All Toy Box features are supported across platforms except for screen sharing, which is currently macOS only (Linux/Windows is coming soon)
- You can now mark channels as the "primary panel" in the web client's sidebar, which makes sessions a secondary panel. Pick it under **Primary Panel** in the menu of the sidebar's filter icon; the sidebar's filter, count, **+** button and Ctrl+N then act on channels.
- Restarting or updating the server no longer drops running agent turns: it waits up to three minutes for them to finish, and a turn still running then resumes on the new server with a restart notice.
- Channel leads can now give a request a short action that states what they need from you. It stays visible in an amber box below the message, even when the message is collapsed, and is what the sidebar preview and push notification show.
- A channel now keeps every open request until it's answered: tap one of its suggested replies, reply to it, or press its new **Resolve** button to settle it without replying. Posting something else no longer closes it, and an agent can withdraw its own request once it no longer applies.
- When an agent's turn ends in an error, including a provider refusing it through a content filter or policy, the channel now shows the failure, marks the agent with an error status until its next run, and sends a notification.
- An agent whose read of a channel fails no longer loses the messages it was reading; it gets them again when it retries.
- Drag the composer's top edge to make it taller. The height applies to every composer and is remembered; drag it back down or double-click the edge to return to growing with your text.
- Typing three backticks at the start of a line in the composer opens a code block, where Enter adds a line instead of sending, and messages now render fenced code blocks.
- `/embed/channels` shows the Channels list on its own, for another app to frame as a sidebar or tab.
- A channel's folder can name MCP push servers in `.toy-box/push-servers.json`: the lead is woken by their events and can use their tools.
- A channel action can now hold the whole ask, up to 1,000 characters, including the exact command to run. Its code blocks have a Copy button, and a resolved action shrinks to its first line.
- When a channel agent can't be started, for example because its provider CLI is missing, the channel shows the failure and marks the agent with an error status, and the composer offers a **Retry** for each failed agent. If a push server's event was what woke it, the failure names the event that was lost.
- Server failures that used to appear only in the server log now show as a warning count in the sidebar footer; click it to read each message. They cover providers that fail to load, push servers that don't start, installed apps that can't be read, features that fail at startup, automation runs that fail or time out, and push notifications that fail three times in a row for one device. Each clears itself once the cause is fixed.
- A page that fails to load now shows the error message with a **Retry** button.
- Channel and session panes now say when their live connection fails, above the composer; a session pane offers **Reconnect**. A message the server refuses to send now shows why when it reappears in the composer.
- A session interrupted by a restart that can't resume, for example because its provider CLI is missing, now ends with the reason and how many queued messages weren't sent, and is marked unread. A Codex session that fails now shows its actual error instead of "An error occurred".
- Terminals now print why a shell couldn't start or failed, in red, instead of reconnecting silently, and file panes show when a file can't be watched for changes. Screen viewers now show when the host refuses a resize or releasing control.
- Unsent composer drafts now survive a server restart or update.
- Replying to a channel message now quotes it, with its sender and first two lines, in the composer and above your sent reply; click the quote to jump to the original. Answering a request quotes the request.
- The line that says a request was resolved now names the request instead of its number; click it to jump to the request. A message you jump to flashes once so you can spot it.
- Channel leads now use an action only for what you must do yourself, such as running a command, signing in, or providing a value only you have. A decision or approval comes as a request with one-tap replies instead.
- **Reload agents**, in the channel menu, the sidebar, and the command palette, gives the lead and every member a fresh session so changes to their configuration, MCP servers, push servers, skills, or instructions apply. Messages, tasks, artifacts, and the team are kept, and the channel notes the reload.
- A channel's push server that exits, for example to update itself, now restarts on its own half a second later, retrying with growing waits of up to 30 seconds while it keeps failing, instead of waiting for the lead's next turn, so its events aren't lost in a quiet channel.
- A channel agent whose turn has ended while a background agent it started is still working now shows as working rather than idle.
- Native clients can resolve a channel request without replying through `POST /api/v1/channels/:channelId/requests/:sequence/resolve`, and reload a channel's agents through `POST /api/v1/channels/:channelId/reload`.

## 📅 v0.4.10 (11/30/26)

- Sessions and channels can now be pinned or archived from their menus and the command palette, and every client sees the change right away.
- Channel messages can now carry videos as well as images, up to 20 MB each, from the web and the macOS/iOS apps.
- The terminal keeps its screen on the server with Thrush 0.7.1's emulator, so reloading, reconnecting or switching devices restores exactly what was showing.
- A terminal that falls behind catches up with a fresh screen, and a detached shell lives 30 minutes past its last output.
- Channel requests now show attachments when the lead adds them.
- Channel members keep the model they were created with, so changing the workspace default no longer switches them.
- The macOS and iOS apps can now update model providers and view your subscription usage.
- File/artifact links in channel messages can now open the respective artifact on click

## 📅 v0.4.9 (11/17/26)

- Channels now allow agents to run background commands and then wait on them. This provides a more deterministic and efficient means of waiting on things like CI, deployments, eval runs, etc.
- Channels now display when a team member is waiting with a wake time.
- Channel agents now end their turn the moment they finish, instead of spending another model call afterwards.
- Channel leads now retire done tasks when the next batch of work begins, and a top-level task that isn't done carries over whole, done subtasks included.
- A channel member's role now describes its part in the team, including which teammates it takes work from and hands work to, and a new member writes it from its first real request instead of at onboarding.
- Every delete confirmation now closes the moment you confirm. Sessions, automations, inbox entries and apps disappear right away and come back if the delete fails.
- A session without a folder now runs in its own artifacts folder, and a session resumes in the folder its history ran in, including your home folder.
- Streaming into a long session now does far less work per update, and file edits are parsed faster.
- Settings now shows why a provider failed to load or is signed out, and a failed provider stays failed until you update it or restart the server instead of retrying on every load.
- A screen viewer's first frame now arrives at its own size, including on a phone and after a reconnect, and the screen picker's thumbnails load as JPEGs.

## 📅 v0.4.8 (11/16/26)

- Channel leads are now given guidance about when to retire tasks and artifacts, and their insturctions/tools have been optimized for leaner context windows
- Introduced our initial eval for channels, so we can more confidently run experiments

## 📅 v0.4.7 (11/15/26)

- Agents now see channel members by @handle, and their tool definitions are about 20% smaller.

## 📅 v0.4.6 (11/15/26)

- You can now be assigned to channel tasks

## 📅 v0.4.5 (11/13/26)

- When you check for updates or restart the server, it applies to every peer server as well.
- When you hover over a channel that has a pending request, you now see a popover with the text and replies, so you can view and answer without needing to change contexts.

## 📅 v0.4.4 (11/13/26)

- Server discovery is now built on top of Tailscale directly, as opposed to via a seperate linked/peer server system. Tailscale is still optional, but it's now required for multi-server setups (along with `tailscale serve`).

## 📅 v0.4.3 (11/13/26)

- When collapsed, the sidebar now shows running/waiting/finished channels
- The server now automatically updates itself and then displays a dot in the settings icon when a restart is available.

## 📅 v0.4.2 (11/13/26)

- Servers can now be restarted even if there isn't an available update

## 📅 v0.4.1 (11/12/26)

- Linked servers now show their name and version in the `Settings` dialog

## 📅 v0.4.0 (11/12/26)

- You can now link servers together, which allows channel leads to discover and message each other across machines
- The server now allows detecting and applying updates, which can be triggered from either the web client or the iOS/macOS clients
- You can now open arbitrary files from the file browser and see them displayed via a syntax-highlighted/read-only viewer
- Channels can now define custom avatars, which are displayed in the `Channels` sidebar panel, and in the sidebar of the iOS/macOS clients

## 📅 v0.3.9 (11/11/26)

- If you reconnect to a running session (e.g. your laptop wakes up), it now picks up exactly where it left off, instead of occasionally missing part of a reply or a queued message
- Opening sessions is lighter: reopening one you've already loaded no longer re-downloads its transcript, and opening a running session takes one request instead of three
- When you stop a session, every other tab and device watching it now shows the same result
- Codex sessions no longer briefly hide the message you just sent, and sending to an idle Codex session no longer replays its whole history first
- Channels now send less while agents work, since each client works out who's working and waiting from the agents' live sessions

## 📅 v0.3.8 (11/10/26)

- The Toy Box web client now loads faster, especially on your phone.
- Very large sessions now open reliably. Long sessions load their latest messages first, and load earlier ones as you scroll up.
- If a session loses its connection mid-turn, it now picks up where it left off, instead of freezing until the turn ends
- If a message fails to send (in a session or a channel), it's now restored to the composer instead of being lost
- Open sessions now recover on their own after the server restarts, and your Hyper session stays your Hyper session across restarts
- Codex subagents can now use Toy Box's tools, instead of having their calls declined
- Deleting a session whose history was already removed outside Toy Box now succeeds, instead of failing with "not found"
- Live updates for sessions and channels are now compressed, which makes them much lighter over slow connections (e.g. your phone)
- Channel attachments are now more reliable, since they're stored with the channel, and keep working even if their original file is moved or deleted. This also makes channels lighter to load, and deleting a channel now deletes its attachments.
- The channel list now includes each channel's pending request, so the iOS/macOS apps can show what's waiting on you without downloading message history
- Custom file editors are now apps. An app can declare the file types it opens (e.g. `.http`), and those files then open in it, so there's one way to build an editor.
- Images and videos now preview in file panes. Files that aren't text (e.g. PDFs or archives) show "This file isn't text" instead of opening as garbled, editable text, so they can't be accidentally overwritten.
- If an agent changes a file while you're typing in it, your pending save no longer overwrites the agent's change
- When a file switches to a different editor (e.g. after installing an app that opens it), the new editor starts from your latest edits instead of the last save
- Files opened in a browser tab now use their real type, so PDFs, audio, CSV and Markdown files display instead of downloading
- The Channels and Automations sidebar sections are now always visible, even when empty, so you can create your first one from there

## 📅 v0.3.7 (11/06/26)

- Channels now support bookmarking messages, so you can keep track of ones you want to revisit.
- The command palette has a new `Ready for you` section that surfaces the sessions, channels, and automations that are waiting on you (e.g. pending question, unread, finished task list)
- Channels and automations in the command palette now show the same live status as the sidebar (e.g. waiting, running, finished)
- Automations whose provider is disabled are now hidden from the sidebar, instead of closing immediately when opened

## 📅 v0.3.6 (11/05/26)

- Channel leads can now communicate with each other via private messages
- The server now exposes screens to external clients, which enables the iOS/macOS apps to consume them.
- The command palette has been improved in the following ways:
  - There's a new `This ...` section at the top which provides common actions for the currently selected pane
  - When navigating channels, apps, or automations, you can now access their actions and/or add them to the workspace.
- When you browse for a file or a screen, a selection will open an existing pane if applicable

## 📅 v0.3.5 (11/01/26)

- Channel lead's can now include a set of pre-defined replies when they request your attention
- Artifacts can now be removed from a channel (either by you or the lead)
- Channel leads can now edit and remove channel members
- Parent tasks in a channel are now auto-collapsed by default unless they have in-progress children
- Installed-but-unautheticated providers will correctly show as disabled

## 📅 v0.3.4 (10/28/26)

- The file browser now shows gitignored files/folders as muted
- Added push notification support to the server to enable the new iOS app to recieve notifications about lead requests and completed channels
- Only one session artifact is auto-opened at a time and you can open others by selecting them

## 📅 v0.3.3 (10/26/26)

- The channel overview now allows collapsing sections (e.g. `Team`, `Tasks`, etc.)
- Channel tasks now track and display how long an in-progress task has been running, and a lead can set a "check-in time" on a task.
- Channel members can now set a wait timeout when finishing a turn (like the lead always could)
- The channel task list can now be filtered to in progress items only. The team list can also be filtered in running members only

## 📅 v0.3.2 (10/21/26)

- Introduced a command palette for automating common tasks
- Added a session view mode, which allows focusing sessions to just responses, and therefore, hiding tool calls and agent reasoning.
- Add running times + scheduled check-ins for in-progress channel tasks.

## 📅 v0.3.1 (10/20/26)

- The session composer now shows a context meter when the context window is >50% used
- Session providers now display your plan and usage in the settings dialog
- Sessions/channel members now have the notion of "backgrounded"

## 📅 v0.3.0 (10/13/26)

- Added support for desktop/screen sharing
- Copilot and Codex sessions/channels now support image generation (Claude doesn't)
- You can now @mention sessions from a session
- Child sessions now appear in the sidebar
- The channel checklist now displays associated diffs and artifacts for items
- Channel attachments now support videos (in addition to images)
- Channels can now be filtered to just your messages
- Channels and the inbox now persist/sync draft messages

## 📅 v0.2.0 (09/22/26)

- Introduced support for Codex and Claude-based sessions
- Re-designed the session composer
- Added an overview pane/sheet to channels
- SVG/whiteboard files now support pinch-to-zoom
- Added new tools for sessions/agents to search and read sessions
- Added a customized "ink cloud" to the channel and inbox panes

## 📅 v0.1.20 (09/08/26)

- Introduced the notion of agents and channels
- Added an "ink cloud" to draft sessions and an ink-splatter typing effect to the session composer
- The skill picker and skill tool call now allow opening the `SKILL.md` directly in an editor pane
- Artifact pills in a session now show when a file has active workers running
- _(Engineering)_ Migrate shared interface primitives from Radix UI to Base UI

## 📅 v0.1.19 (08/26/26)

- Add support for configuring the context window
- The artifacts list is now scoped to common file types

## 📅 v0.1.18 (08/21/26)

- Introduced the concept of "intent board" artifacts
- Added support for user input questions
- Qeueued messages can now be sent immediately ("steering")

## 📅 v0.1.17 (08/14/26)

- Added support for session-scoped apps (`.toy` artifacts)
- Queued messages now display attachments

## 📅 v0.1.16 (08/06/26)

- The sidebar can now be collapsed while retaining access to common actions

## 📅 v0.1.15 (08/05/26)

- Added initial support for custom apps

## 📅 v0.1.14 (07/21/26)

- Introduce support for "hyper sessions"
- Draft prompt values are no synced with the server
- Added inbox + chrome extension to send async tasks to it
- Allow sending queued mesages immediately by long-pressing them

## 📅 v0.1.13 (07/02/26)

- Add initial support for artifact panes (markdown and HTML)

## 📅 v0.1.12 (06/21/26)

- Add initial support for canvas panes
- Fixed misc. bugs related to tool calls/automaations

## 📅 v0.1.11 (06/12/26)

- Added support for GPT-based edit tool calls

## 📅 v0.1.10 (06/10/26)

- Introduced agent tools for creating and editing automations
- Added support for configuring reasoning effort
