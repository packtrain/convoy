# Scheduled thread messages

A user message that waits for a send time before it is queued on a thread
(OS-2661, epic OS-2554). An agent can wake its own thread in a week; a person
can queue a follow-up for later. A Claude or Codex run that stops at a usage limit
gets a continuation row the same way ([below](#usage-limit-continuation),
OS-2662, OS-2663), and so does one that fails on a transient API error
([below](#api-error-continuation), OS-2798).

## Scope

- `apps/web/convex/cli/scheduledMessages.ts`: `schedule`, `sendNow`, `remove`,
  `listPending`, and the internal `fire`.
- `apps/web/convex/cli/lib/cliScheduledMessagesRepo.ts`: the `cliScheduledMessages` table.
- `apps/web/convex/cli/messages.ts`: `sendForScheduledMessage`, which shares
  `sendForPullRequestWatch`'s guarded owner send.
- `apps/web/components/blocks/thread/message-queue/`: the thread view's one list of queued and scheduled messages.
- CLI `convoy threads send --at/--in`, `convoy threads scheduled`, `convoy threads unschedule`.
- MCP `send_thread_message` `sendAt`.

## Storage

Scheduled messages live in `cliScheduledMessages`, not `cliMessages`. Every
queue read treats a user message without `processedAt` as deliverable, so a
future-dated `cliMessages` row would need a filter in each of them.

| Field | Meaning |
|---|---|
| `threadId` | Target thread |
| `content` | Trimmed text, 1 to 10,000 characters. No attachments |
| `sendAt` | When it fires, Unix ms |
| `sentBy` | `{ kind: "thread", threadId }` when an agent scheduled it, `{ kind: "usageLimit" }` or `{ kind: "apiError" }` for an automatic continuation; absent for a person |
| `scheduledFunctionId` | The `ctx.scheduler.runAt` job; cleared when it fires |
| `sentAt` | Set when it fired. The row stays: OS-2662 counts fired rows for its cap |

Index `by_threadId_and_sentAt_and_sendAt`: pending rows are
`eq(threadId).eq(sentAt, undefined)`, soonest first. Index
`by_threadId_and_sentByKind_and_createdAt` (`sentBy.kind`) serves the
continuation cap.

## Rules

- **Owner only.** `schedule`, `sendNow`, `remove`, and `listPending` take the
  same auth as `send`: the thread's owner, by session or API key, with
  `cli:thread` on its project. `listPending` returns `[]` for anyone else, so the
  thread view's subscription never throws.
- **`schedule` rejects** a group or workflow run (`MESSAGE_TO_CONTAINER`), a
  workflow lane thread (the fire path skips `send`'s lane hold), content that is
  empty or over `MAX_SCHEDULED_MESSAGE_CONTENT_LENGTH` (10,000), a `sendAt` that
  is not in the future or is more than `MAX_SCHEDULE_HORIZON_MS` (a year) ahead,
  and a thread that already has `MAX_PENDING_SCHEDULED_MESSAGES` (20) pending.
  The row and length caps bound the strip's read; the horizon stays inside the
  scheduler's own five-year limit, so a far time gets a domain error.
- **`sentBy` may name the target itself, at least 5 minutes ahead.** `send`
  rejects a self-send because the next run answers it with another one
  (OS-1890). A scheduled self-send is the point of this feature, and
  `MIN_SELF_SCHEDULE_DELAY_MS` (5 minutes) keeps it from being that loop with
  no delay: at most one paid run per 5 minutes. The other sender checks (live,
  same owner, same project, not a container) still apply.
- **Firing** calls `sendForScheduledMessage`, which queues the message through
  `queueInternalMessage` as the thread owner on the thread's remembered
  model, effort, and mode, with the thread's task and pull request. It is the
  normal queued message from then on: the queued strip shows it, and the thread
  runs. The row gets `sentAt`.
- **A fire is a send.** Like any send and the Pull request watch, it releases a
  queue held by Stop or a failed run (`queueHeldAt`, OS-1374, OS-3288) and dismisses a plan waiting for
  approval. Whoever scheduled it asked for the thread to run at that time.
  An automatic continuation runs alone before that queue
  ([cli-thread-cancel-processing.md](cli-thread-cancel-processing.md#resuming-the-failed-work));
  any other scheduled message joins its end.
- **A self-scheduled message** shows a `CalendarClock` badge ("Scheduled by this
  thread's agent") with no link, instead of the "another thread's agent" link
  ([cli-thread-agent-sent-messages.md](cli-thread-agent-sent-messages.md#badge)).
- **A thread that can no longer receive** (deleted, its profile deleted, or its
  owner without `cli:thread`) gets nothing at fire time, and the row is
  deleted. These are the Pull request watch's guards
  ([pull-request-watch.md](pull-request-watch.md)).
- **Send now** cancels the job and fires inline. If the thread can no longer
  receive, it throws `SCHEDULED_MESSAGE_UNDELIVERABLE` and rolls back, and the
  job drops the row at its send time.
- **Delete** cancels the job and deletes the row.
- **No automatic cancel.** Sending another message, or the thread running, never
  deletes a scheduled message. Only Delete does. The one exception is a
  usage-limit continuation ([below](#usage-limit-continuation)).
- **Deleting a thread** cancels and deletes its pending rows (`softDeleteThread`,
  bounded by the 20-row cap). Its fired rows stay; their text is already in the
  thread's messages.

## Usage-limit continuation

When a run stops at a subscription usage limit, the server schedules "Continue
where you stopped." for after the reset, if the thread's owner turned it on.

- **Setting.** `userPreferences.continueAfterUsageLimit`, off by default. A
  switch in user settings → Agents.
- **Signal (Claude).** The CLI's Claude runner decides at the end of the run.
  It reports a usage limit only when the latest `rate_limit_event` has
  `rate_limit_info.status: "rejected"` and no `isUsingOverage: true`, and the
  last top-level assistant message (no `parent_tool_use_id`) has
  `error: "rate_limit"`. A run on extra usage, an earlier rejected window
  followed by an allowed one, or a later unrelated error is not a usage limit.
  API-key and Bedrock users get no `rate_limit_event`, so their 429s are
  capacity errors and get no continuation. `resetsAt` is that latest event's
  `resetsAt` (Unix seconds), sent in ms, or absent when it has none. The signal
  survives the SDK throwing after those messages, but not a user cancel. No
  error-text matching.
- **Signal (Codex, OS-2663).** The app-server runner reports a usage limit when
  the root turn's final error (a non-retried `error` notification or a failed
  `turn/completed`) has `codexErrorInfo: "usageLimitExceeded"` (confirmed in the
  codex-cli 0.169.0 app-server schema). It then calls `account/rateLimits/read`
  through the `/usage` reader and sends the latest `resetsAt` among windows at
  100%, across all buckets, in ms. A failed read (no ChatGPT login, timeout) or
  no exhausted window sends no `resetsAt`. A user cancel during the read wins.
  The `codex exec` transport has no structured code, so it reports none.
- **Contract.** `fail` takes an optional `failure: { reason: "usageLimit",
  resetsAt? }` (`cliRunFailureValidator`), the same for both runtimes. A backend older than CLI 0.193.0
  rejects the field; the CLI warns and calls `fail` again without it, so the run
  still fails. From CLI 0.238.0 a usage limit also carries `scope` and
  `limitResetsAt`, which decide which models the key's warning covers and
  when it lapses
  ([cli-provider-keys.md](cli-provider-keys.md#known-usage-limits-os-2974)).
- **Scheduling.** `fail` calls the internal `scheduleContinuation`.
  It writes a row with `sentBy: { kind: "usageLimit" }` at `resetsAt` plus 5
  minutes, or `now` plus 5 minutes when the reset is already past. Without a
  reset time (or one beyond the one-year horizon), the delay is 1 hour.
- **Skipped** when the setting is off, the thread is deleted, a group, or a
  workflow lane thread, a usage-limit continuation is already pending (later
  failures before the reset add nothing), the thread has 20 pending rows, or it
  is at the cap.
- **Cap.** At most 3 usage-limit continuations per thread created in the last
  24 hours, fired or pending. A row the user deleted, or one dropped at fire
  time, does not count. Past the cap the thread stays failed.
- **Dropped at fire time when the thread is no longer `failed`** (decided
  2026-11-30). The user resumed it by hand or released its held queue, so
  "Continue where you stopped." would buy a run with nothing left to do, maybe
  days later on a weekly limit. `fire` reads the thread anyway, so this costs
  no extra read. Send now still sends, since the user asked. Rows a person or
  an agent scheduled keep the no-auto-cancel rule.
- **Display.** The scheduled strip row, the fired message in the transcript,
  and the CLI's `threads messages` mark it as a usage-limit continuation: a
  `TimerReset` icon with "Usage limit", on the foreign tint
  ([cli-thread-agent-sent-messages.md](cli-thread-agent-sent-messages.md)). The
  Markdown export names the author "Convoy". Send now and Delete work as on any
  row.
- **Told to other agents** (OS-3486). While the thread is `failed` and a
  usage-limit or API-error row is pending, the subscriber's `failed` message
  names the send time
  ([thread-subscriptions.md](thread-subscriptions.md#what-convoy-sends)), and
  `convoy threads get` and MCP `get_thread` return it as `continuesAt` (the
  soonest, Unix ms). On any other status, or when the thread's
  profile is deleted, the field is absent, since Convoy drops the row at its
  send time then. A message a person or an agent scheduled doesn't count. Lists
  (`threads list`, `list_threads`) leave it out: it costs a read per failed row.
- Every thread blocked on one account fires at the same reset. Accepted for v1.
- **Continue now on another key** (OS-2837). The failed message stores the
  reason as `failureReason`, so its failure card can offer the connection's
  other keys at once, whatever the setting says. See
  [cli-thread-failed-message-actions.md](cli-thread-failed-message-actions.md#continue-now-on-another-key-os-2837).
- **Dropped when the user continues by hand** (OS-2837). `send` to a
  `failed` thread deletes its pending `usageLimit` and `apiError` rows and
  cancels their jobs, whoever sends and whichever key the message names. A
  row timed for the old key's reset would otherwise fire on the new key, and
  a new usage limit there would find a row pending and schedule nothing. Send
  now on a held queue, Retry, and edit-and-resend drop them too (OS-3288): a
  timer from the earlier failure could otherwise release a later hold. The
  read happens only on failed threads. Rows a person or an agent scheduled
  stay.
- No CLI command or MCP tool: the switch is a user setting, and an agent has
  nothing to act on.

## API-error continuation

When a run fails on a provider outage, overload, or capacity 429 (a Bedrock
503, say), the server schedules "Continue where you stopped." with backoff, if
the thread's owner turned it on. It reuses the usage-limit continuation's path;
only the signal, the delays, and the cap differ.

- **Setting.** `userPreferences.continueAfterApiError`, off by default. A
  second switch in user settings → Agents, "Continue after an API error".
- **Signal (Claude).** The result's `api_error_status` decides when Claude
  reports one: 429 or 5xx is transient, any other status is not. Without a
  status, the run must end with `terminal_reason: "api_error"` and the last
  top-level assistant message's `error` must be `unknown`, `server_error`,
  `overloaded`, or `rate_limit`. Claude Code tags a 503 or a dropped connection
  `unknown`. Login, billing, and bad-request errors share the `api_error` end,
  but their codes keep them out. A usage limit wins over this reason. A capacity
  429 that is not a usage limit (an API key, Bedrock, extra usage) is an API
  error.
- **Signal (Codex).** The root turn's final `codexErrorInfo` is
  `serverOverloaded`, `internalServerError`, or `rateLimitExceeded`, or one of
  `httpConnectionFailed`, `responseStreamConnectionFailed`,
  `responseStreamDisconnected`, `responseTooManyFailedAttempts` with no
  `httpStatusCode` or a 429 / 5xx one (codex-cli 0.169.0 app-server schema).
  `codex exec` reports none.
- **Contract.** `failure: { reason: "apiError" }` on `fail`, from CLI 0.216.0.
  An older backend rejects the reason, and the CLI's existing retry without
  `failure` still fails the run.
- **Backoff.** Attempt n waits the nth of 5, 10, 15, 15, 15, 15 minutes, where
  n counts this thread's `apiError` rows created in the last 3 hours, fired or
  pending. Past 6 the thread stays failed. No counter is stored: the rows are the
  count, read through `by_threadId_and_sentByKind_and_createdAt`.
- **Skipped** for the same reasons as the usage-limit continuation, with one
  `apiError` row pending at a time. The two kinds don't block each other.
- **Dropped at fire time when the thread is no longer `failed`**, as above.
- **Continue now on another key** shows on an API-error failure too
  (decided 2026-12-10, epic OS-2802: an overloaded provider is when another
  key helps most), and a manual send drops the pending row, as above.
- **Known gap** (accepted 2026-12-08). The count does not reset when a
  continuation succeeds, so a new error inside the 3-hour window picks up the
  ladder where it stopped instead of at 5 minutes. A reset needs a "last
  successful run" time on the thread.
- **Display.** A `ServerCrash` icon with "API error", wherever a usage-limit
  continuation shows "Usage limit". The CLI's `threads messages` prints
  "API-error continuation"; the Markdown export names the author "Convoy".

## CLI

- `convoy threads send <threadId> [content] --in <duration>` or `--at <time>`
  calls `schedule` instead of `send`. `--in` takes a whole number and one unit:
  `s`, `m`, `h`, `d`, or `w` (`30m`, `7d`). `--at` takes a full datetime,
  `YYYY-MM-DDTHH:MM[:SS]` with an optional `Z` or `±hh:mm`, on a real calendar
  day; without an offset it is the terminal's local time. A bare date is
  rejected, since `Date.parse` would read it as UTC midnight. Both together,
  `--attach`, or no text is an error. JSON output:
  `{ threadId, scheduledMessageId, sendAt }`, `sendAt` as ISO-8601.
  `--source-thread <threadId>` sets `sentBy`. An agent waking itself passes its
  own thread ID, and the 5-minute minimum applies.
- `convoy threads scheduled <threadId>` lists pending rows (`listPending`),
  `sendAt` as ISO-8601 in JSON.
- `convoy threads unschedule <scheduledMessageId>` calls `remove`.
- No `send-now` command: an agent that wants it sent now sends it.

## MCP

`send_thread_message` takes an optional `sendAt`: a full ISO-8601 datetime with
`Z` or a `±hh:mm` offset and a real calendar date
(`should.beOptionalIsoDateTimeWithZone`). No offset is rejected rather than
read as UTC, which would put an agent working from local time hours off. With it,
the handler calls `schedule` and returns
`{ scheduledMessageId, threadId, sendAt }`. `sendAt` with `runtimeCommand` or
`steer` is rejected before any write. `SOURCE_THREAD_IS_TARGET` now ends with
"To wake yourself later, pass sendAt", so an agent that tried an immediate
self-send learns the scheduled one.

No list or delete tools: the user sees and deletes rows in the thread view, and
an agent with a shell has the CLI commands.

## UI

`MessageQueue` shows queued and scheduled messages above the composer as one
bordered list named "Queued and scheduled messages". Queued rows go first, in
the order the CLI gets them, then scheduled rows by send time. Each kind keeps
its icon and actions: a queued row has `ListEnd`, Steer (or Send now on a held
queue's first row), Edit and Delete; a scheduled row has `CalendarClock`,
**Send now** and **Delete**. The transcript's "Queued until the CLI reconnects"
caption stays where it is, above the list. It belongs to the pending run, and
the header row below separates the two kinds.

Up to three rows show as they are. Past three, the list collapses behind a
header row that starts collapsed: a button styled as a row (same height,
padding and type), with a chevron and a summary such as "2 queued · 3
scheduled" that names only the kinds present. Expanded, the list still scrolls
past four and a half rows, so 20 rows don't push the composer out of view; a
cut-off row and an edge fade (`useScrollEdges`) show there is more.

A scheduled row shows the send time (the transcript footer's format, "Today" /
"Tomorrow" for the near ones, the year when it is not this year, full date and
time in its title) and the text with the queued rows' hover preview. Every row
stays on one line below `sm`: the icon, the text truncated, and Send now and
Steer with their icons only. On a scheduled row the send time and the "Usage
limit" or "API error" label move into the icon's tooltip, and a continuation row
shows its badge's icon (`TimerReset`, `ServerCrash`) instead, so the kinds still
look different. The
tooltip opens on hover, focus, and tap (Radix's tooltip ignores taps, so the
icon button opens it on click). The icon's accessible name carries the same
text ("Usage limit, scheduled for Today, 06:20 PM").

Each scheduled button's name includes the row's text. Every scheduled row's
buttons are `aria-disabled` while one action is in flight (`disabled` would
drop keyboard focus), and the acted-on row's Send now shows "Sending…" or
"Deleting…". If that row leaves before the action returns, the other rows are
free at once. When a focused row of either kind leaves (after Send now or
Delete, or because it fired, was delivered, or the CLI removed it), focus
moves to the same action on the row that took its place, or the previous one
when it was last. A scheduled row that is already gone (fired, or removed by
the CLI or an agent) deletes without an error; Send now on it says "Already
sent or deleted". `MessageQueue` owns the `listPending` subscription and
renders nothing when both kinds are empty. A read-only viewer gets no list and
no subscription.

The transcript marks a message the thread's own agent scheduled with a
`CalendarClock` and the word "Scheduled", like the "GitHub" and "Usage limit"
badges beside it.

In user settings → Agents, the "Continue after a usage limit" and "Continue
after an API error" switches come first, above the per-project start choices.
Each description is its switch's `aria-describedby`.

## Cost

- `listPending`: one subscription per open thread view, for the owner only. Each
  run reads the thread, the project permission, and at most 20 rows. It re-runs
  only when a row of that thread changes.
- `schedule`: up to 20 pending-row reads for the cap, one insert, one patch.
- Thread delete: up to 20 pending-row reads, a cancel and a delete per row.
- `fire`: one row read, the owner send's reads (thread, profile, permission),
  the message write, one patch.
- `scheduleContinuation`: only on a `fail` that carries a reason. Reads the
  thread, the owner's preferences, at most 20 pending rows, and at most 3
  (usage limit) or 6 (API error) recent continuations; one insert, one patch.
- `continuesAt`: `getSummary` and a `failed` subscription delivery read at most
  20 pending rows, only for a failed thread, and its profile when one is pending. No client subscribes to `getSummary`.
- Each switch adds a field to the existing `users.preferences.get`
  subscription; no new subscription.
