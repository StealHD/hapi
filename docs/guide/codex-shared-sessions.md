---
description: "Share one Codex app-server between the official Codex terminal UI and HAPI web and native clients, including usage limits and attaching to desktop runtimes."
---

# Codex shared sessions

Codex **0.154.0 or newer**: the official terminal UI and HAPI Web / native
clients share one app-server. No local/remote ownership switch. Both can send
messages, approve tools and answer `request_user_input`. Codex versions with
`request_user_input_async` also expose their queued follow-up questions in HAPI.

```bash
hapi codex                          # launch an execution owned by this terminal
hapi resume <hapi-session-id>        # attach to a live execution on this machine
hapi codex resume <native-thread-id> # cold resume; rejects another live owner
hapi codex resume --last             # latest native thread in the current directory
```

The execution uses the launch's environment, authentication and `CODEX_HOME`.
Independent launches get independent app-servers, not a global agent
service. Reattaching uses the **same executable** as the running app-server, even if PATH
has since changed. A compatible runner is required when one is already running.
Update CLI, Runner and Hub together: the Hub must preserve shared pending input
on execution exit rather than applying the legacy session-end queue sweep.

## Experimental external desktop bridge (macOS)

An **owned** execution (`hapi codex`) and a bridge to a desktop app-server can
coexist. They are independent: the bridge uses the desktop daemon and cannot
stop it. Desktop sync is opt-in; starting HAPI or its Runner alone does not
discover or adopt desktop threads.

### Follow Codex on the phone (macOS, opt-in)

Use matching HAPI Hub, Web and CLI builds. The Mac needs to be awake, with the
Runner connected to the Hub and the same local Codex home and credentials as
ChatGPT. The app itself may be closed. Run these commands as the logged-in Mac
user. Keep your usual workspace root restrictions when starting the Runner.

```bash
hapi codex-desktop enable
hapi runner start
```

To approve or stop a turn that ChatGPT owns, quit ChatGPT normally once and
start it with the following command each time you want those controls.

```bash
hapi codex-desktop launch
```

The launcher leaves a running app alone. It supplies a per-launch CLI path,
keeps the app's stdio interface and passes startup and OAuth probes through to
the bundled CLI. The adapter starts the bundled app-server on a private Unix
socket. The Runner can subscribe to loaded chats on that socket. There is no
TCP listener, change to the application bundle or global login environment.
The adapter relies on the installed app's CLI override and protocol. Recheck
the connection after app updates. The older daemon setup below is separate.

| State when you open a chat | What happens when you send from the Web/PWA |
| --- | --- |
| ChatGPT is closed or the chat is unloaded | HAPI resumes that native ID on the Mac. Once the turn, queue and child work have settled it releases its writer. Open the same chat on the Mac to continue. |
| ChatGPT loaded the chat through the launcher | Both clients share the official server. You can approve, deny or stop a running turn from the phone. |
| An independent app or CLI owns the writer | The phone uses the native queue. Execution may wait for the owner. Use that owner for approvals and stop. |

### Answering a desktop follow-up from your phone

In the installed PWA, tap **Awaiting your answer** to open a pending question.
Tap it again to collapse it without losing your draft. For supported desktop
questions, choose an option, add a note if needed, and confirm before sending.
Questions from one turn can be reviewed together. You can still collapse a
single optional question when the Mac is unable to accept phone replies.

For a connected desktop session, the Runner sends the answer to the original
thread. When the Mac app holds that thread independently, the Runner appends
the structured answer to its native queue and requests a background wake.
Earlier messages run first. Only a matching native reply settles the card.
If delivery is uncertain, check the conversation before sending again.
The Runner records a digest before sending and can retry the wake up to twice
within the first minute, without adding another copy of the answer.

The background wake uses the private URL handler of ChatGPT for macOS
26.1209.41427 (40556) or 26.1212.21740 (41015) with the default Codex home. The Runner verifies the
running app, its process ancestry and the thread's writer file before invoking
it. Other builds and unverified owners retain the existing controls. Only
root-thread asynchronous questions are eligible. Blocking input and tool
approvals still require the connection that owns the request.

