# Internal Event Bus

Generic in-backend event bus (OS-1123): producers emit typed events, registered
handlers process them. It is the foundation for notifications (OS-1003 epic)
and future consumers such as automations and webhooks. The first registered
consumer is the notifications fan-out (OS-1354, `docs/specs/notifications.md`).

Events are **strictly separate from `taskActivityLogs`**: the activity log is
task-scoped history rendered in the task view; bus events are transient
internal transport with a limited live window. Producers call both,
independently, at the same mutation sites — neither system routes through the
other.

## Overview

- Module: `apps/web/convex/events/` (`core.ts` + `lib/`); the cross-domain emit helpers live in `convex/lib/events.ts`, the handler registry in `convex/lib/eventRegistry.ts`, and the event validators in `convex/lib/contracts/appEvents.ts` (domain `lib/` folders are private cross-domain, and `emitEvents` consults the registry).
- Pipeline: producer mutation → `emitEvents(ctx, events)` →
  `ctx.scheduler.runAfter(0, internal.events.core.ingest)` → insert rows → one
  batched TTL janitor (`internal.events.core.cleanup`) → dispatch each event to
  registered handlers inline.
- Emission is batch-first: loop/bulk producers collect their events and call
  `emitEvents` once per mutation, so every mutation schedules one ingest.
  An ingest dispatches at most 100 events and schedules the rest as the next
  ingest, so each 100 events cost one ingest and one janitor. Single-event
  sites use the `emitEvent` convenience wrapper.
- The handler registry (`convex/lib/eventRegistry.ts`) is code-level and typed
  per event type. The notifications fan-out (OS-1354,
  `convex/notifications/fanout.ts`, see `docs/specs/notifications.md`) is
  registered for all task and thread event types. Dynamic behavior (e.g. user-defined
  automation rules) belongs inside a registered handler, not in the registry.
