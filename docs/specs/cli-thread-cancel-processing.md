# CLI Thread Cancel/Stop Processing Specification

This document defines how user-initiated stop/cancel works for CLI threads.

## Overview

- A thread can be cancelled while:
  - waiting in `pending` (no assistant stream yet), or
  - actively `streaming`.
- Cancellation is represented with existing `failed` statuses and an explicit error reason:
  - `Response stopped by user`
- No new `cancelled` enum/state is introduced.
- Messages queued **behind an active run** are not cancelled (OS-1374): they
  survive the stop in a **held queue** (`cliThreads.queueHeldAt`) and resume
  with the user's next send. See
  `docs/specs/cli-thread-edit-last-message.md` for the full held-queue
  lifecycle.
- A stop with **no active run** (thread waiting for CLI pickup) is different
  (OS-1459): the pending messages are the *sent* run, not a queue — they
  are stamped into a run behind a synthetic failed assistant
  ("Response stopped by user") so the turn reads as sent + stopped and stays
  retryable. No hold is created, unless messages wait behind a continuation or
  retry the CLI has not picked up (OS-3288): only that one was sent, and the
  rest is held.

## User Interaction Rules

- In thread detail composer:
  - when thread processing is active and textarea is empty, submit control becomes `Stop`.
  - when user types any text, the control switches back to normal `Submit`.
  - submitting while processing queues the message as usual — except while an
    interaction request is pending, where submitting stops the run and sends
    right away (see `docs/specs/cli-interactive-approvals.md`).
- After a stop, tool calls that were still running stop spinning and render as
  interrupted (see `docs/specs/cli-thread-tool-parts.md`).
- `Esc` anywhere in the composer stops the run while `Stop` is offered and
  enabled. A menu that handles `Esc` first, such as the suggestion list, keeps
  it (OS-2256).
- The submit control has no tooltip. A hover tooltip flashed on every move
  toward Send (OS-2384), so it was removed.

## Waiting and offline states (OS-2256)

- The composer's default placeholder is `Describe a task or ask a question`,
  for new threads and follow-ups. A caller can pass its own.
- A reply that is streaming but has no output yet shows a `Working` spinner,
  as does the assistant message footer while it streams.
- While the thread's CLI profile is loaded and offline, a banner above the
  composer reads `CLI offline. Messages will queue until it reconnects.`, and
  the pending reply reads `Queued until the CLI reconnects` instead of
  `Waiting for <CLI>...`. A profile that is still loading shows neither.

An online Mac reports [memory pressure](cli-sdk-integration.md).
While the thread is idle and its queue is open, the pending reply names the Mac
and keeps the runtime label at warning. Only critical pressure shows a wait for memory.
Once claimed, the reply returns to the ordinary runtime label.

## Backend Cancellation Rules

Public mutation: `cliThreads.cancelProcessing({ threadId, superseded? })`

Behavior (a list of rules, not an execution order — the implementation cancels
pending interaction requests first, because their count decides rules 4, 7 and
10):
1. Verify thread ownership + project permission.
2. Cancel active stream watchdog. `streamWatchdogId` only ever holds a run's
   **first** tick: later ticks reschedule themselves without restamping the
   thread (a healthy tick writes nothing, so it cannot force OCC retries of
   `appendRunContent`, which reads the thread doc on every chunk batch).
   A chain that outlived its run is stopped by the tick's own check that the
   thread's `activeAssistantMessageId` still matches the run it was scheduled
   for — so cancellation is best-effort and a stale tick may fire once (≤ one
   watchdog interval) before dying without side effects.
3. Pending interaction requests for the thread are cancelled
   ("response stopped by user") — the run that would answer them is gone. The
   cancelled count is also the "was parked" signal (see rule 10).
