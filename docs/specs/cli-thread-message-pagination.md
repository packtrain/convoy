# CLI Thread Message Pagination Specification

This document defines how thread detail loads and reveals older CLI messages.

## Scope

- `apps/web/lib/threads/hooks/use-cli-messages.ts`
- `apps/web/convex/cli/messages.ts` (`listLiveEnvelopesByThread`, `listEnvelopesByThread`)
- `apps/web/convex/cli/messageChunks.ts` (`getThreadBootstrap`, `listWindowByThread`, `listLiveByThread`)
- `apps/web/components/blocks/thread/workspace/thread-workspace.tsx`
- `apps/web/components/blocks/thread/thread-view/use-thread-detail-message-visibility.ts`

## Data Loading Rules

Envelopes come from two sources, merged into one list keyed by message id
(OS-3188):

- **The live end**, one subscription: `cli.messages.listLiveEnvelopesByThread`
  returns every envelope created at or after an anchor `createdAt` (see Live
  End). Finished messages before the anchor never change, so they don't sit
  in a live query.
- **History**, read once with `useConvex().query`, never subscribed:
  - On open, one one-time `cli.messageChunks.getThreadBootstrap` read returns
    both the newest chunk window and the bounded newest envelopes under one
    auth check (OS-3193). When older chunks exist, it reads only enough
    envelopes to cover the loaded chunk window plus the live end (at least 15,
    capped at `ENVELOPE_WINDOW_LIMIT = 50`, widening to 50 if a loaded chunk's
    envelope or the latest processed user message sits deeper). They place the
    anchor, seed the initial live end so first paint does not wait for
    `listLiveEnvelopesByThread`, and store the finished messages before the
    anchor as history. `ThreadRoutePreloader` starts this read from
    `OrganizationLayout` as soon as auth is ready and hands the in-flight
    promise to `useCliMessages`.
  - Each older page: the chunk window before the chunk cursor
    (`listWindowByThread` with `before`), then envelope pages down from the
    oldest loaded envelope (`listEnvelopesByThread` with `upTo`, 50 each)
    until every loaded row has its envelope. Once no older chunks remain, it
    reads the envelopes left too, so the start marker never hides a chunkless
    message. At most 4 envelope pages per request; the next click continues.
  - The two axes don't end together: the newest 50 envelopes and the newest
    chunk window can cover different messages (chunkless ones shift them).
    So envelopes continue from the oldest loaded envelope, not from the chunk
    cursor, and every loaded row without an envelope counts as missing.
    Starting at the chunk cursor skipped a message whose rows were loaded
    and whose envelope was older than the first page (review, round 1).
  - `upTo` is inclusive, so a message created in the same millisecond as the
    oldest loaded one is read too; the client drops the ones it has. A page
    adds no envelope only when 50 siblings share one millisecond; paging
    stops there.
  - A continuation inside one long reply reads no envelope: its message is
    loaded.
- History holds only envelopes older than the anchor; the live result owns
  the rest. A message in both shows once, and a message missing from the live
  result was deleted.
- Envelope payloads stay small, since the live result re-runs on every write
  to a message in it:
  - `attachments` carry **metadata only**; signed storage URLs are resolved
    on demand by a one-shot `cli.messages.getMessageAttachmentUrls` read,
    when a message with images scrolls into view or on first click of a file.
  - `diffSummary` is a **compact preview** — refs, roll-up `additions` /
    `deletions`, the true `fileCount`, and the leading file rows
    (`DIFF_SUMMARY_PREVIEW_FILES = 5`). The full file list comes from
    `cli.messages.getRunDiffSummary` when a Changes card is expanded.
- The live query used to be "the newest 50", so every message write re-read
  50 envelopes (OS-1719), and a message older than the 50 could not be
  reached at all (OS-1600). A chunk flush writes no message doc (OS-1729), so
  the live end re-runs once per message write.
- Initial chunks come from the same one-time `getThreadBootstrap` read, so
  `listWindowByThread` is never subscribed on open (only called one-time for
  older pages).
