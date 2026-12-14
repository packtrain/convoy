# CLI agent bridge

`apps/cli/` bridges the Convex backend and local/remote machines. It listens for
user requests from the web UI, spawns AI code agents (Claude Code, Codex, etc.)
in JSON streaming mode, and streams their output back to the server for
rendering.

Authoritative specs: [`cli-runtime-architecture.md`](../specs/cli-runtime-architecture.md),
[`cli-message-chunks-storage.md`](../specs/cli-message-chunks-storage.md), and the
other `docs/specs/cli-*.md` files. This page is orientation only — the specs win.

## How it works

```text
Web UI (Next.js)  ←──realtime──→  Convex Backend  ←──realtime+HTTP──→  CLI Agent (Node.js)
   user sends                     stores messages,                      subscribes to pending
   message, sees                  tracks sessions,                      chats, claims chat,
   streamed output                manages lifecycle                     streams output back
```

1. User sends a message → backend creates a user message and flags the chat
   pending (`hasPendingUserMessages`)
2. CLI subscribes to `cliThreads.listPendingThreads` via a realtime query
3. CLI claims the thread (`cliThreads.claimThread`) using a lease, then fetches
   all unprocessed user messages
4. CLI snapshots those messages for a run (`cliMessages.startRunResponse`), creating one
   assistant message for streaming
5. CLI spawns the agent (e.g. `claude --output-format stream-json`) in the
   project's working directory — or, for a Workflow bash step's message
   (`scriptRequest`, always a solo run), a script runner created for that
   run (`agent/app/script-runner.ts`) runs `bash -c` there instead and
   reports a `scriptResult` with `complete`; one runner per run keeps Stop
   and claim loss scoped to their own chat (docs/specs/workflows.md → Bash
   steps)
6. Each JSON line is sent back via `cliMessages.appendRunContent`
7. On completion/failure the assistant message is finalized (`complete`/`fail`)
   and the CLI loops for newly arrived messages; the claim releases when the
   queue drains

`startRunResponse` and `appendRunContent` are the only run lifecycle mutations.
The OS-1568 compatibility aliases were removed after the storage cleanup.

## Lifecycles

```text
Message:    pending → streaming → completed
                                └→ failed (retryable)

Processing: idle → claimed → streaming → claimed → ... → idle
```