4. If an active assistant run exists:
   - mark that assistant message `failed` with `Response stopped by user`
     (`completed` with no error when the turn ends as finished — rules 9 and 10)
   - clear assistant claim fields; keep its original `runId` (a run-less
     legacy assistant gets a fresh one)
   - record `stopDrain`, the session that held the run plus a deadline 30 seconds
     out, so that run's last output still lands (see [Last output after
     Stop](#last-output-after-stop-os-3224))
5. Unprocessed user messages:
   - **active run stopped** → they stay queued and unprocessed; only stale
     `steerRequestedAt` markers are cleared (there is no run left to steer
     into; see `docs/specs/cli-steering.md`); no cancellation run
   - **no active run** (OS-1459) → they are the sent run: stamped
     `processedAt` under one fresh `runId` and a synthetic **failed**
     assistant message ("Response stopped by user") is inserted for that
     run. When a `queueFirst` message waits, only those are the sent run and
     the rest stays queued (see [Resuming the failed
     work](#resuming-the-failed-work))
   - the stopped run's own messages remain stamped. Claude and Codex user-stopped
     runs are excluded from automatic stranded-tail recovery, even without a
     continuation ID. Explicit Retry can requeue them. See `docs/specs/cli-message-context.md`.
6. Clear chat claim/streaming fields:
   - `claimedBySessionId`, and delete the `cliThreadClaimLeases` row
   - `activeAssistantMessageId`, `streamWatchdogId`
   - `processingState = "idle"`
7. Queue/state outcome — `status = "failed"` unless the turn ends as finished
   (rules 9 and 10):
   - unprocessed messages remain behind the stopped or sent run →
     `hasPendingUserMessages = true` and `queueHeldAt = now` (held:
     excluded from `listPendingThreads`, `claimThread` refuses; cleared by
     the next send, retry, "Send now", or the queue emptying via deletes)
   - otherwise → `hasPendingUserMessages = false`, no hold
8. Idempotency: a second `cancelProcessing` on an already-held thread with no
   active assistant is a no-op — it must not recompute a `failed` thread back
   to `pending` or re-stamp the hold. A second stop after a **parked** stop
   (rule 10) is a no-op too, through the other guard: that thread is idle with
   no active assistant and nothing unprocessed, so it keeps `waiting_input`
   rather than being recomputed into a failure. The one exception is a stale
   `pending` thread (idle, nothing queued, no run): Stop settles it to
   `completed`, otherwise the thread reads busy with nothing to stop.
9. `superseded: true` (OS-1461) means the user took the turn over rather than
   stopping it — sending a message while parked on a prompt (which is also how
   "keep planning" works, so it has no button). Everything above still happens (claim released, watchdog cancelled,
   pending interaction requests cancelled), except the ended turn reads as
   finished instead of errored: the active assistant message becomes
   `completed` with no `errorMessage`, the thread status becomes `completed`,
   and no `thread.failed` event is emitted (the replacing turn emits its own).
   So no "Response stopped by user" footer and no Continue/Retry appear.
10. **Stopping a run parked on a prompt is not a failure** (OS-1463). A run
    waiting on an approval/question is the user's turn, not work in flight, and
    Stop is how the user takes that turn back — it is the only control the
    composer offers while it is empty. So when the stop cancels at least one
    pending interaction request and nothing is queued behind it, the turn ends
    as finished like `superseded`, except the thread
    lands in `waiting_input` rather than `completed`: the user stopped in order
    to type, and that is the bucket the thread already had while the prompt was
    open, so the row and its container do not change colour on Stop. The
    assistant message becomes `completed` with no `errorMessage` and no
    `thread.failed` event is emitted (the request's creation already notified
    the owner). The parked signal is `isParkedWindDown`, shared with
    `failStreamingChat` and `messages.fail`; only the signal is shared, not
    `failStreamingChat`'s status mapping (a stop holds its queue instead of
    requeueing it).
    Queued messages behind the stop keep the ordinary stopped-run outcome
    (`failed` + held queue): that turn really was interrupted and stays
    retryable. A workflow run's lane thread (`workflowRunId` set) never
    parks — its Stop is the ordinary `failed` outcome, so the run Step fails
    and stays recoverable (workflows.md → Step / run lifecycle).

Held threads are **not running** anywhere in the UI: `deriveThreadWatchStatus`
buckets a held pending thread as `waiting_input` (not `running`), the thread
list's running indicator ignores held threads, and the task `agentThreadWork`
summary mirrors the same rule. A held thread whose run failed or was stopped
reads `failed` there, not `pending`.

## Failed runs (OS-3288)

When a run fails and messages are queued behind it, `messages.fail` holds the
queue the way Stop does. If the cause was a missing login, an API error or a
usage limit, the next run would fail the same way.

- The thread becomes `failed` with `queueHeldAt = now` and `processingState =
  "idle"`, and stale `steerRequestedAt` marks are cleared. Every failure holds,
  whatever its `failureReason`, so there is no list of repeatable errors to
  maintain.
- `thread.failed` is emitted, so the owner and
  [thread subscribers](thread-subscriptions.md) hear about it. While a failed
  run started the next message by itself, nothing was sent.
- The CLI still has its claim after `fail` and asks for the next messages.
  `listUnprocessedUserMessages` returns none for a held thread, so the CLI ends
  its loop and releases the claim. `startRunResponse` refuses a held thread, for
  IDs the CLI read earlier. This needs no CLI upgrade.
- The failure card with Retry stays on the failed reply. Messages in the queued
  strip don't count as the transcript's latest row, also after a Stop.
- Releasing the claim (`releaseClaim`) or losing the session
  (`reconcileClaimsForSessionDisconnect`) keeps a held thread's status. Going
  back to `pending` would drop an automatic continuation, which fires only on a
  `failed` thread.
- The hold ends the same ways as after Stop: Send now, Retry, any new message,
  or an empty queue. What runs first depends on which one it was: see
  [Resuming the failed work](#resuming-the-failed-work). Resuming the thread by
  hand cancels a pending automatic continuation
  ([scheduled-thread-messages.md](scheduled-thread-messages.md)).
- In a workflow lane the Step fails, as for any failed run. Before, the queued
  message kept it running.
- Shutting the CLI down during a run reports the run through `fail`, so that
  queue is held too. The runtimes word an aborted run differently, so the server
  can't tell it from other failures.
- A run the server ends itself, because the CLI went offline or its claim
  expired (`failStreamingChat`), does not hold. The queue waits for the CLI to
  reconnect, which removes the cause.

## Resuming the failed work

Decided 2026-12-24. Continue, Continue on, Retry and an automatic continuation
pick the failed or stopped work up again. The held messages were written to
follow that work, so they wait for it. In one run with them, the agent could
take "continue" as "carry on with the queued message" and drop the failed work.

- The resuming message is stored with `queueFirst`
  ([cli-runtime-commands.md](cli-runtime-commands.md)). `send` accepts the flag
  on prose only while the thread is `failed`. Retry sets it on the failed run's
  user messages, and the automatic continuation gets it when it fires.
- While a `queueFirst` message waits, `listUnprocessedUserMessages` offers only
  those, and `startRunResponse` refuses any other queued message. The CLI runs
  what it is offered and asks again after `complete`, so the held messages are
  the next run. This needs no CLI upgrade.
- If the resumed run fails or is stopped, the rest is held again.
- Stop before the CLI picks the resuming message up ends only that message, as
  a stopped run with Retry, and holds the rest.
- "Finished" means the run ended without an error. A reply that ends in a
  plain-text question still starts the queue, as after any run.
- Until the run starts, the resuming message is a bubble and the held messages
  stay in the strip, without Send now.
- A run's user messages show just before its reply, so a held message that ran
  after a later "continue" shows below it. The edit pencil follows the same
  order.
- Send now runs the held messages without the failed work. A message the user
  types, or one from an agent or a watch, releases the queue and runs last,
  with it: Convoy can't tell whether it means "keep going" or something new.
- No CLI command or MCP tool: Continue and Retry have none either.

## Releasing a held queue

Public mutation: `cliThreads.releaseQueueHold({ threadId })`

- While the queue is held, the held messages fill the queued strip and the
  first row offers **Send now** in Steer's slot (OS-2171):
  releasing clears `queueHeldAt`, flips the thread to `pending`, and makes it
  claimable again — the held messages run as-is without composing a new
  message.
- Idempotent when nothing is held; a stale hold with no messages behind it is
  self-corrected (hold cleared, `hasPendingUserMessages` recomputed).

## Retry Compatibility Rules

- The stopped turn remains retryable using existing `cliMessages.retry` on
  its failed assistant message; retry also clears the queue hold, and the held
  messages run after the retried run
  ([Resuming the failed work](#resuming-the-failed-work)).
- Legacy threads with pre-OS-1374 cancellation runs keep working through
  the same retry path (no migration).

## CLI Runtime Race Handling

- CLI message handler must tolerate stale start snapshots:
  - if `startRunResponse` fails because user messages are no longer pending, skip and continue loop.
- CLI must detect lost claim during execution via `cliThreads.isClaimActiveForSession`,
  **subscribed for the duration of the run, not polled** (OS-1719). A 3s poll's
  read cost scaled with run duration (a 20-minute run re-read the thread, its
  session and its profile 400×) and reacted up to one interval late. The
  error-path one-shot checks (stale run start, post-run) stay as queries.
  This query only checks authentication, session ownership, thread ownership,
  and active claim state; project permission is enforced by work discovery,
  claim, run start, and terminal message mutations rather than high-frequency
  lifecycle watches/appends.
- On claim loss, CLI aborts the local subprocess runner immediately.

## Last output after Stop (OS-3224)

Stop takes the claim first, so whatever the run had not sent yet arrived after
it: the last flush window of deltas, an append still in flight, and text a
runner was still holding (Antigravity's open segment; with `convoy connect
--buffered`, the only copy of the reply). All of it used to be refused.

- After Stop, the CLI does not read the runner again: resuming it could start
  work Stop meant to prevent, such as a prompt not yet sent. That includes a
  Stop that lands while the CLI renews its claim. OpenCode also checks for an
  abort after session setup, before it sends the prompt or command.
- The CLI takes what the runner holds through the runner's optional
  `takeUnsent()`, adds it to the flush buffer, and sends what is buffered. It
  then closes the run's iterator for every runtime, so the runner's own cleanup
  (idle watchdog, process) runs. Shutdown, the process sweep and
  `acknowledgeStop` do not wait for that upload.
- `takeUnsent()`: Antigravity closes its open text segment and returns it with
  any chunks it queued but had not yielded. GitHub Copilot does the same, and
  adds a `failed` row for each tool still open, with its output so far. Codex
  app-server returns the notifications it queued. OpenCode in buffered mode returns each unfinished
  text or reasoning part as one delta; with partial streaming those deltas were
  already sent. Both keep it through the aborted run's cleanup, until it is
  taken or the next run starts.
- Not covered: in buffered mode, Claude Code requests no partial messages and
  Codex drops delta notifications, so their unfinished reply is still lost.
- `appendRunContent` accepts chunks for a message with no claim only from the
  session in its `stopDrain`, before `stopDrain.until`. Such an append stores
  the rows and moves the cursor on the settled message. It changes nothing
  else: not the message's status, cost, or continuation id, and not the
  thread's metadata, plan pointer, usage cursor or slash commands, because the
  thread may already run the next turn. Every other write to the stopped
  message (`complete`, `fail`, `attachToResponse`, steering) still needs the
  claim.
- The late chunks arrive through the thread's live chunk subscription, so the
  stopped reply fills in without a reload.
- A run that fails while it still holds its claim sends its buffered output
  before `fail`, so the closing segment is not dropped behind an append in
  flight. If an upload failed, whether before the provider error or during the
  drain, the failure message keeps the provider error and adds "(the reply's
  last output was not saved: …)".
- Retry deletes the stopped message, so an append after Retry fails as
  "Message not found".

## Thread Deletion Rules

Public mutation: `cliThreads.remove({ threadId })`

Behavior:
1. Verify thread ownership + project permission.
2. If the thread is actively streaming:
   - cancel the active stream watchdog
   - mark the active assistant message `failed` with `CLI thread deleted during response generation`
   - clear assistant claim fields
   - clear thread claim/streaming fields:
     - `claimedBySessionId`, and delete the `cliThreadClaimLeases` row
     - `activeAssistantMessageId`, `streamWatchdogId`
     - `processingState = "idle"`
3. If the thread is claimed but not actively streaming:
   - cancel any active stream watchdog
   - clear thread claim/streaming fields
4. Soft-delete the thread by setting `isDeleted` and `deletedAt`.
5. Deleting an idle thread remains a plain soft-delete.

CLI workers observe a deleted thread as claim loss through `cliThreads.isClaimActiveForSession`, which returns `false` for deleted threads.

## Acceptance Checklist

- Stop works while thread is pending (no assistant stream yet): the sent
  run fails in place — user messages stay in the conversation as sent, a
  "Response stopped by user" turn with Retry follows, no held queue
  (OS-1459).
- Stop works while assistant is streaming.
- Claim race (picked up but cancelled before status/chunks) does not continue streaming output.
- Typing follow-up text while processing restores submit behavior and queues message.
- Retry remains available for user-stopped runs.
- Messages queued behind a stopped run survive in a held queue: they stay
  in the queued strip with Edit and Delete, the first row offers "Send now"
  (OS-2171), and the CLI does not pick them up until the next send (or
  "Send now").
- Messages queued behind a failed run are held the same way (OS-3288).
- Continue, Retry and an automatic continuation run alone. The held messages
  start once that run finishes, and are held again if it fails or is stopped.
- A held thread never shows as running (thread list, Watch Tower, task
  summaries).
- Stopping an already-stopped held thread changes nothing.
- `convoy threads stop` and MCP `stop_thread` stop an owned thread like the
  Stop button, and reject a group or workflow run container (OS-2875). With a
  source thread, the failure card names the agent and links to its thread, and
  the owner is notified.
- Stopping a run parked on a plan approval (or any prompt) with an empty queue
  leaves the thread `waiting_input` with no error footer: the row stays amber
  and a thread container holding it does not turn red.

## Service-selected cancellation, OS-1994

`cancelProcessing` also accepts API-key authentication and an optional
`expectedRunId`. Authorization preserves ownership and uses the principal
including key scope for CLI_THREAD permission. When a run ID is supplied, the
mutation checks the active assistant's run ID and streaming status in the same
transaction before stopping it. A stale selection returns
`Selected run is no longer active`. The service always sends its selected run.
An API-key call without one is a whole-thread stop, the same as the Stop button
(OS-2875 dropped the rule that required a selection).

## Stopping from the CLI and MCP, OS-2875

An agent that starts threads can stop one. `convoy threads stop <threadId>` and
the MCP tool `stop_thread({ threadId })` call `cancelProcessing` with the API
key and no `expectedRunId`, so every rule above applies unchanged. A streaming
run and a run still waiting for its CLI both end as failed with
`Response stopped by user` and stay retryable. Messages queued behind the run
are held. A run parked on a prompt with nothing queued ends without an error
and the thread stays `waiting_input` (rule 10). A workflow lane thread never
parks, so its stop fails the Step. A stop on an idle or held thread changes
nothing.

- Who may stop: the thread's owner, as with the Stop button. An agent runs on
  its user's API key, so it can stop that user's threads in projects the key's
  scope allows, the same reach `send_thread_message` has. Other members'
  threads are rejected.
- Attribution: the caller may name its own thread, `sourceThreadId` on MCP and
  `--source-thread` on the CLI, sent as `cancelProcessing({ stoppedBy: { kind:
  "thread", threadId } })`. `requireThreadSender` checks it the way
  `send_thread_message` checks `sentBy`: a live, non-container thread of the
  caller in the target's project. The target itself is allowed. The check is one
  point read, before anything stops.
- An attributed stop writes `stoppedBy` on the assistant message it fails: the
  stopped run, or the synthetic reply of a run still waiting for pickup. The
  error text stays `Response stopped by user`, because the stranded-tail and
  interrupted-history rules match on it. The failure card names the agent
  instead ([cli-thread-failed-message-actions.md](cli-thread-failed-message-actions.md)).
- An attributed stop emits `thread.failed` with no actor, the stopped
  message's ID and `stoppedByAgent: true`, so the owner gets a notification
  that reads as a stop, not a failure (notifications.md → Thread lifecycle
  events). An agent that names the stopped thread itself ends its own turn, so
  that stop keeps the owner as actor and stays muted. An
  unattributed stop keeps the owner as actor and stays muted, as the Stop
  button's does. A parked or idle stop emits nothing either way.
- Every stop's `thread.failed` carries `stopped: true`, so a
  [thread subscription](thread-subscriptions.md) reports a stop, not a crash.
  `stoppedByThreadId` names the stopping thread: `stoppedBy`, else the
  caller's signed thread context (`attributionToken`, which `convoy threads
  stop` and MCP `stop_thread` send). The context changes nothing else.
  `stoppedByUser` marks a stop made without an API key, a person in the app.
- A group or workflow run container is rejected with `errors.STOP_CONTAINER`
  ("Groups and workflow runs cannot be stopped"). It has no run of its own, so
  a stop there would report success while every member kept running. The error
  points at `convoy workflows runs cancel` for a workflow run.
- An agent can stop its own thread. That ends the agent's own run.
- Both return `{ threadId }`. Read the result with `get_thread`.


## Runtime shutdown confirmation, OS-2046

For Claude and Codex, Stop still cancels the run and releases its claim
immediately. The stopped response shows "Stopping…" until the CLI confirms
runtime shutdown. Last-known job descriptions stay available in that indicator,
labelled as last-known rather than running or confirmed stopped.

The stream metadata row's `stopConfirmation` (OS-2624) holds one bounded record: run ID, assistant message
ID, claiming session ID when present, request time, confirmation status, optional
acknowledgment time, and the last valid jobs snapshot for that assistant. A new
Stop replaces this record. Repeated Stop while idle preserves it. A superseding
send does not create a new stop record. Stops before an assistant exists use the
existing pending-run cancellation behavior; no runtime has started to acknowledge.

A scheduled mutation changes `stopping` to `unconfirmed` after 15 seconds, guarded
by run ID and request time. The jobs toggle then reads "Couldn't confirm stopped";
its list explains that the CLI may be disconnected. Old CLIs that cannot acknowledge
also reach this state. Matching late acknowledgments change it to `stopped`.
The thread shows only one jobs toggle. Current live jobs take precedence
over a previous stop notice. "Runtime stopped" disappears five seconds after
`acknowledgedAt`, including when the thread is reopened. Stopping and unconfirmed
notices do not auto-dismiss. The stored record remains available and never changes
the new turn's claim, status, or snapshot.

The CLI watches the claim with its assistant message ID as well as session ID.
After claim loss, it aborts, closes the execution iterator, and waits for runtime
shutdown before calling `acknowledgeStop`. Both runtime adapters wait for their
spawned process's exit, including when generator cleanup has already cleared the
active process reference. Failed shutdown or failed acknowledgment leaves the
record unconfirmed. Authentication checks thread ownership, project permission,
and session ownership; acknowledgment must match the stored run, assistant, and
session. Stale acknowledgments and timeout callbacks cannot settle a later Stop.

"Runtime stopped" confirms the provider runtime process exited. It does not
promise that every detached process or remote job terminated. The details say
"Detached processes and remote jobs may still be running." Completed output and
file changes remain intact. Existing held-queue rules remain unchanged; Stop does
not enqueue a job restart. User-stopped Claude and Codex prompts are excluded
from executable stranded-tail re-delivery. Updated CLIs supply their text as
interrupted history instead, without requeueing cancelled work. Explicit Retry
remains available.
Persistent jobs, individual job controls, and guaranteed detached or remote work
cancellation remain outside this feature.

Regression coverage includes both providers, repeated Stop, retained snapshots,
timeouts, a disconnected CLI, wrong-session acknowledgments, late acknowledgment
during a newer run, process-exit waits, and response feedback with and without jobs.

## Context after Stop (OS-1613)

The next ordinary Claude/Codex turn carries stopped user messages as interrupted
history until a successful resumable turn acknowledges that history. This does
not requeue the stopped request or restart its jobs. Runtime commands and script
runs defer history. See `cli-message-context.md` for delivery and checkpoint rules.