### Reopening a desktop conversation

The web client shows cached messages or requests the latest 20 rows while
checking the selected conversation. Scroll up for more history. A tool-only
page or a gap in the cache can trigger an additional request. You can read
while verification runs. Sending and approving stay disabled until it finishes.

Codex can append a subagent activity to a completed turn. The Runner accepts
that addition only if the thread, turn order and the previously sealed items
still match. On opening a view frozen by an older Runner, the original Mac
checks the root and saved child checkpoints. The Hub can then restore just
that view without duplicating the chat or clearing the native queue.

If the Mac is offline, reconnect the original Runner and reopen the chat.
A rollback, changed message or missing proof leaves the chat read-only.
Do not delete the checkpoint files to force recovery.

### Desktop controls

Opening history or the settings panel leaves the native thread in browse mode.
Selecting a setting can resume the same thread. HAPI waits for Codex to confirm
the change and, while the chat stays open in the foreground, holds the writer
through the first submitted turn. About 45 seconds after the foreground chat
stops renewing its lease, an idle writer can release. If an independent Mac
client holds the writer, change settings or stop the turn in that client.
Reconnect to edit permissions on an offline desktop session. If Codex reports
different permissions after a reconnect, select the desired permissions again
before sending the saved draft.

In the phone composer, an empty draft shows the stop button when a turn is running.
With a draft, use **More → Stop current turn** to keep the draft and attachments.
HAPI checks the current native turn and writer when you request an interrupt.
An independent writer conflict directs you to the Mac. The interrupt targets
one turn and leaves queued messages available for subsequent turns.

Wait for a mobile turn to finish before switching writers. New Web chats are created in the same Codex
home. If an acknowledgment is lost, inspect the queue and history before
resending. The local delivery record is keyed by the original message ID.

The Runner advertises this feature only when enabled. The Hub requests pages
of unarchived user chat metadata about every five seconds and reconciles the
whole list every five minutes. When the server omits the thread source, the
Runner checks the local Codex state index read-only for those IDs to exclude
automation runs. Titles, project paths, native IDs, timestamps
and a hash of the local Codex home go to the Hub. Opening a chat copies its
history to HAPI. Existing imports reuse their row after a prefix check. A
missing or rewritten history is preserved and blocked from automatic resume.
**Follow Codex** uses native update times and any available native pin order.
An explicit HAPI sort choice remains selected. Private desktop-only pin and
section preferences may be absent from the native API.

With desktop cooperation enabled, the web list shows only registered Codex
projects for that Mac. The Runner reads the native project list in sidebar
order and respects workspace restrictions. It uses explicit project assignments
when available. Older chats must match a registered root exactly. Unassigned
folders, unregistered subdirectories and automatic Codex worktrees stay hidden
in all sort modes. HAPI keeps existing history and the original working directory.
Project changes trigger a full refresh even when no chat has new messages.
The Hub retains the last complete catalog while the Mac is offline.

To turn off discovery, run `hapi codex-desktop disable`, restart the Runner
with your usual flags and reopen ChatGPT normally. This keeps local Codex
history and existing HAPI rows. Re-enable cooperation to use the indexed rows
from the phone again. For a temporary Runner, `HAPI_CODEX_DESKTOP=1` enables
cooperation and `HAPI_CODEX_DESKTOP=0` overrides the saved flag.

### One-time ChatGPT desktop setup

On macOS, with a compatible `/Applications/ChatGPT.app`, the default `~/.codex`
directory, and a saved connection to a running HAPI Hub, run as your logged-in
user (no `sudo`). Save your HAPI token with `hapi auth login` if it was only set
in your terminal environment.

```bash
hapi codex-desktop setup --restart
```