- Queue signal: `cliThreads.hasPendingUserMessages`
- Claim: `cliThreads.claimedBySessionId`, plus a lease row; see [Claim lease](#claim-lease)
- Streaming target: `activeAssistantMessageId`

### Claim lease

OS-2550. Almost every thread query reads the `cliThreads` row, so the 30 s
lease renewal must not write it.

- **Lease row.** `cliThreadClaimLeases { threadId, expiresAt }` holds the
  expiry. `claimThread` sets `claimedBySessionId` on the thread and writes the
  row; `heartbeatClaim` writes only the row. Every path that releases a claim
  (`resetThreadClaim`: release, stop, delete, disconnect, watchdog) deletes it.
  The same reset settles a `pending` thread with an empty queue to
  `completed`, so a queue emptied mid-claim can't leave it reading busy.
- **Readers.** Only claim gates in mutations read the row: `claimThread`,
  `heartbeatClaim`, `assertThreadClaimedBySession` (start, append, complete,
  fail, interaction requests, worktree ops, `consumeSteeredMessages`), steer
  availability and `streamingWatchdogTick`. No subscribed query reads it, so a
  renewal re-runs no subscription (OS-2615). `getExecutionWorkspace` reads it,
  but the CLI calls it once, not as a subscription.
- **Claim queries ignore expiry.** The CLI's two claim subscriptions,
  `isClaimActiveForSession` and `listSteerRequestedUserMessages`, check only
  `claimedBySessionId` (and `activeAssistantMessageId`). A query re-runs on
  writes, not on time, so its expiry check only fired when some other write
  re-ran it. An expired lease still ends the run: the next `heartbeatClaim`
  returns false and the CLI aborts, and the watchdog fails a streaming run
  within `STREAM_WATCHDOG_INTERVAL_MS`, which clears the claim and re-runs
  both queries. In the gap, a CLI may inject a steer that
  `consumeSteeredMessages` then rejects. The message stays queued and runs as
  the next turn, the CLI's existing "rare duplicate turn" outcome.
- **One-shot claim checks.** The CLI also calls `isClaimActiveForSession`
  once when a run errors, to choose between Stopped and Failed. From CLI
  0.203.2, a `heartbeatClaim` that returned false counts as claim lost without
  that call, so a CLI that wakes after its lease expired still sweeps the
  run's processes and acknowledges the stop. Older CLIs, and the check after a
  failed `startRunResponse`, can see `true` for an expired claim. They then
  call `messages.fail`, which rejects it, and log an error. Server state is
  the same either way.
- **Codex usage cursor.** `cliThreadCodexUsageCursors { threadId, cursor }`
  is off the thread row for the same reason. Only `appendRunContent` reads it.
- **Legacy fields.** `cliThreads.claimedAt`, `claimLeaseExpiresAt` and
  `codexUsageCursor` are no longer written. Readers fall back to them while no
  row exists, so the deploy does not drop in-flight runs. The
  `moveThreadClaimLeases` migration moves them into rows and clears them;
  OS-2621 drops the fields and the fallback.

### Thread access row

OS-2615. Every per-thread query used to load the `cliThreads` row for its
access check, so each run lifecycle write (claim, start, append fold,
complete, release, read) re-ran all of them.

- **Row.** `cliThreadAccess`, one per thread: owner, project, profile, path,
  CLI type, deleted, shared, kind, parent, workflow run, associated task,
  attached PR, PR checks marker and checklist. Lifecycle writes never change
  these fields.
- **Writes.** `cliThreadsRepo` is the only writer. Every `cliThreads` patch
  goes through `patchThreadRow`; a patch naming an access field re-syncs the
  row in the same mutation, and writes it only when a field differs. Each
  insert path writes it. A delete or unshare therefore stops reads in the same
  transaction.
- **Readers.** `getThreadAccess`, through `getAccessibleThreadAccess` and
  `getViewableThreadAccess` (`cli/lib/permissions.ts`): the cost summary,
  runtime commands, thread checklist, pending interactions, the chunk queries,
  scheduled messages (`scheduledMessages.listPending`), and the
  `cli/messages` queries that gate on `getViewableThread` (envelopes,
  `listByThread`, attachments, diff summaries, service runs). The
  share check reads a group container's access row too. Anything that shows
  status, title or claim state (`threads/core:get`, the thread lists, the two
  claim queries above) stays on `cliThreads`.
- **Legacy.** A thread with no row reads through `cliThreads`.
  The `backfillThreadAccess` migration writes the missing rows. OS-2708 drops
  the fallback once it has run in prod.
- **Drift.** A stale row is never repaired on read: the fallback covers only a
  missing one. After a rollback past OS-2615, or any write to `cliThreads`
  outside the repo (dashboard edit, import), re-run `backfillThreadAccess`
  with `reset: true`. A hard delete of a thread must delete its access row.
- **Not yet.** The thread lists still re-run on the remaining lifecycle writes
  (claim, start, complete, release, read). Stream folds no longer touch the
  row (OS-2624, below).

### Thread stream metadata row

OS-2624. The chunk-insert fold used to patch `cliThreads.metadata` with the
plan, context window, usage limits, background tasks and goal. Every thread
list and `threads/core:get` read that row, so each fold re-ran them. A
`rate_limit_event` or Codex `thread/tokenUsage/updated` changes the value on
every event, so a guard can't skip those writes.

- **Row.** `cliThreadStreamMetadata`, one per thread: `plan`,
  `contextWindow`, `usageLimits`, `backgroundTasks`, `goal`, `proposedPlan`
  and `stopConfirmation`. `metadata.cli` stays on the thread: it is written on
  send, not while streaming.
- **Writes.** `mergeThreadStreamMetadata` (`cliThreadsRepo`) is the only
  writer: the two chunk folds, the `proposedPlan` clears on send, stream end
  and claim reset, the `backgroundTasks` clear in
  `patchThreadWithStatusProjection` (only for a patch naming `isDeleted`,
  `processingState`, `activeAssistantMessageId` or `claimedBySessionId`), and
  Stop, its acknowledgement and its 15 s expiry. The first write inserts the
  row, seeded from the legacy fields.
- **Readers.** `getThreadStreamMetadata` in mutations: the folds, the `/usage`
  fallback, plan approval, the `complete` status choice and the stop paths.
  The thread view subscribes to `threads/core:getStreamMetadata`, gated on the
  access row; `useCliThread` merges it into the thread and holds loading
  until both arrive. `core:get` returns only `metadata.cli`. `getSummary`
  reads the row for `contextWindow`. Project and group summary lists read it
  only with `includeContext`, one read per ordinary row; service lists never.
- **Legacy.** A thread with no row reads the stream fields from
  `cliThreads.metadata`. The `moveThreadStreamMetadata` migration copies them
  into a row (keeping a row that already exists) and leaves `metadata` as
  `{ cli }`. A follow-up narrows the validator and drops the fallback once an
  upgrade stop lists the migration (AGENTS.md rule 24).
- **Drift.** After a rollback past OS-2624, old code reads `metadata` again,
  which the migration emptied: old threads show no plan, meter or goal until
  their next fold.

## Claiming invariants

These are strict — violating them corrupts thread state.

1. Message-level `claimed` status is **legacy only**; active claiming is
   thread-level (`cliThreads.claimThread` + lease).
2. `retry` on a failed assistant run must requeue the user messages in the run
   **and remove the failed assistant message**.
3. Any path that ends or abandons streaming must clear a stale
   `activeAssistantMessageId`.
4. For "has remaining unprocessed user messages", use the one shared helper with
   an indexed `.first()` — not repeated `.collect().length`.
5. Keep `cliMessageStatusValidator` backward-compatible with legacy stored
   statuses until an explicit migration removes them.
6. During a persisted field rename, widen the schema, backfill and verify data,
   then narrow it in a later deploy. Never remove the old field in the widening deploy.

## Session management

- **Registration** — `POST /api/agent/register` with API key auth
- **Heartbeat** — every 30s via the `cli/sessions.heartbeatByKey` mutation on
  the CLI's Convex WebSocket client; see [Online status](#online-status) and
  [Heartbeat transport](#heartbeat-transport)
- **Disconnect** — `POST /api/agent/disconnect` (handles SIGINT/SIGTERM)
- **Conflict resolution** — one live session per profile; `force=true`
  disconnects existing sessions. Only a session that heartbeated within
  `ONLINE_THRESHOLD_MS` conflicts; register disconnects an online session
  with a stale heartbeat either way.

### Heartbeat transport

OS-2551. The HTTP heartbeat costs four function calls (the action, key
validation, the session mutation, key usage); the mutation costs one.

- **Contract.** `heartbeatByKey { sessionId, apiKey }` validates the key,
  rejects `mcp-oauth` keys as `withAgentAuth` does, stamps the heartbeat row,
  and stamps `apiKeys.lastUsedAt` at most every 5 min, in one transaction. It
  returns a status instead of throwing: `ok`, `session_not_found` (deleted or
  not the key owner's) or `unauthorized` (unknown, expired or MCP-only key).
- **CLI.** `ok` reports `online`. `session_not_found` registers again
  without force (the sweep deletes a session offline for 5 min, e.g. a
  sleeping laptop). It exits with `EXIT_SESSION_REPLACED` only when the
  profile is gone or another CLI holds it. `unauthorized` is fatal with reason
  `auth-rejected`. A thrown call reports `retrying` with the error text, and
  so does an unknown status. A call with no reply in 5 s reports `retrying`,
  but its reply still counts when it lands, so a late `session_not_found`
  is still acted on. A reply after shutdown is ignored.
- **One in flight.** The Convex client queues a mutation while its WebSocket
  reconnects and resends every queued one on reconnect. A tick skips the call
  while the last heartbeat is unsettled, so an outage queues one heartbeat,
  not one per 30 s.
- **Reconnects.** Nothing relied on the heartbeat
  being a separate HTTP connection: thread subscriptions and claim
  heartbeats ride the same socket, so a CLI whose socket is down cannot work
  anyway. The session shows offline only if the reconnect outlasts the
  sweep's `ONLINE_THRESHOLD_MS`, as a failing HTTP heartbeat would.
- **No HTTP route.** OS-2627 removed `POST /api/agent/heartbeat` and raised
  `MIN_SUPPORTED_CLI_VERSION` to 0.183.0, the first CLI that sends
  `heartbeatByKey`. A CLI against a backend without `heartbeatByKey` reports
  `retrying` with "Could not find public function" on every tick and goes
  offline after `ONLINE_THRESHOLD_MS`.

### Online status

OS-2549. A heartbeat must not re-run any subscription, so it never writes a
`cliSessions` row.

- **Heartbeat row.** The heartbeat stamps `cliSessionHeartbeats { sessionId,
  lastHeartbeatAt }`. A row exists only while its session is online. Only
  liveness code reads it: the stream watchdog (`streamingWatchdogTick`), the
  register conflict check, and the offline sweep.
- **Stored state.** `cliSessions.isOnline` changes only on connect, disconnect
  and the sweep. Every web, CLI and MCP reader (`profiles.get`,
  `profiles.listByProject`, `sessions.listByProject`, thread summaries,
  `listPendingByThread`, workflow dispatch) reads it through the
  `by_profile_and_isOnline` / `by_user_and_isOnline` indexes, never a
  timestamp, so no query depends on `Date.now()`. `profiles.listByProject`
  reads only the caller's own profiles' sessions.
- **Offline sweep.** A cron runs `cli/sessions.sweepOfflineSessions` every
  30 s. It takes heartbeat rows older than `ONLINE_THRESHOLD_MS` from
  `by_lastHeartbeatAt`, sets their session `isOnline: false` with an
  `offlineAt` stamp, and deletes the row. It then runs `disconnectSession` on
  sessions offline longer than `VISIBLE_THRESHOLD_MS`, which deletes them and
  releases their claims. An idle run reads nothing, and it never touches a
  healthy heartbeat row. Each phase handles at most `OFFLINE_SWEEP_BATCH`
  rows per tick.
- **Coming back.** A swept session that heartbeats again (laptop woke up)
  gets its row back and flips online without re-registering.
- **Latency.** A killed CLI shows offline 60–90 s after its last heartbeat.
  Drop the cron to 15 s if that needs to be tighter.
- **Why a cron.** A per-session scheduled check is a self-rescheduling chain:
  one thrown tick or dropped deploy leaves that session online forever, and
  it needs a stored scheduled-function id deduped on every reconnect. The
  cron costs about 86K calls a month however many CLIs are connected.
- **Legacy rows.** Rows from before OS-2549 have no `isOnline`. Readers
  treat them as offline until their CLI heartbeats. Liveness gates fall back
  to their legacy `lastHeartbeatAt`, so the deploy does not fail a run whose
  CLI has not heartbeated yet. The `migrateLegacySessionHeartbeats` migration
  moves a fresh legacy heartbeat into `cliSessionHeartbeats` and marks the
  session online. It marks stale ones offline, and the sweep deletes them.
  `cliSessions.lastHeartbeatAt` is no longer written; drop it, and the
  fallback, once the migration has run in prod.

## Profile-based configuration

Stored in `~/.config/convoy/config.toml`. Each profile maps to a user+project
and may have multiple paths (monorepos, worktrees).

Resolution priority: `--profile` flag → `CONVOY_PROFILE` env → path match (cwd)
→ `default_profile`.

## Chunk storage & client rendering

Streamed chunks are stored as **`cliMessageChunks` rows**, not inline on the
message. `appendRunContent` rejects assistant messages that still carry legacy
inline `content` ("Legacy assistant inline content is not supported"); the
`content[]` array on `cliMessages` remains only for legacy rows and user
messages.

Each chunk row carries a `normalizedEvent` computed at insert time
(`convex/cli/lib/chunks/normalizedEvents.ts`), a `CliNormalizedEvent` union:
`text`, `reasoning`, `tool-input`, `tool-output`, `tool-error`, `metadata`,
`warning`, `unknown`.

The client pages older history via `cli.messageChunks.listWindowByThread` and
subscribes to new chunks via `cli.messageChunks.listLiveByThread` (delta cursor). The UI stream layer (`lib/cli-stream-ui/`) turns normalized events into
AI SDK `UIMessage` parts:

- `event-store.ts` — snapshot + delta merge with dedup
- `composer.ts` — maps `CliNormalizedEvent` → `TextUIPart` / `ReasoningUIPart` /
  `DynamicToolUIPart`
- `recovery.ts` — rebootstrap detection

`useCliMessages` subscribes to both message envelopes (pagination) and normalized
chunks (bootstrap/delta via `useReducer`), exposing
`assistantRenderById: Map<messageId, ComposerMessageState>`.
`AssistantCliMessage` renders `ComposerMessageState.parts` through the part
renderer registry.

## Adding a new CLI type

Each agent type has a `cliType` slug.

1. Add/update backend runtime behavior under
   `apps/web/convex/cli/lib/runtimes/` and register it in that folder's
   `registry.ts`
2. Add/update frontend runtime UI metadata under `apps/web/lib/cli-runtime-ui/`
3. Keep specialized behavior inside the runtime's own folder/file rather than
   scattering conditionals across top-level modules
4. If CLI execution support is needed, add an executor modeled on
   `claude-code.ts` in `apps/cli`
5. Update or create the spec in `docs/specs/` covering that type's behavior and
   user-visible rules
6. New CLI types must **not** require edits to top-level Convex modules like
   `convex/http.ts` — those delegate through the runtime subsystem

Remember to bump `apps/cli/package.json` for any `apps/cli` change.

## Key files

| File | Purpose |
|---|---|
| `src/agent/agent-runner.ts` | Orchestrates registration, heartbeat, message subscription, shutdown |
| `src/agent/claude-code.ts` | Spawns Claude Code subprocess, yields JSON stream chunks |
| `src/agent/message-handler.ts` | FIFO queue processing claimed chats sequentially in run loops |
| `src/commands/connect.ts` | `convoy connect` — starts the long-running agent |
| `src/commands/setup.ts` | Interactive setup wizard (URL → API key → project → profile) |
| `src/lib/config/` | Profile TOML config system (read/write/resolve) |

## Backend tables

| Table | Purpose |
|---|---|
| `cliSessions` | CLI connections (one per process) with stored online state |
| `cliSessionHeartbeats` | The 30 s heartbeat, one row per online session; liveness code only |
| `cliProfiles` | User+project identity with hostname, paths, git remote URLs |
| `cliThreads` | Chat threads with queue flags, claim identity, processing status |
| `cliThreadClaimLeases` | A claimed thread's lease expiry, renewed every 30 s; claim gates only |
| `cliThreadCodexUsageCursors` | A Codex thread's cumulative-usage cursor; `appendRunContent` only |
| `cliThreadAccess` | A thread's access and binding fields; per-thread queries gate on it |
| `cliThreadStreamMetadata` | Stream-folded thread state (plan, context, usage, goal, stop); `getStreamMetadata` |
| `cliMessages` | User/assistant message envelopes and run processing markers |
| `cliMessageChunks` | Streamed chunk rows with `normalizedEvent` (the render source) |

## CLI commands

```bash
convoy              # Smart default: setup if new, connect if profile matches
convoy setup        # Interactive setup wizard
convoy connect      # Start long-running agent connection
convoy config list  # List all profiles
convoy config show  # Show resolved profile for current directory
convoy paths list   # List paths for resolved profile
convoy paths add    # Add path to profile
convoy status       # Show configuration and connection status
```
