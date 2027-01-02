Toy Box is a full-stack binary built on the Bun runtime. It uses installed Codex, GitHub Copilot, Claude Code, Google Antigravity, and OpenCode CLIs through a shared Providers feature, TanStack Start and Nitro for the SSR web, RPC, SSE, and WebSocket server, React and TanStack Router/Query/Store for the client, and Tailwind and Base UI for its design system.

This file applies our [Coding Agent Culture](https://gist.github.com/lostintangent/fe01cdf38ff1a370fcb08711a698ecfa) to Toy Box and wins where they differ. Read the culture first: it says how we work and what an instructions file is for, and this file holds only what is specific to Toy Box.

## Architecture

Toy Box's central unit of work is a session that runs on the server and outlives any browser connection. A client can create one with its first prompt, attach to work already running, reconnect from a cursor, or reopen an idle session from history. Multiple clients can observe and control the same session; disconnecting ends only that client's observation.

A public session ID ties together provider history, at most one live runtime, Toy Box metadata and owned resources, and shared client status. A session without a provider is a draft until its first message, and an imported native session uses a provider-prefixed ID. An artifact-first session treats its file as both its preferred pane and the agent's initial subject.

Native provider activity is translated into canonical `SessionEvent`s. One pure reducer builds the same session state for the live server runtime, persisted-history replay, and browser clients, so a transcript agrees whether it is watched live, reconnected, or opened after completion. Active sessions take their truth from the in-memory runtime; idle sessions are reconstructed from durable provider history, with snapshots serving only as a cache.

Automations, Inbox, Hyper, and Workers govern managed-session lifecycles while reusing that same runtime rather than defining alternate execution models. Files open as live, editable editor surfaces that can notify their owning session. Ordered state that a client reduces, such as a session transcript or a channel conversation, travels through a replayable stream per resource. Every other change is an at-most-once hint on one shared update stream per tab, including file changes, and missed hints are recovered from authoritative snapshots or query refetches. That stream is also the tab's connection: server resources a tab holds, such as file watches, attach to it and end with it.

Toy Box currently assumes one trusted, coordinating server process for one owner; it does not provide an authentication boundary or horizontal coordination. Provider history, SQLite metadata (composer drafts included), worktrees, and artifact files survive restarts; active execution, replay buffers, workspace coordination, and terminal PTYs do not. A restart drains first, so running turns finish or, past a bound, are recorded in SQLite and resumed on the next boot.

### Feature conventions

A feature contributes to the app by putting the right file in the right place; composition roots discover it, so adding a capability registers nothing elsewhere. Each contribution is keyed by its feature's folder name.

| To                                | A feature adds                                                 | Discovered by                                      |
| --------------------------------- | -------------------------------------------------------------- | -------------------------------------------------- |
| Own tables                        | `server/schema.ts`, default-exporting append-only SQL versions | `src/server/database.ts`                           |
| Run at boot                       | `server/startup.ts`                                            | `src/server/plugins/startup.ts`                    |
| Bundle agent skills               | `server/skills/**`                                             | `src/server/plugins/startup.ts`                    |
| Serve `/socket?service=<feature>` | `server/websocket.ts`, default-exporting a `SocketService`     | `src/server/socket.ts`                             |
| Serve HTTP under `/api`           | `routes/`                                                      | `src/features/workspace/routes.ts`                 |
| Publish workspace events          | a `WorkspaceEvents` augmentation in its model                  | TypeScript declaration merging                     |
| Preload and sync client caches    | a default `WorkspaceCache` export from `cache.ts`              | `src/features/workspace/sync.ts`                   |
| Show content in workspace panes   | a `WorkspacePanes` augmentation in its model, and `panes.tsx`  | `src/features/workspace/components/panes/kinds.ts` |

Features broadcast workspace events, and sync applies them to every workspace cache. A feature's cache stays private: anything that applies a workspace event on the client, whether live, optimistic, or confirmed, calls `applyWorkspaceEvent`. Discovery uses `import.meta.glob`, which Vite expands when it builds or serves the app, and Bun expands wherever it loads source outside Vite, including `bun test`. Product decisions stay explicit: which agent tools each session type receives, managed-session ownership, and where a feature appears in the shell's sidebar and commands.

### Subsystem guides

Read them in order for a first pass, or start with the one that owns your change.

- [`src/features/sessions/AGENTS.md`](src/features/sessions/AGENTS.md): the foundational session model, runtime, registry, SDK projection, browser lifecycle, and presentation
- [`src/features/providers/AGENTS.md`](src/features/providers/AGENTS.md): the native provider contract, catalogs, Copilot, Codex, Claude, and Antigravity implementations, and history projection
- [`src/features/channels/AGENTS.md`](src/features/channels/AGENTS.md): durable shared message buses, membership cursors, delivery policy, artifacts, and channel presentation
- [`src/features/push/AGENTS.md`](src/features/push/AGENTS.md): install registrations, opaque topic subscriptions, lazy publication, and APNs delivery
- [`src/features/workspace/AGENTS.md`](src/features/workspace/AGENTS.md): TanStack application composition, the shared update plane, the server resource, pane identity, and layout
- [`src/features/automations/AGENTS.md`](src/features/automations/AGENTS.md): dependable recurring work by scheduling ordinary managed sessions
- [`src/features/inbox/AGENTS.md`](src/features/inbox/AGENTS.md): durable background results presented through ordinary managed sessions
- [`src/features/workers/AGENTS.md`](src/features/workers/AGENTS.md): owner-scoped background work supervised as ordinary managed sessions
- [`src/features/apps/AGENTS.md`](src/features/apps/AGENTS.md): session artifact apps, installed definitions and instances, shared compilation, and the public app capability boundary
- [`src/features/briefs/AGENTS.md`](src/features/briefs/AGENTS.md): strict brief documents, derived specs and plans, editing transitions, presentation, and agent workflows
- [`src/features/whiteboard/AGENTS.md`](src/features/whiteboard/AGENTS.md): host-neutral native SVG documents, transient whiteboard state, gestures, history, and presentation
- [`src/features/files/AGENTS.md`](src/features/files/AGENTS.md): browsable workspace files presented as live, bidirectionally editable surfaces
- [`src/features/terminal/AGENTS.md`](src/features/terminal/AGENTS.md): reconnectable PTYs that replay their screen and scrollback
- [`src/features/screens/AGENTS.md`](src/features/screens/AGENTS.md): native window capture, shared preview references, remote input handoff, and remoting benchmarks
- [`src/cli/AGENTS.md`](src/cli/AGENTS.md): one installable binary that assembles the browser app and Nitro server
- [`browser/AGENTS.md`](browser/AGENTS.md): the browser extension that sends a page and instructions to the Inbox
- [`tests/AGENTS.md`](tests/AGENTS.md): live runtime and historical replay behavior locked against real SDK fixtures

## Writing Great Code

Great code pursues simplicity by placing a rich domain model at the center, decomposing it into clear responsibilities, and applying functional principles to express its behavior directly. Architecture, state, control flow, boundaries, and tests should follow from real requirements and preserve the product experience with as little machinery as possible.

- Domain coherence
  - Define the smallest coherent ontology of concepts and relationships, then use that vocabulary consistently across every subsystem and layer. These become the system's nouns; scrutinize every addition.
  - Express operations over those values as domain verbs (the subsystem's algebra). A subsystem's public surface should expose capabilities rather than incidental types or implementation steps, so consumers and peers ask it for what they mean instead of reaching into its storage or mechanics.
  - Smallest never means less meaning. Each subsystem, a feature folder or a top-level folder like `src/server`, has internal nouns and verbs, which should be as few as possible, and a contract with other subsystems, which plays the role server functions play between server and client and the HTTP API plays for external clients. Keep that contract semantic: never shrink the count by having consumers reach past it into storage or mechanics, and add a noun or verb when the contract needs one.
  - Use that model to make valid states, transitions, true dependencies, expected side effects, and ownership explicit. Prefer one source of truth and representations that exclude invalid combinations when practical.
- Semantic decomposition
  - Decompose the domain into subsystems with independently nameable roles, ownership, and contracts. Each subsystem should expose a coherent capability rather than mirror implementation mechanics.
  - Within each subsystem, give every module and component one semantic responsibility. Create or extract one when it gives a capability a clear owner, removes real repetition, or clarifies composition; inline wrappers that only add indirection inside a subsystem.
  - Grow the system by extension. Before building a capability, look for an existing one in the owning feature, shared modules and components, sibling features, the installed libraries, and the platform, and extend what fits instead of building a parallel version.
  - Within each file, optimize for linear top-to-bottom reading. Establish its role, domain concepts, and common control flow before supporting mechanics and edge cases; comment only to explain a non-obvious role or invariant.
- Functional architecture
  - Within each boundary, implement domain behavior as a pure, referentially transparent core over immutable values, with explicit inputs, outputs, and transitions.
  - Isolate unavoidable effects, including UI animation, persistence, timers, and external communication, at the owning component or module boundary, with explicit lifetimes and failure behavior.
  - Compose subsystems through narrow contracts. Keep policy and orchestration with their owning layer, and share only genuinely generic mechanics.
- Verifiable contracts
  - Encode domain invariants and policy in executable tests. Verify observable behavior, valid transitions, lifecycle outcomes, and boundary guarantees rather than private implementation details or duplicated logic.
  - Concentrate exhaustive coverage around foundational state machines, reducers, policies, codecs, and boundaries where one defect propagates widely. Test leaf consumers when they own distinct behavior, lifecycle, or integration risk.
  - Keep tests deterministic and readable as specifications: order common behavior before edge cases, prove one contract per test, and introduce narrow seams or protocol-faithful fakes only when needed.
- Performance
  - Never regress hot paths. Streams, RPC calls, and cache updates stay at least as fast and lean as they are: no extra round trips, refetches, broadcasts, or re-renders, and no unmeasured entry bundle growth.

For model examples, see [`src/features/providers/server/copilot/projector.ts`](src/features/providers/server/copilot/projector.ts) and [`src/features/providers/server/copilot/projector.test.ts`](src/features/providers/server/copilot/projector.test.ts).

## Definition of Done

Run `bun run check` (format, lint, and typecheck) and `bun run test`, and fix what they report.

`bun run test` loads each test file's modules afresh but shares one global per worker (`--isolate=modules`), so a test that changes a global restores it. It starts the slowest files first from the committed `tests/timings.json`; when you add a slow test file or the suite's tail grows, refresh it with `bun run test:timings` and commit the result. Stale timings only cost balance, never correctness.

`bun run test`, which the deploy also runs, gives each test 30 seconds (`--timeout=30000`) rather than Bun's 5, because a machine busy with other builds can stretch a spawn or git call to seconds and fail a sound commit's deploy. A test that waits for a process, file watch, or server polls with `waitFor` or `WAIT_MS` from `src/shared/testFixtures.ts`, a 20-second deadline under that timeout, never a fixed number of attempts. A test that hangs still fails, only later.

Install dependencies with `sh .devcontainer/install.sh` wherever `MOTION_TOKEN` is unset, such as a Guild sandbox. Motion+ is a permanent local stub, so never ask for the token; a plain `bun install` there fails with a 401 from its private registry.

## Working As a Team

When several agents share this working tree, as in a Toy Box channel:

- Only the user commits and decides when to restart the server on port 3100. When they ask you to restart it, run `bun run restart` (optionally with a port) and end your turn; the restart drains the server, waiting up to three minutes for running turns, yours included, to finish. Turns still running then resume on the new server with a restart notice. The new server logs to `/tmp/toy-box-<port>.log`, and the previous server's log is kept as `/tmp/toy-box-<port>.log.1`. Leave git alone, and edit only your area's files that no one else is editing.
- 3100 serves the current release, not this working tree, so an edit here can't break it. 3100 follows `origin/main`: each commit or merge on `main`, and the `dev.toybox.sync` launch agent every 15 seconds (`bun scripts/sync.ts install` once; the agent reinstalls itself when a landed commit changes its plist), runs `scripts/sync.ts` in the background (logging to `/tmp/toy-box-deploy.log`), which pushes or fast-forwards `main` and deploys `origin/main`: it checks the commit out under `~/.toy-box-releases`, runs `bun run check` and `bun run test` there, and only if they pass, and a preflight shows the environment the server will inherit has HOME, a Bun that runs the release, and every provider CLI the running server can use (found as the server finds it: on PATH, or also in `~/.local/bin` for `agy` and `~/.opencode/bin` for `opencode`), makes it current and restarts 3100. It then smokes the new server (the page loads, each of those providers still lists models, no provider startup errors in `/tmp/toy-box-3100.log`); if that fails it restores the previous release, restarts it, and logs why with the commit to `/tmp/toy-box-deploy.log`. `TOY_BOX_DEPLOY_PORT=3101` with an isolated `TOY_BOX_RELEASES` and HOME exercises a deploy without touching 3100. Each deploy's steps, timings, and outcome go to `~/.toy-box-releases/deploys.jsonl`, and `bun run deploy:report` prints how long each commit on `origin/main` took to go live. A commit whose checks failed isn't rerun; it stays undeployed until a fix lands or `bun run deploy <sha>` retries it. When nothing listens on 3100 and no deploy or restart is under way, as after a reboot or after the app whose shell last restarted it quits, the agent starts 3100 itself. Dogfood working-tree changes on another port with an isolated HOME, such as `env -u COPILOT_HOME -u CODEX_HOME -u CLAUDE_CONFIG_DIR HOME=$(mktemp -d) bun --bun vite dev --port 3101`; the providers honour `COPILOT_HOME`, `CODEX_HOME` and `CLAUDE_CONFIG_DIR` over HOME, so unset them too or the server reads and writes the owner's real sessions. An isolated HOME has no signed-in provider, so prefix the command with `TOY_BOX_SCRIPTED_PROVIDER=1` to add the development-only Scripted provider, whose turns play each message as a script: `/tool read_channel {"detail":"full"}` calls that session tool, and other lines echo (see [Scripted provider](src/features/providers/AGENTS.md#scripted-provider)). Restarts and deploys drop the flag, so 3100 never lists it. 3100 listens only on `127.0.0.1`; other tailnet devices reach it through `tailscale serve --bg --https=<port> http://127.0.0.1:3100` (the owner uses 3443) at `https://<machine>.<tailnet>.ts.net:<port>/`, not through a direct bind on the Tailscale address, which the macOS Tailscale app doesn't deliver connections to.
- **Fast lane.** A change that stays in your area, needs no plan, and doesn't remove or rename an export goes straight into the tree. It's reviewed after it lands.
- **Full lane.** Everything else is planned in the channel and cleared by a design review and each affected owner before it lands. A change that overlaps another, removes or renames an export, or could break the server is built in a scratch copy, measured there with `bun run domain diff <shared tree>`, applied in one write, and dogfooded on an isolated HOME. A change to process state lands with a 3100 restart.
- Stay focused. Diagnose a bug found along the way and log it in the channel's findings artifact instead of fixing it, unless the change can't ship without it.
- Report evidence, not claims: `bun run domain diff` for the change's size, contracts (subsystem contracts included), nouns, and verbs, plus before-and-after request and event counts for a hot path it touches and the entry bundle size when client definitions change.
- Run the tests for the features you touched instead of the full suite. Before committing, the coordinator runs the full suite and reads the whole diff once.

<!-- aitools:policies:begin -->

## Policies

Generated from the aitools policies for toybox (server @ 322a080, instance @ 5c2ad9c, system @ 03d7778); change them there, not here. Every rule applies to every task unless it names a task type or label. When two rules conflict, the higher layer wins.

### Server (toybox)

- **Repo checks:** Run `bun run check` (format, lint, typecheck) and `bun run test` in your worktree and attach their output.
- **Toy Box repo:** Follow AGENTS.md, read the installed package's types or docs before using any library API, and stay inside the paths your task names.
- **Toy Box setup:** Install lockfile dependencies without asking; system-wide changes (Homebrew, global installs, Bun or Node version, sudo) need approval.
- **Toy Box dependency refresh** (label `dependencies`): Pick only versions published 14+ days ago, and show the lockfile installs from packagefeedproxy.microsoft.io/npm on a clean cache before submitting.
- **UI design mocks** (label `ui`): Before building, attach small offline HTML mocks to the mock step and request the owner's approval on it; build only what they approve.
- **Auto-accept low-risk tasks:** The server accepts a task when every rubric passed and the agent review approved, unless it is labelled ui.
- **Land and deliver:** The server merges it into main, fast-forwards the server's checkout and pushes main to GitHub, with no agent.

### Instance

- **Verification:** Tests guard against regressions but are not verification: exercise every change by hand, end to end as a user would, and make that easy to do.
- **Performance:** Value end-to-end speed of your own loop and of the product: notice what is slow, fix or report it, and delete or simplify tests that do not earn their time.
- **Responsibility:** You own the project you work in: make focused changes, delete superfluous and dead code, refactor when it pays, keep the design elegant, and never add slop.
- **The shape of a task:** A strong session plans few, linked build steps and builds a small plan itself; a session whose offer fits the next group keeps it; fresh sessions verify and review.
- **Self-improvement:** Always look for ways to improve the process you work by, propose them, and generalise each lesson across projects instead of fixing it in one repo.
- **Parallelize:** Guard against blockers: split a task when that frees other work, and expand then contract when staying compatible would unblock other work or operations.
- **The loop:** Read the whole packet, plan, work in small verified steps, check every criterion yourself, propose a policy fix for any gap you hit, then submit.
- **Ask or proceed:** Make small choices yourself, raise significant reversible ones as non-blocking questions, and block only when a wrong guess is costly to undo.
- **Scope:** Do what the spec needs plus explained cleanups in the area you touch; split independent parts into subtasks and propose anything larger as a new task.
- **Submission:** Up to five summary bullets, evidence per criterion including what you exercised by hand end to end, every risk you know of, and any policy gap you hit.
- **Destructive ops:** Deleting data or history, writing outside your worktree (tool caches excepted), publishing, deploying, spending money or changing shared state need approval.
- **Secrets in aitools:** No secret goes into a task, attachment, policy card or hosted repository; a step that needs a credential is a step for a session on the user's machine.
- **Secrets:** Never write a secret into code, commits, notes, questions, evidence or logs; read it from the environment, and tell the human at once if you find one exposed.
- **Progress notes:** Write a note at each milestone and a decision note for each judgment call, so the latest note would serve as a handoff if your session died now.
- **When stuck:** After two failed approaches to the same obstacle, stop and ask if an answer would unblock you, or else release with a handoff saying exactly what failed.
- **Merge to live:** A commit on main should be the deployed build within 20 minutes; a failing or slow deploy check is a P1 to fix, not to wait out.
- **Where work runs:** Require `capabilities: local` only for work that needs the owner's machine (credentials, Azure, keychain, browser profile, checkout); all else, tests and builds above all, runs remote.
- **Testing** (feature and bug tasks): Every behaviour change ships with a test that fails without it; tests guard regressions and must earn their run time, but never replace exercising the change.
- **Failing gates:** Run command gates yourself before submitting, fix the cause when one fails, and never weaken a test, gate or check to make it pass.
- **Review standards:** Every changed line serves the task or is an explained cleanup where it touches, follows local conventions, handles errors, and leaves no slop or debug output.
- **Worktrees:** In your own git worktree on a branch named `<type>/T-<n>-<slug>`, recorded as artifacts before your first commit, and never on the default branch.
- **Commits:** One logical change per commit, an imperative subject under 72 characters, the reason in the body, and a `Task: T-<n>` trailer.
- **Docs** (feature and bug tasks): Update docs with the behaviour: document every user-facing command, flag, key, API or output you add or change, and delete any known-gap note it closes.
- **Writing docs** (label `docs`): Write for someone new to the project, lead with what it does and the command to run, verify every command and key you mention, and cut what does not help.
- **Dependencies:** Only when the standard library and existing dependencies cannot do it in reasonable code, after a question naming the package, licence, size and alternative.

### System

- **Asking the owner:** Ask with task_ask (or agent_report when you hold no task), never with the harness's own question tool and never by waiting at a prompt.
- **When a tool call is refused:** Do not wait or work around it; tell the tracker exactly what was refused and what you need (task_ask, or agent_report), then do what you can.
- **Working a task and handing it in:** Work your checklist in order, push ait/T-n to the hosted origin (with no hosted origin, record your worktree) and submit with evidence for every criterion.
- **One task at a time:** Hold one task at a time; when context is nearly used, write a handoff note, task_release with reason handoff, and stop claiming.

### Commands and paths the toybox cards name

- Set up a fresh worktree with `sh .devcontainer/install.sh` (seeds the vendored stub in `.devcontainer/motion-plus/`, then `bun install --frozen-lockfile`); no `MOTION_TOKEN` is needed.
- Run `bun fmt`, then `bun run check` and `bun run test`; attach `bun run domain diff` for a change to a shared tree or an export.
- `bun.lock` changes only when the task adds a dependency. A dependency refresh uses `bun update --minimum-release-age=1209600 <pkg>` and installs the final lockfile with `BUN_CONFIG_REGISTRY=https://packagefeedproxy.microsoft.io/npm/` and an empty `BUN_INSTALL_CACHE_DIR`.
- Never run `bun run restart` or anything on port 3100: that is the owner's own server.

<!-- aitools:policies:end -->