This starts the bundled Codex daemon, sets `CODEX_APP_SERVER_USE_LOCAL_DAEMON=1`
in your GUI login environment, and installs a per-user LaunchAgent to run
desktop sync now and at future GUI logins. It uses your saved HAPI settings,
not terminal-only credentials. The launch setting applies to the GUI login
session; existing custom GUI Codex overrides are not overwritten.
Use `--restart` only when ready to quit ChatGPT. Without it, quit and reopen
ChatGPT yourself; setup will not interrupt the GUI. If macOS restores ChatGPT
before the daemon is ready at login, quit and reopen it once.

Open a **Codex** conversation in ChatGPT and it appears automatically in HAPI.
Already-loaded conversations and ones opened later are eligible. Desktop and
HAPI clients can send messages to the same thread; reconnect reuses the same
HAPI conversation. HAPI does not import unopened desktop history, cloud ChatGPT
chats, or migrate threads created by `hapi codex` into the desktop daemon. If
no desktop sessions appear after setup, quit and reopen ChatGPT and verify
that your HAPI Hub is reachable. Custom installs and other external engines
can still use an explicit socket below.

To undo the setup, run `hapi codex-desktop remove` and reopen ChatGPT, or use
`hapi codex-desktop remove --restart` to reopen it automatically. Removal
unloads the HAPI LaunchAgent, detaches automatically synced sessions, and clears
the GUI flag only if HAPI set it for this login and it has not changed. It
preserves a pre-existing manual setting and does not stop the daemon, interrupt
turns, delete HAPI history, or stop manual attachment workers.

### Manual attachment

```bash
# The desktop/owner must already expose a compatible WebSocket-over-Unix socket.
hapi attach --socket /absolute/private/engine.sock --list
hapi attach <native-thread-id> --socket /absolute/private/engine.sock
# In another shell; this is the HAPI ID printed by attach, not the native ID:
hapi detach <hapi-session-id>
```

`attach` is a **foreground worker**, not a launcher for the official App. The
socket must belong to the current user, have owner-only permissions, and be in
a same-user directory not writable by others. Official daemon-style symlinks
are supported. TCP/remote endpoints and configuration/permission injection
flags are rejected. The worker reads the server's actual `CODEX_HOME`; it does
not use a different local engine as a fallback. Update CLI, Hub and Runner
together; startup refuses a Hub that drops the attached identity marker.

Only persistent user-root threads **already loaded in that external engine**
are eligible. There is a loaded-thread preflight immediately before subscription;
current native protocols do not offer an atomic "subscribe only if still loaded"
operation, so an external unload racing that check is not fully fenced. HAPI
does not intentionally cold-resume an unloaded desktop thread. A thread with an
owned HAPI binding cannot be implicitly migrated into an attached binding; fork
it in the external owner and attach the new thread instead.

- Messages, native queue, explicit settings changes, approvals and questions
  use the external engine. HAPI does **not** inject its system instructions,
  MCP server, environment variables or default permission settings at attach.
- Ctrl-C, `hapi detach`, and **End session** disconnect the HAPI worker only.
  They do not interrupt the native turn, delete native queued input, archive the
  native thread, or kill the App/server. **Stop** remains an explicit turn
  interrupt. A native archive ends the bridge and archives its HAPI view.
- Native transport loss ends the worker; it never launches a replacement
  engine. Desktop sync reconnects automatically when the native thread is
  loaded again; for manual attachment, rerun `hapi attach` after the owner
  restores it. Explicit detach of an automatic session keeps that view
  disconnected until the native thread unloads and is reopened, or the
  desktop sync service restarts.
  Reattachment in the same HAPI home, Hub and auth namespace reuses the HAPI
  session and projection identity. An inactive attached view cannot use
  ordinary `hapi resume`, Runner resume-on-send, or an archived-history fork.
- Terminal attachment and HAPI create/fork/rewind actions are unavailable for
  these views. Create/fork/revert in the owning desktop, then attach explicitly.
- A native revert notification or a changed history checkpoint freezes
  the old HAPI view. Checkpoints fence observed turn IDs and seal completed
  content, including changes missed while detached. Use
  `hapi attach <native-id> --socket <path> --new-view` to explicitly
  create a fresh HAPI projection; old transcripts/queues are not merged into it.
  Unverifiable history/checkpoints fail closed rather than silently resetting.