- After bootstrap, keep one `api.cli.messageChunks.listLiveByThread`
  subscription with `after: null` and an initial six-row limit. After the first
  batch, request the largest batch seen since bootstrap plus one overlap
  row, capped at six. A stream of single-row updates resends one old row,
  and alternating batch sizes cannot keep changing the subscription.
  Find the last applied cursor in the tail by matching
  `(createdAt, messageId, chunkOrder)` and apply only later rows.
- If the cursor falls outside the tail, keep the tail subscribed and read
  forward from the cursor in pages of 200 until the streams overlap. A
  deleted cursor triggers the existing rebootstrap without clearing the
  visible transcript. An empty thread takes its first rows directly from the
  tail. If that first tail is full, rebootstrap because earlier rows may
  already have fallen outside it. This changes only browser reads and adds
  no CLI action.
- The client requests chunk rows in batches of 50. The message-aligned backend
  window extends that batch until it covers 10 complete messages (subject to
  its bounded chunk-read budget), for both the initial load and each older
  history request.
- When the user requests older history, the client loads successive older
  pages (one-time, as above) using the returned `before`
  cursor. It stops when a page adds a new message ID, history ends, the
  cursor stops moving backwards, or five pages have loaded.
  Same-message additions do not stop the request, since they can remain inside
  an existing collapsed tool group. This continuation runs only after a click.
- The five-page limit bounds total work per click while preserving backend query
  limits. When it pauses a request, show `More history remains. Continue loading`.
  Another click starts a fresh budget from the last cursor. Thread changes and
  live-stream resets discard the pending request. Query errors use the existing
  query error boundary; no further pages are requested after an error.
- The client must not automatically drain every remaining older chunk window on mount.
- A failed one-time read is thrown while rendering, so it reaches the same
  query error boundary a failed subscription does.
- State belongs to one thread. Until a thread change resets it, the hook
  renders the empty state, so the previous thread's transcript never shows
  under the new id and its anchor or cursors never drive a read.
- The hook exposes explicit older-history state:
  - `hasOlderChunks` — more history is fetchable, back to message 1: older
    chunk pages, or envelopes not read yet
  - `hasOlderEnvelopes` — some envelopes above the loaded ones are not read yet
  - `isLoadingOlderChunks`
  - `olderHistoryStalled` — the page in flight has not answered for 10 seconds
    (Stalled Request); `isLoadingOlderChunks` stays true
  - `loadOlderChunks()` — a chunk page while chunks remain, then the
    envelopes left; a no-op when nothing is, or while a page loads. On a
    stalled page it asks for that page again
  - `releaseHistory(oldestShownId)` — see Data window

## Thread Detail Rendering Rules

- Thread detail renders visible messages oldest-first.
- A message becomes visible when:
  - one or more of its chunk rows are in the current loaded chunk window, or
  - it is the latest assistant message in `pending`, `streaming`, or `failed` status and still has no loaded chunks.
- User envelopes, task pills, and attachments do not create visible history rows on their own; if a user message has no loaded chunks, it remains hidden.
- Completed zero-output assistant envelopes do not render.
- The thread must not render envelope-only holes inside the visible history; if loaded chunks currently cover messages `3,4`, the UI shows `3,4`, not `1,4`.
- A message cut by the chunk window hides its unanchored task groups (OS-2285).
  The composer files sub-agent events under the `Agent`/`Task` call that
  launched them, and background task notices under the tool call that started
  them. When that call is above the loaded window, the event used to open its own
  top-level group, so a background agent's activity rendered as loose rows in the
  main transcript until "Show more" rebuilt the message.
  - Cut means the oldest loaded message, while older chunks remain in the window
    and its first loaded row is not `chunkOrder` 0. Only that message can be cut,
    because the loaded rows are a suffix of the thread's chunk order.
  - Unanchored means a top-level Claude task group keyed on a `tool_use_id`
    whose tool call has not loaded (no `taskTool`). The Codex agent group and
    groups keyed on a bare `task_id` are never hidden.
  - The groups are hidden in the view only (`withoutUnanchoredTaskGroups`). The
    composer keeps them, and loading older chunks rebuilds the message so they
    nest under their accordion. A fully loaded message renders every group, so
    an orphan notice for an agent launched in an earlier message still shows.
  - Hiding may leave a cut message with no visible parts. That is accepted:
    the top cut is still shown, and history is not drained on mount.
