# CLI Thread Message Pagination Specification

This document defines how thread detail loads and reveals older CLI messages.

## Scope

- `apps/web/lib/threads/hooks/use-cli-messages.ts`
- `apps/web/components/blocks/thread/workspace/thread-workspace.tsx`
- `apps/web/components/blocks/thread/thread-view/use-thread-detail-message-visibility.ts`

## Data Loading Rules

- Opening a thread detail page loads a **capped window of the newest message
  envelopes** (`ENVELOPE_WINDOW_LIMIT = 50` in `convex/cli/lib/constants.ts`),
  newest first, plus a `hasOlderEnvelopes` flag (OS-1600).
  - The window is **newest-anchored** because every client derivation that
    needs envelopes operates on the newest end: the pending/streaming/failed
    assistant placeholder, chunkless user envelopes, and the no-holes check.
    The chunk window paginates backwards from that same end, so it starts inside
    the envelope window.
  - Containment is **enforced, not assumed**: the chunk axis knows nothing about
    `ENVELOPE_WINDOW_LIMIT`, so on a thread longer than the window its own
    `hasMore` would stay true past the window edge and each further page would
    load rows whose messages have no envelope — reads paid for rows that can
    never render. The hook therefore clamps `hasOlderChunks` to
    `nextOlderCursor.createdAt >= ` the oldest loaded envelope's `createdAt`.
    The clamp keys on the **cursor**, not on "every in-window message is
    loaded": a loaded message id only proves some of its chunks arrived, so
    in-window messages may still have pages pending.
  - The query is subscribed for as long as a thread view is open and re-runs on
    every message write in the thread, so its per-message cost is re-paid
    repeatedly. The **window size is a direct multiplier** on that: Convex
    invalidates per document, so a write to any one message re-reads the whole
    window (OS-1719). A chunk flush used to do that several times a second for a
    whole run; its cursor now lives on `cliMessageStreamHeads`, which no query
    reads, leaving one invalidation per run from the continuation stamp (OS-1729).
    Envelope payloads are therefore kept small:
    - `attachments` carry **metadata only**; signed storage URLs are resolved
      on demand by a one-shot `cli.messages.getMessageAttachmentUrls` read,
      when a message with images scrolls into view or on first click of a file.
    - `diffSummary` is a **compact preview** — refs, roll-up `additions` /
      `deletions`, the true `fileCount`, and the leading file rows
      (`DIFF_SUMMARY_PREVIEW_FILES = 5`). The full file list comes from
      `cli.messages.getRunDiffSummary` when a Changes card is expanded.
- The client then loads the newest historical chunk window through `api.cli.messageChunks.listWindowByThread`.
- The client requests chunk rows in batches of 50. The message-aligned backend
  window extends that batch until it covers 10 complete messages (subject to
  its bounded chunk-read budget), for both the initial load and each older
  history request.
- When the user requests older history, the client loads successive older chunk
  windows using the returned `before` cursor. It stops when a page adds a new
  message ID belonging to the loaded envelope window, history ends, the cursor
  leaves that window or stops moving backwards, or five pages have loaded.
  Same-message additions do not stop the request, since they can remain inside
  an existing collapsed tool group. This continuation runs only after a click.
- The five-page limit bounds total work per click while preserving backend query
  limits. When it pauses a request, show `More history remains. Continue loading`.
  Another click starts a fresh budget from the last cursor. Thread changes and
  live-stream resets discard the pending request. Query errors use the existing
  query error boundary; no further pages are requested after an error.
- Live streaming continues through `api.cli.messageChunks.listLiveByThread` from the latest known chunk cursor.
- The client must not automatically drain every remaining older chunk window on mount.
- The hook exposes explicit older-history state:
  - `hasOlderChunks` — more chunk history is fetchable **inside the envelope
    window** (clamped as above, not the raw chunk-table flag)
  - `hasOlderEnvelopes` — history exists above the capped envelope window; no
    amount of chunk pagination can reach it
  - `isLoadingOlderChunks`
  - `loadOlderChunks()` — a no-op once the clamp closes, so the cut cannot issue
    reads that deliver nothing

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
- The top cut is shown when any of:
  - already loaded rows are hidden by the live window (below),
  - the backend reports more older chunk windows are available, or
  - the thread is longer than the envelope window (`hasOlderEnvelopes`).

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
  is scrolled away no row leaves the window: new rows join it, and
  a row leaving at the top of the envelope window (a queued message pushing
  it out) changes nothing either. A new row is counted while rendering, so the
  top never drops for a frame before the slide is decided. Streamed parts, a
  growing reply and envelope updates don't move it.
- **Resize.** A scroller that grows (`ResizeObserver`) grows the live window
  from loaded rows, unless rows are revealed or the reader is away. Rows
  loading above a window that ran out of loaded rows (the open, in pieces) grow
  it too. Neither ever shrinks it: the composer strip taking space, or a row
  leaving the top of the envelope window, unmounts nothing.