Private local state uses the existing runtime registry and native-store
ownership directory, plus `$HAPI_HOME/codex-runtimes/attached-history` for history
checkpoints. Only HAPI's local detach control endpoint is registered; the
external PID is never recorded as owned. Native endpoints/tokens are not
published in session metadata or SSE.

**Acceptance boundary:** isolated native-protocol and CLI → Hub integration
tests use blank homes and a local mock model; those automated tests alone are
not GUI acceptance. On 2026-11-16, a separate manual desktop smoke test with
ChatGPT App **26.1111.21308** (build 27194) and its bundled Codex
**0.169.0-alpha.11.1** verified WebSocket initialization, desktop-origin messages
mirrored into HAPI, HAPI-origin messages processed by the same engine, desktop
messages after HAPI detached, and reattachment to the same HAPI session with
detached-period history backfilled. The upgraded binary also passed all 12
external-engine protocol and CLI → Hub integration tests. The GUI smoke test
used an isolated App profile and a local Responses mock, without copying account
credentials; production login, real-model requests and long-running desktop
use remain unverified. The earlier App 26.908.31748 frontend startup failure
did not recur in this upgraded test.

Desktop sync is a separate, opt-in login service. The Runner does not scan for
external runtimes, and manual attachment still requires a compatible endpoint.

## Lifecycle

- **Terminal-created execution**: the original terminal owns its lifetime.
  `/exit` or closing that terminal stops its app-server. All roots in that
  execution become **inactive, not archived**; attached terminals disconnect.
- **Web-created/resumed execution**: the existing Runner spawns the ordinary
  HAPI wrapper. No primary terminal is required.
- **Additional terminals**: `hapi resume <id>` attaches to the existing engine.
  Exiting an attached terminal only detaches; it never takes lifetime ownership.
- **Web after an execution stops**: the existing resume-on-send flow asks an
  online Runner to restore the same HAPI session/native thread, then delivers
  the message. The Runner must have access to the same native store (`CODEX_HOME`)
  and credentials. No new background Codex daemon or handoff path, and no attempt
  to serialize/recreate an arbitrary terminal environment.
- **Stop**: interrupt the current turn; retain the thread and native queue.
- **End session**: archive that root and its descendants. Sibling roots keep working.
- `/new`, `/clear`: create a new root/HAPI session. Other clients remain on the old root.
- Native `/resume` and `/fork`: bind the selected/new root before exposing the
  lifecycle reply. One HAPI identity is never retargeted to a different thread.
- Web/mobile `/new` and `/clear`: only the initiating view follows the returned
  session ID. No global superseded-session redirect.
- Navigating to a thread owned by another live execution is rejected with a
  `hapi resume <id>` instruction. No duplicate live engine or automatic roaming.

The last archived root shuts down its app-server. Otherwise, lifetime follows
its original terminal or Runner-spawned wrapper, **not frontend count**.
`/new` and fork do not transfer ownership: when the original terminal exits,
its sibling roots also become inactive. Each can later resume independently.
Other executions are unaffected. Interrupted/in-flight work is not blindly
replayed; resume restores durable history, not the old process's memory.

## Messages and questions

Completed Plan-mode proposals remain visible in chat, including after terminal
actions, refresh and resume. The current proposal offers **Implement plan** and
**Continue planning** in Web. Implement switches the native thread to Default
and queues `Implement the plan.`; Continue focuses the composer in Plan mode.
These are client actions, not tool approvals. Codex's terminal-only "stay in Plan
mode" selection does not broadcast a decision to other clients. A new native
turn or mode change withdraws outdated Web controls while retaining the plan.
Codex 0.154 can leave its local confirmation menu open after Web execution;
press **Esc** before entering another terminal command.

Ordinary HAPI messages enter **Codex's native queue**. There is no competing
HAPI queue drainer. Settings are read when a submission executes, not frozen
when it is enqueued. Explicit **Steer** targets the currently observed turn;
a stale turn ID is rejected, not redirected to the next turn.