- The top cut is shown when either:
  - already loaded rows are hidden by the live window (below), or
  - more history is fetchable (`hasOlderChunks`).
- Once a cut was shown and history reaches message 1, the cut becomes the
  start marker (Show More).

## Live End

The live envelope query starts at an anchor, the `createdAt` of the oldest
message that can still change:

- **Unfinished:** a user message with no `processedAt` (queued or held), a
  reply still pending or streaming, or a failed reply that is the newest
  message: retry, which deletes it, is offered only there. An older failed
  reply is finished, so it can't hold the anchor back.
- **The latest processed user message**, since edit-last rewrites it and
  deletes its replies. Processed, so removing the held or queued messages
  behind it never makes a message outside the live end editable.
- **The rest of their runs:** edit-last and retry return a run's grouped
  prompts to the queue, so messages that share a `runId` with one above
  start the live end with them.
- None of these (no user message yet): the newest message. No messages at
  all: 0, the whole thread.

The live end covers the running reply, queued and held messages, steers,
edit-last and retry, and new messages from another tab, a teammate, an agent
or the CLI: each is created after the anchor or is one of the messages above.

- **Re-anchoring.** When a live result holds 10 or more finished messages
  before its own live-end start (`REANCHOR_AFTER`), the client moves the
  anchor there. The messages passed move to history with their last-known
  envelope and chunks; nothing is read. The live result then holds the
  current turn plus fewer than 10 finished messages. The threshold is not yet
  measured with the OS-3173 replay: each move costs one re-subscription that
  reads the new live result once, so a lower threshold trades smaller
  re-runs for more of them.
- Until the moved query's first result lands, the old result, cut at the new
  anchor, stays on screen, so nothing blinks.
- **Cap.** The live query reads at most `ENVELOPE_WINDOW_LIMIT` messages and
  reports `capped`. A capped result moves the anchor to its oldest message.
  The client may never have seen what it skipped (a tab away while more than
  50 messages arrived), so it reads that range once, newest first, with
  `listEnvelopesByThread` (`upTo`) down to the old anchor, at most 20 pages.
  Messages tied with the oldest row may only have left the cap, so they are
  never taken for deleted; the next result, from the new anchor, has them.
- **Deletion.** An envelope missing from the live result that was at or after
  its anchor (or newer than its oldest row when capped) was deleted. Its rows and
  composed state go (`releaseMessages`), unless a re-bootstrap is pending
  (OS-1434).


## Live Window Rule

The list mounts a window of **own rows** that slides by row at the live end
(OS-3176). An own row is a message that draws a row of its own
(`rendersAsOwnRow`): an inline steer rides inside its reply, and a queued or
held message sits in the composer strip while the queue shows there. Neither
takes a slot, so a steer or a message queued behind the run never moves the
window. Parts don't count either: one oversized reply is one row, bounded
inside by the Oversized Reply Rule. The old 100-part budget cut that reply
whole as soon as a short follow-up arrived (OS-3173).

- **Size.** At least the newest 10 own rows, plus older loaded rows until the
  rows reach one viewport above the visible one, capped at 30
  (`useThreadDetailMessageVisibility`). A sizing pass reads each mounted row's
  height to the next row's top, so the gap and any divider count. It runs two
  frames after the change that triggered it, reading the latest committed
  rows: in the commit itself a new row is still `content-visibility`'s 240 px
  placeholder. It is scheduled once per trigger, so streamed renders between
  the frames can't postpone it, and a Show more click in between keeps its
  rows. A row never measured
  counts as 84 px, the short-row height OS-3174 measured, and one second pass
  reads the rows the first one mounted. Rows sized late sit above the
  viewport, so nothing visible moves.
- Measured on the OS-3174 short fixture: 14 rows at 1440×1000 (cut 918 px
  above a 729 px transcript), 10 at 390×844 (1,230 px above 553 px), 28 at
  1440×2000 (1,542 px above 1,729 px). On the tall layout the cut is a little
  under one viewport: rows above the viewport shrink once they render.
- **Only loaded history fills it.** Sizing never fetches a page. With fewer
  loaded rows the window shows them all.