- **Emit-time filtering**: `emitEvents` drops events whose type has no
  registered handler, so unconsumed types cost zero scheduled functions and
  zero rows. Corollary: dispatch and the [event key](#event-keys) lookup are
  the `events` table's only readers; never build a consumer that queries the
  table directly, because rows only exist for handled types.

## Data Model

Table `events` (`convex/schema.ts`), defined as the discriminated union
`appEventValidator` (`convex/lib/contracts/appEvents.ts`):

- Common fields: `actorUserId` (`v.optional(v.id("users"))` — unset for
  system/CLI-originated events), `projectId` (`v.optional(v.id("projects"))` —
  always set by current producers), `subject`, `type` (literal) and a
  per-type `payload`. The subject kind is encoded per union member — task
  events carry `{ kind: "task", id: v.id("tasks") }`, thread events
  `{ kind: "thread", id: v.id("cliThreads") }`, and artifact events
  `{ kind: "artifact", id: v.id("artifacts") }` — so an impossible pairing
  (a thread event with a task subject) fails both compilation and validation.
- `emittedAt` (`v.optional(v.number())`): `emitEvents` stamps it with the
  producer mutation's `Date.now()`. Each emit schedules its own ingest, so
  separate emits can dispatch out of order. A handler that keeps only the
  newest event compares `emittedAt` (notification coalescing does). Optional
  because ingests scheduled before the field existed lack it.
- Payloads are minimal — ids and status literals only. Handlers load documents
  for anything richer. No denormalized names (events are short-lived, unlike
  the activity log).
- No `createdAt` field: the janitor deletes by `_id`, and `_creationTime`
  covers debugging. The one index is on `key` ([event keys](#event-keys)).
  Add another only when a consumer needs a query.
- TTL: `EVENT_TTL_MS` = 7 days (`events/lib/constants.ts`). Each ingest batch
  schedules one janitor run that deletes the batch's rows. The TTL must stay
  well under ~24.8 days — longer delays overflow Node's 32-bit `setTimeout` in
  convex-test and fire immediately.

### Event keys

An event may carry a `key`, a string that names what must be handled once.
Ingest looks the key up before it stores the event. When a stored event has
the same key, the new one is dropped: no row, and no handler sees it.

- The producer builds the key. `pull_request.opened` uses
  `pull_request.opened:<pull request id>`
  ([Automations](automations.md#rules-every-event-passes)). An integration
  that keeps no rows in Convoy uses the id its provider sends with the
  event, so a delivery that arrives twice is handled once.
- An event with no key is never dropped. A task status change has none,
  because every change counts.
- The bus remembers a key for as long as it keeps the row, which is the TTL.

## Event Types (v1)

| Type | Payload | Producers |
| --- | --- | --- |
| `task.created` | `{ automationRounds? }`: the run's rounds when Create a task made it | `tasks/core.ts` create and `createForAutomation` |
| `task.status_changed` | `{ oldStatus?, newStatus }` | `tasks/core.ts` update, `tasks/core/bulk.ts` update |
| `task.assignee_changed` | `{ oldAssigneeId?, newAssigneeId? }` (raw user ids) | `tasks/core.ts` update, `tasks/core/bulk.ts` update |
| `task.deleted` | `{}` | `tasks/core.ts` remove, `tasks/core/bulk.ts` remove (root tasks only, matching the activity log) |
| `task.archived` | `{}` | `tasks/lib/lifecycle.ts` (one event per archived subtree root) |
| `task.comment_added` | `{ commentId }` | `tasks/comments.ts` `createCommentCore` |
| `thread.completed` | `{ messageId? }` | `cli/messages.ts` `complete` (run ended with no queued input) |
| `thread.waiting_input` | `{ messageId?, interactionRequestId? }`: the request a mid-run prompt waits on, absent when the run itself ended | `cli/messages.ts` `complete` (run ended awaiting input — skipped when a still-pending interaction request already emitted for the same wait), `cli/interactionRequests.ts` `create` (new mid-run approval/question; lease refreshes don't re-emit) |
| `pull_request.opened` | `{}`, with the key `pull_request.opened:<pull request id>` | `integrations/github/sync.ts` `commitSync` (a fresh open, non-draft row, or a draft marked ready) |
| `pull_request.merged` | `{}`, no key | `integrations/github/sync.ts` `commitSync` (a stored open row becomes merged, freshly) |
| `pull_request.closed` | `{}`, no key: closed without merging | `integrations/github/sync.ts` `commitSync` (a stored open row becomes closed, freshly, unless it closed as a draft) |
| `issue.opened` | `{}`, with the key `issue.opened:<issue id>` | `integrations/github/sync.ts` `commitSync` (a row first stored open, freshly) |
| `issue.closed` | `{}`, no key | `integrations/github/sync.ts` `commitSync` (a stored open row becomes completed or not planned, freshly) |
| `issue.labeled` | `{ label }`, the label's name, no key | `integrations/github/sync.ts` `commitSync` (once per label the row's `syncedLabels` lacked, freshly; a label written in Convoy too, since that write leaves `syncedLabels`) |
| `commit.checks_failed` | `{ branch, checks, more }`: the failed checks' names and links, at most 10, and how many more; the subject is the repository and the SHA; with the key `commit.checks_failed:<repository id>:<branch>:<SHA>` | `integrations/github/branchChecks.ts` `emitChecksFailed`, after a read of the branch's head ([Checks failed on a branch](automations.md#checks-failed-on-a-branch)) |
| `connection.event` | `{}`; the subject is the delivery's row in `connectorEvents`; no key, because `accept` stores each delivery once | `integrations/events.ts` `accept`, for a signed delivery of an event that an Automation starts on ([Receiving an event](connectors.md#receiving-an-event)) |
| `automation.paused` | `{ runs, actingUserId }`: the runs it had in the hour, and who it ran as | `automations/runs.ts` `run`, when [the run limit](automations.md#the-run-limit) pauses an Automation |
| `automation.list_unavailable` | `{ actingUserId }`: who it ran as | `automations/runs.ts` `run`, on the first skip for a [gone List](automations.md#a-list-an-automation-uses-is-archived-or-deleted) |
| `artifact.commented` | `{ commentId }`: the new root or reply | `artifacts/artifactComments.ts` `create` and `reply`, project artifacts only ([notifications](notifications.md#artifact-comments)) |
| `thread.failed` | `{ messageId?, stoppedByAgent?, stopped?, stoppedByThreadId?, stoppedByUser? }`: `stopped` marks a stop, not a crash; `stoppedByThreadId` is the thread that asked for it, from `stoppedBy` or the caller's thread context; `stoppedByUser` a Stop pressed in the app ([thread subscriptions](thread-subscriptions.md)) | `cli/messages.ts` `fail`, `cli/threads/runControl.ts` `failStreamingChat` (claim release, watchdog, session disconnect, thread delete) and `cancelProcessing` — only when the thread lands in `failed` (not requeued as `pending`) |

`messageId` is the run's assistant message (`cliMessages`): the notifications
fan-out reads its tail chunks for the reply excerpt, pinned to the emitting
run rather than "latest by thread" (which could belong to a newer run by
dispatch time). It is absent on wind-down paths with no meaningful message
(browser cancel, watchdog with no active assistant message).

Thread lifecycle events (OS-1243) fire on every transition into a terminal
thread status. Actor semantics: CLI-driven transitions carry **no
`actorUserId`** — the CLI authenticates as the thread owner, and an actor
would self-suppress the only notification recipient. Browser-driven wind-downs
(cancel run, delete thread) set the acting user so consumers can apply
self-action suppression.

Events from outside Convoy go through the bus too
([ADR 0021](../adr/0021-trigger-events-arrive-on-the-internal-event-bus.md)).
The GitHub sync emits pull request and issue events where it writes the
stored rows, with the `pull_request` and `issue` subject kinds, and Automations
is registered as the second handler (`automations/fanout.ts`). Thread
subscriptions (`cli/threads/subscriptions.ts`) handle `thread.completed`,
`thread.failed` and `thread.waiting_input` next to notifications ([thread subscriptions](thread-subscriptions.md)).
`pull_request.opened`, `.merged`, and `.closed`, and `issue.opened`, `.closed`,
and `.labeled` are built; the other types are listed in
[Automations → GitHub transitions](automations.md#github-transitions).
Automations also handles `task.created` and `task.status_changed`, next to
notifications. An ingest dispatches at most 100 events and schedules the rest,
since every handler reads and schedules per event inside its transaction: a
bulk change of many tasks would otherwise pass Convex's read and scheduling
limits. The producer still schedules one ingest, whatever the count. It reads the thread behind a task event from its
`attribution` ([the round limit](automations.md#the-round-limit)).

Out of scope (add when a consumer needs them): restore/unarchive, priority,
due date, label, list, parent, delegation, name/description edits, attachments,
artifact create, edit, and delete.

Adding a type = one union member in `appEventValidator` + one emit call at the
producer.

## Delivery Semantics

- **At-most-once, transactional enqueue**: the ingest is scheduled from the
  producer mutation, so nothing is emitted if the mutation rolls back.
- **Inline dispatch, per-handler error isolation**: handlers run sequentially
  inside the ingest mutation. A throwing handler is caught and logged
  (`console.error` with the handler's stable `name`); remaining handlers still
  run. No retries.
- **Order only within one emit**: a batch dispatches in array order, but two
  emits are two scheduled ingests with no order between them. Use
  `emittedAt` when order matters.
- **Caught handler errors do not roll back that handler's earlier writes**
  (same transaction) — handlers must tolerate partial effects.
- **Workpool seam**: `dispatchToHandlers` (`convex/lib/eventRegistry.ts`) is
  the single place to swap inline execution for durable enqueueing
  (`@convex-dev/workpool`) when push channels need retries. Callers don't
  change.
- **TTL cleanup scaling**: per-batch janitors cost one extra function call per 100 events of an
  emitting mutation. At high event volume, replace them with an hourly cron
  sweep over the built-in `_creationTime` index (tracked as a subtask of
  OS-1123).

## Error Messages

None in v1 — the bus throws no user-facing errors (no `errors.ts` yet; add the
catalog with the first user-facing failure).