Native pending queue text is mirrored to HAPI. Native edits and acknowledged
removals update it. Losing a queue entry during transport recovery is not proof
that it was canceled or executed.

During live context compaction, Web may show **Compacting context — waiting for
message acceptance** for input just removed from the native queue. This is not
an acceptance acknowledgement: only the native user-message event or history
confirms consumption. Compaction completion, turn completion/interruption or a
native disconnect withdraws this temporary status. Unconfirmed input retains
the existing unknown-delivery recovery controls and is never automatically replayed.

For blocking `request_user_input`, Codex arbitrates terminal/Web answers. A submitted Web answer is only a
candidate. Native `serverRequest/resolved` closes the prompt with neutral
**Resolved in Codex** status; HAPI does not invent the winner or their answer.
Disconnect withdraws the old controls; reconnect replays native pending requests.
Canceling a blocking question interrupts its native turn instead of sending an empty
fabricated answer. Unknown side-client request types remain terminal-only.

`request_user_input_async` uses a separate path: Codex publishes structured
questions in an async assistant message and continues working. HAPI shows each
question as an answerable card, including choices and free text. Answers are
sent as native user input during the active turn or in a new turn when idle;
native input/history confirms completion. Unanswered questions survive turn
completion and reconnect. Dismissing one in HAPI does not interrupt Codex or
dismiss the terminal's local question.

Each root has its own HAPI socket, MCP bridge and shell `HAPI_SESSION_ID`.
Child-agent traces/permissions are attributed by native ancestry, not merely by
being received on the same app-server connection.

## Recovery and local data

### Fork an archived conversation

With an online Runner that advertises archived Codex forks, the Web chat can
fork an inactive Codex conversation directly. The source stays inactive and
archived in HAPI. A historical fork excludes the selected user message's native
turn and all later turns; Fork current retains the whole persisted conversation.

The Runner reads the native history, temporarily unarchives the native source
when required, creates an independent branch, and restores the source archive.
No prompt is sent to the source and no model turn is started by the fork itself.
The new branch uses its own HAPI identity and Codex execution.

If an operation is interrupted, retry the same fork boundary so HAPI can reconcile
its persisted reservation. Reopen, archive and delete are blocked while that
reservation is pending. An unconfirmed native fork without a returned thread id
is never automatically repeated: inspect the Runner's operation journal under
`$CODEX_HOME/hapi-archived-forks` before recovery. Missing history, an offline
machine, a loaded native source, or a Runner needing an upgrade produces an error.

- Hub outage: existing native threads continue. Reconnect reconciles history,
  queue and pending state with stable IDs.
- Runner restart: use existing Runner process tracking/recovery. Live attachment
  uses private endpoint records directly; no extra scan/adoption loop. Unknown
  shared-root webhooks are not grounds to kill a sibling execution.
- Ordinary execution exit: stop new submissions, remove native queued input
  where Codex confirms it has not executed, and retain it for normal Hub replay
  on resume (including native edits and pending upload files). Withdraw pending
  permission/question controls. Stop the engine before publishing inactivity.
- Wrapper/app-server crash: no automatic replay of accepted or uncertain writes.
  A durable per-session queue ledger records unknown outcomes before dispatch.
- Cold resume checks wrapper **and** app-server process generations. A live
  orphan or an unverifiable generation blocks recovery. Inspect and explicitly
  stop that orphan before resuming; never just delete its ownership record.
- Unconfirmed lifecycle operations are quarantined and logged; blindly repeating
  `/new`, fork, or send can otherwise create duplicate work.
- Active legacy local/remote sessions are not hot-migrated. Stop them explicitly
  before cold-resuming with the new CLI.

Private files: `$HAPI_HOME/codex-runtimes` (live endpoint/ownership records, queue
ledgers), `$CODEX_HOME/hapi-runtime-owners` (store-wide ownership, including
across different HAPI homes). Unix sockets live in a short private temporary
directory. Windows uses bearer-authenticated loopback WebSockets. App-server
endpoints/tokens never go into HAPI session metadata or SSE.