- **When it moves.** Only an appended own row moves it: a send, a reply's
  first row, a queued message being picked up, an agent's message. If the
  view follows the live end (the stick-to-bottom lock holds), the window then
  slides back to its live size and the oldest rows unmount. While the reader
  is scrolled away no row leaves the window: new rows join it. A new row is counted while rendering, so the
  top never drops for a frame before the slide is decided. Streamed parts, a
  growing reply and envelope updates don't move it.
- **Resize.** A scroller that grows (`ResizeObserver`) grows the live window
  from loaded rows, unless rows are revealed or the reader is away. Rows
  loading above a window that ran out of loaded rows (the open, in pieces) grow
  it too. Neither ever shrinks it: the composer strip taking space, or rows
  released above it, unmounts nothing.
- **Revealed rows** stay through every pass until an append or the reader's
  return slides them out: a pass that changes the live size keeps the shown range.
- An append is detected commit to commit, so a pass that frames delayed (a
  background tab) still slides even if the row it last saw was released or
  deleted. The slide calls `releaseHistory()` (Data window).
- **Edit and retry.** A rewritten last message replaces the newest row. It is
  not a new row: the window keeps its size, revealed rows included.
- **Below the viewport.** At the live end there is nothing below. Away from
  it, see Reading Position.
- **Row state.** An unmounted row loses its local UI state: a diff card, tool
  group or sub-agent card it shows again comes back collapsed.
- The window is per thread and resets when the thread changes or the view
  remounts.

### Reads a row makes

A row that unmounts and mounts again must not read again: before, a revealed
row stayed mounted for the life of the view, so each of these ran once.
`TranscriptReadCacheProvider` (one per `ThreadView`) keeps their results for
the view, capped at 200 entries:

- `ResponseAttachments`' one-shot `getMessageAttachmentUrls`, keyed by the
  message and its ordered attachment ids;