- **Revealed rows** stay through every pass until an append or the reader's
  return slides them out: a pass that changes the live size keeps the shown range.
- An append is detected commit to commit, so a pass that frames delayed (a
  background tab) still slides even if the row it last saw has left the
  envelope window.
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
from the DOM costs no read: its chunks and composed state stay loaded while
its message is in the envelope window (`ENVELOPE_WINDOW_LIMIT = 50`).

- A message older than the envelope window can't render, so `useCliMessages`
  releases its rows, dedup keys and composed state (`releaseMessages`). It
  keeps the newest of them, one per queued message plus 10
  (`RELEASE_ROLLBACK_MESSAGES`): removing a queued message slides the window
  back by one, and the message it pushed out must still be loaded. The 10 cover
  edit and retry, which delete too. A message with an envelope, or one whose first loaded
  row is newer than the oldest envelope (its chunks can arrive before its
  envelope), is never released. A chunk is never older than its message.
- An envelope seen earlier that is gone now while it would still be strictly
  inside the window was deleted (a removed queued message); its data goes
  too. One tied with the window edge may only have slid out, so it stays.
  Nothing is released while a re-bootstrap is pending (OS-1434).
- Retained chunks and composed states plateau at 60 messages with no queue:
  after 100, 300 or 500 more single-chunk completions a thread keeps 60 of
  each. Before, they
  grew by one per message for the life of the view (OS-3174 measured 130
  after 80).
- The last window and live query results are held through a `WeakRef`, so a
  retired page's raw rows can be collected once the store drops them.
- Stored history is untouched, and nothing refetches: Show more cannot reach
  a released message, because chunk pagination already stops at the envelope
  window. The live cursor, the older-history cursor, the queue's by-id read
  (OS-2422) and the usage and context-window snapshots are unaffected.
- Known gaps, each hidden until the thread reopens, nothing lost: more than 10
  edits or retries in a row with no new message between them; a retry of a run
  that claimed grouped prompts, followed by removing them (retry re-queues
  prompts that already let older messages go); more than 50 queued messages
  removed. Covering them means tracking which displacements a run can still
  undo.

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
- **Envelope boundary.** A row older than the envelope window leaves even
  while it is read: a new turn or a queued message moves the window past it
  (Data window). The rows below it stay put: the anchor hands over to the
  next message row. That fails where the scroll position is smaller than the
  leaving row's height: the scroller can't go above 0, so the rows below move
  up by the difference. With all history shown and the reader at scroll
  position 0, that is the whole row (124 px per short row on the OS-3174
  fixture, in the builds before and after OS-3177), above the 2 px target.
  If two rows leave in one update, the second is not compensated. Keeping them would
  need a snapshot of displaced rows or a pinned envelope window, which
  changes reads.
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
  message of the window.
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
- The skeleton remains while an older-history request is in flight.
- The local optimistic flag covers the initial click until chunks arrive. The
  hook keeps `isLoadingOlderChunks` true throughout the continuation, so an
  intermediate same-message page does not remove the skeleton.
- Top cut labels:
  - `Show earlier messages` when loaded rows are hidden by the live window, or
    older chunk pages are available. Reveal and fetch share the label: to the
    reader it is one control. The fork prefix's cut uses it too.
  - `Beginning of loaded history` at the envelope-window edge — nothing left to
    fetch or reveal, but the thread is longer than the window. This label
    renders as a **static marker, not a button** (clicking it could do
    nothing); the hook reports this as `isOlderMessagesCutActionable: false`.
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

- **Legacy-content backfill only covers the envelope window.** The client
  triggers `cli.messages.backfillLegacyContentForThread` when any *loaded*
  envelope reports `hasLegacyContent`. Since the window caps at the newest
  `ENVELOPE_WINDOW_LIMIT` messages, a thread whose legacy messages all sit older
  than that no longer triggers the migration (OS-1600 changed this; before the
  cap, every envelope was loaded and so every legacy message was seen). Those
  messages are outside the window and therefore unrenderable anyway, so nothing
  visibly breaks — the migration simply stalls for them. Fixing it properly
  means a dedicated indexed "any legacy content in thread" check rather than a
  scan of the loaded window.
- **Two unpaginated thread-wide reads remain**, both in mutations (so not
  subscribed, but both can hit the per-transaction read ceiling on a long
  thread): `backfillLegacyContentForThread` (`listThreadMessagesAsc`) and
  `retry`'s run lookup (`listMessagesByThread`).

## Non-Goals

- No infinite-scroll auto-pagination for thread detail.
- No **paging back** through envelopes beyond the newest window (OS-1600
  capped it; it did not make it a second paginated axis). Reaching history
  older than `ENVELOPE_WINDOW_LIMIT` messages would mean reconciling two
  independent cursors over the same messages while preserving the no-holes
  rule — deferred until the capped window proves insufficient.