## Current boundaries

- Cold resume accepts root threads only. To revisit a child agent, resume its
  parent HAPI session; HAPI does not independently start a child execution.
- Codex permission modes are `default`, `read-only`, `autoReview`, and
  `yolo`; HAPI's `safe-yolo` is not a native Codex mode. `autoReview` keeps the
  workspace-write sandbox and routes escalations to Codex's native auto-review
  (`approvals_reviewer = "auto_review"`, same as `--approve-for-me`).
- Web-created new/fork roots preserve the standard native sandbox restrictions.
  Named permission profiles and external sandboxes must be created in the
  native TUI; HAPI never converts them silently to workspace-write.
- `--profile` / `-p`: rejected. Standalone app-server 0.154 cannot select the
  native profile-v2 loader; flattening it into `-c` changes configuration
  precedence. Use a dedicated `CODEX_HOME` or explicit `-c` overrides.
- Native in-place rewind/rollback and Web Rewind are unavailable for concurrent
  sessions: a native mutation plus hub transcript truncation needs a commit
  barrier across every sender. Use **Fork at message** instead. Cuts inside a
  steered turn are rejected; select its first user message.
- **Fork at message** can branch from a finished historical turn while a later
  turn is still running. It excludes the selected user message's native turn
  and all later turns; the source keeps running. The selected turn and retained
  prefix must have finished, and queued messages or conflicting history actions
  still block the operation. **Fork current** continues to require an idle session.
- `--worktree` and unsupported launch flags fail explicitly; create/select the
  working directory before launch. `--oss` requires an explicit
  `--local-provider`. Bare resume pickers use `hapi resume` or the attached TUI.
- Unknown MCP elicitation forms are not answered by HAPI. A side-client error
  response could consume the native callback and dismiss a valid TUI prompt.
- Native image-only prompts retain image placeholders in HAPI; they do not
  upload the terminal's local image as a Web attachment preview.
- macOS real-binary/full-stack tests use isolated homes and a local mock
  Responses endpoint; no Claude subscription or paid model calls required.
  Windows transport authentication is unit-tested; native Windows execution
  still needs platform validation.

## Tests

```bash
bun typecheck
bun run test
HAPI_RUN_SHARED_CODEX_TESTS=1 bun run --cwd cli test -- \
  src/codex/shared/runtime.integration.test.ts \
  src/codex/shared/frontend.integration.test.ts
```

With Node 26's global Web Storage enabled, the existing Web test setup can
conflict with jsdom's `StorageEvent` type. Run the suite with
`NODE_OPTIONS=--no-experimental-webstorage bun run test` in that environment.

The opt-in tests require the installed official Codex binary. The full-stack
terminal test also uses Python 3's standard-library PTY support (POSIX only).
It exercises the actual HAPI CLI/Runner, hub REST/Socket.IO, MCP, app-server and native TUI,
not a fake Codex executable. Coverage includes keyboard/Web answers, sibling
question isolation, native queue editing/deletion, fork, primary-terminal exit,
secondary attachment/detachment, Web→Runner resume with the same HAPI/native
identity, and safe pending-message recovery.

### Fork the latest completed turn from the session list

For an updated Shared Codex runtime, **Fork session** remains available while a
turn is running if a completed turn is known. The confirmation explains that the
unfinished turn is excluded and the source continues running. A first running
turn without completed history is disabled; older runtimes retain the busy guard.

The Hub requests an explicit latest-completed boundary. The Runner reads native
history and forks inclusively through the selected completed turn with
`lastTurnId`. That cutoff is fixed before the native mutation, so later source
progress cannot widen the child. Shared children hydrate from the native fork;
the Hub does not copy the source's changing message tail. Unsupported or
unverified boundaries are rejected rather than falling back to a current fork.
Manual **Fork at message** keeps its existing exclusive boundary semantics.