- the sent-message text's hover read of the same query, now one-shot too;
- an automation badge's `getName`, read once per view inside a thread view
  (the queue strip's badge stays subscribed). A rename or deletion after that
  read shows when the thread reopens: one subscription per automation above
  the rows costs more than the rare stale name.
- the fork divider's one-shot read of its parent thread;
- a check result's files (`getFileUrls`), keyed by the result and its ordered
  file ids under their own scope (`cacheScope`), since they read through the
  task, not the message.

A read still in flight when its row unmounts keeps going: the cache holds the
promise, stores the result, and a remount waits for it (`cachedRead`,
`useCachedRead`). A failed read is dropped, so a retry reads again. The sent-message read is keyed
by the message and its ordered attachment ids, since edit-last keeps the id
and can swap the files.

Reads a click starts (`getRunDiffSummary` on expanding a Changes card) run
again only on a new click. `listLinkTargets` is one org-wide subscription
shared with the composer. A read-only viewer has no composer, so when every
user row in view is unmounted or far, the subscription ends and the next
user row starts it again. Rows have unmounted that way since the live window
(OS-3176); far rows make it likelier while reading a very long reply.

### Data window

The DOM window is smaller than the client cache, so revisiting a row evicted
from the DOM costs no read: its chunks, composed state and envelope stay
loaded.

- History pages stay loaded while the reader pages through them. When the
  live window slides back to its live size at the live end (an append while
  following, or the reader's return), the view calls
  `releaseHistory(oldestShownId)`. It keeps the newest 50 envelopes
  (`HISTORY_CACHE_MESSAGES`), chunkless ones included, and every message from
  the oldest shown row on, and releases the older ones: their rows, dedup
  keys and composed state, and their envelopes. Counting chunk-backed
  messages alone let chunkless history grow without bound, and queued or
  inline messages could push a shown row out (review, round 1).
- A message whose rows stay keeps its envelope, so no loaded row loses it.
- Released rows are always a prefix of the loaded rows whose messages end
  inside it, so paging back from the first kept row reaches every one again.
  A message whose rows straddle the cut (a long reply with a steer inside)
  keeps everything older than it.
- The older-history cursor moves to the first kept row and the cut offers
  Show earlier messages again. A released page is read again only if the
  reader pages back to it.
- Nothing is released while the reader is away, during a history request or
  a gap fill, or while a re-bootstrap is pending (OS-1434).
- Retained chunks and composed states plateau at 50 messages: after 100, 300
  or 500 more single-chunk completions at the live end a thread keeps 50 of
  each. Before OS-3176 they grew by one per message for the life of the view.
- Earlier, a message left the cache when it aged out of the newest-50 envelope
  window, so `RELEASE_ROLLBACK_MESSAGES` kept 10 below the window for edit and
  retry. Messages no longer age out: one leaves the live result only when it
  is deleted, and history leaves only on release.
- The last window and live query results are held through a `WeakRef`, so a
  retired page's raw rows can be collected once the store drops them.
- Stored history is untouched. The live cursor, the queue's by-id read
  (OS-2422) and the usage and context-window snapshots are unaffected.

## Reading Position

While the reader is away from the live end (the stick-to-bottom lock is off),
the row they read stays where it is, and the shown rows stay bounded (OS-3177).

- **Anchor.** `KeepReaderAnchored` (in `thread-message-list.tsx`) keeps the
  row at the top of the viewport in place, measured from the scroller's top.
  It descends into a reply's rows, then an open tool group's or agent card's
  tools, while the first one below the viewport top is on screen
  (`OffscreenRows` rows are flat siblings). So a page loading into a reply,
  or tools joining a group's front, keeps the rows being read in place and
  moves the reply's or group's header up. When the row being read goes (its
  group collapses), the nearest row enclosing it that is still there holds
  the view, then the next message row. Descending only into a row that
  straddles the top stopped at the reply when its first row started just
  below it, and the reader jumped by the whole page.
- It is picked on each scroll the reader makes. A key, find or programmatic
  scroll moves `scrollTop` a frame before its scroll event, so a correction
  keeps whatever the reader scrolled since the anchor was measured and makes
  up only the rows' shift. Correcting the whole shift reverted Home, End and
  PageUp mid-animation once far rows existed (UX review, round 1). A drop
  to the end of the scroller is the browser clamping after rows above shrank
  the content, so it is not counted as the reader's. A correction that
  included the reader's scroll picks the anchor again where the reader is,
  since its scroll event then reads as the correction's own. The
  scroller sets `overflow-anchor: none` while this runs: the correction covers
  every shift, as in WKWebView, and Chromium's own adjustment would look like
  a reader scroll. When the content resizes, or
  the list's rows or far rows change (a row leaving above and one joining
  below keep the content's size), the scroller moves by the anchor's shift.
  The row read keeps its target, and its fallbacks are measured again, so
  they follow growth below the reading point. The anchor is picked again only
  after a handover, or when it is a message row whose own rows have rendered
  (a far reply the reader jumped into). Picking after every correction chose
  rows that had just mounted at their 240 px placeholder; when they settled,
  the reader moved 164 px.
  That covers every change above the reader: Show more, a
  history page, a reply's rows settling from their 32 px estimate, the fork
  prefix's cut, far rows. Growth below the reader (a streaming reply, new
  turns) moves nothing. It replaced two mechanisms: holding the distance from
  the bottom during a Show more load, and the `OffscreenRows` fallback for
  browsers without `overflow-anchor`.
- Holding the distance from the bottom moved the reader by every streamed
  batch while a page loaded, and Chromium's own anchoring missed a
  same-reply page: prepended tool rows render at their 32 px estimate, then
  settle at 20. On the OS-3174 600-tool fixture the reader moved 228 px
  (180 px at 390×844), and 20–268 px while the reply streamed. A correction
  is read after layout, before paint.
- OS-3182's 30,000–41,000 px figures were the harness, not the app: it set
  `scrollTop` while a stream resized the content, which doesn't escape the
  stick-to-bottom lock, and it tracked an element whose top stays put while
  rows load inside it. A wheel, touch or key scroll escapes the lock.
- **Rows above the reader stay.** A row used to leave while it was read, when a
  new turn moved the newest-50 envelope window past it. History is now
  released only at the live end (Data window), so a row leaves above the
  reader only when its message is deleted.
- **Far rows.** While the reader is away and more than 30 rows are shown
  (Show more, or rows arriving), the shown rows that render are the visible
  ones, then the nearest within one viewport above or below, up to 30
  (`farRows`). The others render as an empty row at their measured height,
  same element, so the layout and the stick-to-bottom geometry don't change.
  A visible row is never far, and neither is a row holding an open
  disclosure (`aria-expanded="true"`: a tool group, an expanded Changes
  card), unsent form state (`data-holds-row`: an unanswered question), the
  selection, or the edit-last form. The same rule holds an oversized reply's
  rows (`holdsRow`).
  Each scroll re-places them in the next frame, and again 2 ms later, after
  stick-to-bottom updates its lock. A content resize while away (a group
  collapsing) re-places them too.
- A row back from far keeps its far height as its `content-visibility`
  placeholder (`contain-intrinsic-size: auto <height>`), not 240 px. With
  240 px, rows coming back above the reader grew, the anchor corrected, the
  next reader pass sent them far again and they shrank: a jump into revealed
  history flipped between two positions every frame (UX review, round 2).
  Heights are kept only for shown rows.
- A far row's height is its placeholder's, possibly a stale or 240 px
  `content-visibility` one, so the live window sizing treats it as never
  measured and measures it again once it renders.
- The reader pass commits its far rows in the frame that placed them
  (`flushSync`), before it paints; left to React's scheduler, a jump of more
  than a viewport painted its rows empty for a frame.
- Known costs: find-in-page, select-all and copy can't see far rows.
- The fork prefix (cli-thread-fork.md) is outside this bound: it renders
  only while the host shows its whole loaded history, is read once, and
  grows only by its own Show more.
- **Return.** Back at the live end (the lock holds again: the scroll button,
  or scrolling to the bottom) the window slides to its live size, as an
  append would, and far rows render again. A revealed row that holds (an
  unanswered question's draft, an open group) keeps the window until the
  next append, which slides it as before (Row state). A reader who never left, in a
  thread too short to scroll, keeps Show more's rows until the next append.
- Nothing here reads data: far rows keep their chunks and composed state
  (Data window), and Show more's fetch rule is unchanged. A history click
  still loads at most five pages and stops at the first page that adds a
  message.
- Print renders far rows too (`cli-thread-print.md`). A text part mounted
  for the print renders its Markdown at once instead of after a transition,
  since the clone is copied right away.
- Measured on the OS-3174 fixtures (Chromium, 1440×1000 and 390×844, 3 runs
  each): the reader's row moved 0 px on Show more, on same-reply pages with
  and without streaming, and while 20 turns or a streamed reply arrived below.
  With history paged in, 6–19 of 50 shown rows render; back at the live end,
  10–13. Convex traffic is unchanged (OS-3177 report).

## Show More

- Clicking the cut:
  - reveals 10 more loaded rows when the window hides any, without a fetch,
    so paging through loaded history never pays for a page nobody asked for;
  - otherwise requests the next older chunk window, replaces the cut with a
    skeleton, and reserves 10 rows so the page's messages show when it lands.
- Revealed rows stay until the next appended row arrives while the view
  follows the live end, or the reader returns to it; then the window slides
  back to its live size.
  Clicking again reveals them from the loaded cache and the read cache above,
  without a read.
- The skeleton's request marker covers the click's render, before the request
  is loading. It clears for good when that loading cycle ends, finished or
  cancelled by a live reset, or when the chunk count grows or history runs out.
  A later, smaller re-bootstrap cannot bring it back.
- The view stays where it was. Older rows load above it and the user scrolls
  up to them; the scroller is not moved to their top (OS-2170). The reader's
  row is anchored (Reading Position), so growth above the viewport does not
  shift it. The fork prefix's cut (cli-thread-fork.md) shares the scroller and
  gets the same behavior.
- The skeleton remains while an older-history request is in flight, until it
  stalls (Stalled Request).
- The local optimistic flag covers the initial click until chunks arrive. The
  hook keeps `isLoadingOlderChunks` true throughout the continuation, so an
  intermediate same-message page does not remove the skeleton.
- Top cut labels:
  - `Show earlier messages` when loaded rows are hidden by the live window, or
    older chunk pages are available. Reveal and fetch share the label: to the
    reader it is one control. The fork prefix's cut uses it too.
  - `Start of thread` once the thread's first message is loaded and shown,
    where a cut stood before. A **static marker, not a button**; the hook
    reports `isOlderMessagesCutActionable: false`. A thread short enough to
    load whole never showed a cut and shows no marker. A fork's prefix
    (cli-thread-fork.md) carries the earlier history, so the marker gives way
    to it.
  - The old `Beginning of loaded history` marker said that history above the
    newest 50 envelopes could not be reached. Paging now reaches message 1.
- Focus follows the cut: a focused button that turns into the skeleton moves
  focus to it (`role="status"`, "Loading earlier messages"), and back to the
  button or to the end marker when the page lands, without scrolling. When
  the last page leaves no cut, the first row of the cut's own list takes focus
  (`tabIndex=-1` until it loses it), so a fork prefix keeps it too. The count
  is the rows now above the row that was first when the click came, so a turn
  arriving during the load, or a page that only extends a reply, isn't
  counted. When the fork prefix walks to the next ancestor, the new list's
  cut doesn't announce: the old list keeps focus on its first row. The rows
  a click showed are announced politely ("10 earlier messages shown"). Focus
  stays on the button after a reveal, above the viewport, so the next Tab
  reaches the oldest revealed row.

### Stalled Request

A dropped connection or a query that never answers used to leave the skeleton
up for good (OS-3187).

- When a page has not answered for 10 seconds (`HISTORY_STALL_MS`), the cut
  replaces the skeleton with one button, `Earlier messages are taking too long.
  Retry`. A shorter wait keeps the skeleton. The clock restarts for each page
  of a continuation.
- The request stays open. If the page arrives, for example after the browser
  reconnects, it shows as usual and the button goes.
- Retry shows the skeleton again and asks for the same page. The five-page
  budget carries on from where it was. A retry that hangs stalls again after
  10 seconds.
- Retry drops the hung read before it sends a new one (`cancellableReads`).
  The Convex client joins identical queries in flight, and `query()` has no
  cancel, so calling it again would wait on the same hung request. Leaving the
  thread drops the read too.
- While the browser is offline, Retry can't send anything. The new read goes
  out when the Convex client reconnects, which it does by itself.
- If a new turn slid loaded rows out of the window meanwhile, the cut offers
  `Show earlier messages` first, since those rows need no request.
- A polite announcement says "Earlier messages are taking too long to load",
  and focus on the skeleton moves to the button.
- The fork prefix's cut does the same (`cli-thread-fork.md`). The first load of
  a thread, or of a fork's parent, has no stalled state.

## Streaming Re-render Rule

While a reply streams, a completed reply's `AssistantCliMessage` (memoized)
must not re-render on a chunk-only update (OS-3175). Every prop it receives
keeps its identity unless the state it shows changed:

- Transcript handlers are stable. `useThreadDraft` returns a memoized
  `setDraft`/`clearDraft`; a fresh arrow per render used to give
  `onPlanDecision` a new identity on every chunk, re-rendering every reply.
- `submittedAskUserQuestionResponses` comes from `useAskUserQuestionResponses`,
  keyed by the response texts. `userTextById` is rebuilt on every chunk, so a
  memo on it handed every reply a new map.
- A chunk-only update leaves `envelopes` alone: a live run advances its stream
  head row, not the message (OS-1729).
- An envelope result (a reply starting or completing) keeps the object of
  every envelope whose content did not change, compared by JSON, so a
  completed reply's `attachments` and `diffSummary` keep their identity
  (OS-3191).
- `getSteeredUserMessage` is keyed by the user envelopes that carry files
  (`attachments` or `artifacts`), so it changes only when one of those does.
- The cut oldest message (see above) is filtered once per source state
  (`withoutUnanchoredTaskGroups`), so another reply's chunk keeps its identity.

These shared-state changes still re-render every mounted reply, and are
expected to:

- a user message's files changing, or a user message with files arriving,
  changes `getSteeredUserMessage`;
- a plan or question gate opening or closing changes `onPlanDecision`,
  `pendingProposedPlan` or `submittedAskUserQuestionResponses`;
- a draft mode, model or effort change changes the send handlers;
- read-only, branch or handoff availability changes the transcript handlers.

A part inside a reply still gets a new closure per render of that reply
(`part-renderer-registry`). That cost is the reply's own work, bounded inside
an oversized reply by the rule below.

## Oversized Reply Rule

A message budget cannot bound one reply: a fully loaded 600-tool reply is about
38,000 px and 1,200 rows (OS-3174). So a reply mounts only the rows near the
viewport (OS-3182, `OffscreenRows`). The same list renders an open or live
tool group's parts and an open sub-agent or Codex agent card's children.

- Each row keeps the wrapper it always had and stays a flat keyed sibling. A
  far row's wrapper is empty, at its last measured height, or 32 px if it
  never rendered. Only rendering changes: there are no extra wrapper elements,
  and a row's content is built only while it renders.
- The newest 50 rows always render, so a list of up to 50 rows renders as
  before, and live output and the Working spinner never unmount.
- An older row renders while it is within one viewport above or below the
  visible transcript: one `IntersectionObserver` per list, rooted at the
  scroller. Without `IntersectionObserver` (jsdom) every row renders.
- Keys survive earlier chunks loading, so a mounted row keeps its component
  state (an open tool, a fetched image URL) and its measured height.
  - A tool row is keyed by its call id, a Claude task card by its launching
    call (its group key changes when the start notice names the task), another
    sub-agent card by its group key, and a steered bubble by its details.
  - A row without an id is keyed by the nearest id above plus its offset, or,
    before the first id, by the first id below minus its distance
    (`anchoredRowKeys`). The reply and each tool group keep a memory of both
    names, so a row keeps its key when a history page puts a new id above it.
    Only a page with no ids at all can still rekey rows.
  - A tool group grows at its end while it streams and at its front when
    history loads. The memory gives it the key any of its tools had before,
    so neither remounts it.
  - Index keys used to move state to a different row on every history page.
    Inner positional keys (Reasoning's) are gone for the same reason.
- A row leaving the viewport stays mounted while it holds an open disclosure
  (`aria-expanded="true"`) or part of the text selection, so an opened tool
  stays open and a selection dragged across viewports keeps its start. The
  check runs on each exit and again when the selection clears.
- A steered bubble's row never unmounts: the bubble reads attachment URLs
  once on mount and on hover, and a remount would read again.
- A row above the viewport that changes height (a reveal, Markdown replacing
  the first plain render) is compensated by the reader anchor (Reading
  Position), in browsers with or without `overflow-anchor`.
- Printing renders every loaded row first (`cli-thread-print.md`).
- Chunk loading, the live window and history clicks are untouched: the parts
  stay in the composer, so mounting a row reads nothing. Steered bubbles are
  the only reply parts with reads of their own, and they stay mounted.
- Known costs: find-in-page cannot see text in unmounted rows, and each far
  row is still one empty element.

## Known Gaps

- **An old message's task chip and late attachments are as first read.** A
  message's linked task (name, status) and attachments added after it
  finished refresh only on reload or when its page is read again. Keeping them
  live would mean subscribing to every finished message again.
- **Legacy-content backfill only reaches loaded messages.** The client
  triggers `cli.messages.backfillLegacyContentForThread` when any *loaded*
  envelope reports `hasLegacyContent`, so a thread whose legacy messages all
  sit in pages nobody read does not trigger it until one of those pages is
  read. Fixing it properly means an indexed "any legacy content in thread"
  check. When the backfill migrated chunks, paging reopens from the oldest
  loaded row, so the migrated message loads on the next click without a
  reload. A migrated message newer than the oldest loaded row still needs a
  reload.
- **Two unpaginated thread-wide reads remain**, both in mutations (so not
  subscribed, but both can hit the per-transaction read ceiling on a long
  thread): `backfillLegacyContentForThread` (`listThreadMessagesAsc`) and
  `retry`'s run lookup (`listMessagesByThread`).
- **A capped live result moves past mutable messages.** Over 50 messages
  after the anchor (a tab away, or many queued at once) move the anchor to the
  oldest returned row; queued messages below it stay as last seen until the
  thread reopens. A gap fill past 20 pages (1,000 messages) leaves the rest
  unread until the thread reopens.

## Non-Goals

- No infinite-scroll auto-pagination for thread detail.
- Paging back through envelopes beyond the newest window was a non-goal
  until OS-3188: on a thread longer than 50 messages, Show more stopped at
  the window edge and older messages could not be reached in the app. There
  are still not two cursors to reconcile: a history page reads the envelopes
  its own chunk page needs, so the chunk cursor drives both.
