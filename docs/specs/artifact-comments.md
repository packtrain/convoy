# Artifact Comments

This document specifies commenting on a selected range of a markdown Artifact's
content, shown in a collapsible panel beside the Artifact.

See [ADR 0005](../adr/0005-external-anchors-for-artifact-comments.md) for the
anchoring decision and `CONTEXT.md` for vocabulary (**Artifact comment**,
**Comment anchor**, **Detached comment**, **Comment reply**, **Resolve**).

## Overview

- A user selects text in a markdown Artifact and attaches a comment to that range.
- A user can also add a **general comment** with no anchor: a "+" button in the
  comments-rail header (left of the filter button) opens the composer with the
  input focused. General comments have no highlight and no quoted snippet.
- Comments appear in a collapsible right rail docked inside the Artifact panel.
- Commented ranges are highlighted in the content; clicking a highlight focuses
  its comment and vice versa.
- Comments are flat threads: a root comment with a flat list of replies.
- Comments can be resolved/un-resolved; resolved are dimmed and can be filtered out.
- Comments persist across content changes. When the anchored text disappears the
  comment detaches (kept, readable, un-highlighted) and re-attaches if the text returns.
- The selected snippet is copied into the comment so the referenced text stays
  visible even after the content changes.
- Scope: markdown Artifacts only. HTML Artifacts show no comment affordance in
  v1, and `create` rejects non-markdown artifacts server-side.
- Comment bodies are trimmed and must be non-empty; blank content is rejected
  by `create`/`reply`/`update` (guards CLI/MCP writers, not just the UI).
- AI-answering of comments is v2 (see Non-Goals).

## Data Model

New Convex table `artifactComments` (`convex/schema.ts`), keyed to an Artifact,
modeled on `taskComments` (`schema.ts:420`) but range-anchored and threaded.

- `artifactId: Id<"artifacts">`
- `projectId: Id<"projects">` — the permission anchor, copied from the artifact
  (backfilled by `migrations:backfillArtifactCommentProjects`)
- `taskId?: Id<"tasks">` — the artifact's task, absent on a project artifact
- `parentId: Id<"artifactComments">` (optional) — absent = root; present = reply to a root
- `authorId: Id<"users">`
- `content: string`
- Anchor (root comments only, optional — absent for general comments; replies
  have no anchor):
  - `anchorText: string` — the selected snippet, copied verbatim at creation
  - `anchorPrefix: string` — ~40 chars of leading context
  - `anchorSuffix: string` — ~40 chars of trailing context
  - `startOffset: number`, `endOffset: number` — search hints, not authoritative
- `status: "open" | "resolved"` (root only)
- `createdAt`, `updatedAt`, `isEdited: boolean`
- Soft-ish: match `taskComments` behavior (hard delete); deleting a root cascades
  to replies. Deleting an Artifact (explicitly or via permanent task deletion)
  cascades to all of its comments.

Indexes:
- `by_artifact_and_createdAt` `[artifactId, createdAt]` — panel listing
- `by_parent_and_createdAt` `[parentId, createdAt]` — replies
- (offsets are not indexed; they are per-comment hints)

Backend module `convex/artifacts/artifactComments.ts` with its entity folder
`convex/artifacts/lib/artifactComments/` (`artifactCommentsRepo.ts`, `validators.ts`,
`anchor.ts`), paralleling `convex/tasks/comments.ts` + `tasks/lib/comments/`.

Functions (all with `returns` validators):
- `listByArtifact` query — paginated (`paginationOptsValidator` /
  `paginationResultValidator`), returns roots with reply counts + per-row
  `canEdit`/`canDelete`/`canResolve`, enriched with author name/avatar. Gate on
  Artifact/task view permission (`TASK_VIEW`).
- `listReplies` query (or fold into `listByArtifact` bootstrap) — replies for a root.
- `create` mutation — root (anchor fields optional — omitting both `anchor`
  and `anchorText` creates a general comment; a provided anchor must have
  non-blank text) or reply (with `parentId`). Requires `COMMENT_CREATE`.
- `update` mutation — author-only, sets `isEdited` (mirror `comments.ts:206`).
- `remove` mutation — author or `COMMENT_DELETE_ANY`; cascades replies for a root
  (mirror `comments.ts:235`).
- `setStatus` mutation — resolve/un-resolve a root. Allowed to any member with
  Artifact view access (per decision: any project member can resolve).

Reuse permission enums from `lib/authz/permissions.ts:52` (`COMMENT_CREATE`,
`COMMENT_UPDATE_OWN`, `COMMENT_DELETE_OWN`, `COMMENT_DELETE_ANY`) and helpers from
`convex/lib/access/permissions.ts`. No new permission keys in v1.

## Anchoring

Client-side. Anchors live in **doc-text space**: the editor's text nodes joined
with no block separators. That is also what the MDXEditor DOM's `textContent`
gave, so comments made before OS-2894 place unchanged.

Highlights (`components/blocks/artifacts/artifact-comments/comment-decorations.ts`)
are ProseMirror inline decorations held by one plugin, one per anchored
comment. The editor never stores them (ADR 0005), so snapshots and
agent writes stay clean, and they render in a read-only editor too.

- **Create**: from the DOM selection mapped to doc positions (ProseMirror reads
  a drag selection only after mouseup). Capture `anchorText`, ~40 characters of
  `anchorPrefix`/`anchorSuffix` and the doc-text offsets
  (`lib/doc-anchor.ts`). The stored fields are the same as before, so there is
  no comment migration.
- **Place**: when a comment first reaches the editor, `lib/locate-anchor.ts`
  finds it once in the doc text (context needle near `startOffset`, then
  anywhere, then the bare text). Not found → **Detached comment**.
- **Map**: every transaction maps each range, whatever its source: local
  typing, remote steps from other browsers, agent edits, a read copy replaced
  by a newer snapshot.
- **Check**: a mapped range must still hold exactly `anchorText`, as a reload
  would find it. Otherwise it is searched again in the same transaction (a
  newer read copy replaces the whole doc and usually keeps the text). Not found
  → detached. So an agent `replace` of the quoted text, or a typo fixed inside
  it, detaches the comment, and the live view matches what a reload shows.
- **Re-attach**: detached comments are searched again 300 ms after the last
  doc change, so retyped text re-attaches.
- **Hidden** comments (resolved, with the filter hiding resolved) stay in the
  plugin and keep mapping; only their decorations are left out, so showing
  them again doesn't move them.
- The plugin reports detached ids and each located comment's doc-text offset
  to the rail, for the Detached group and document order. It reports at once
  when the groups or the order change, and otherwise with the 300 ms pause, so
  typing doesn't re-render the panel on every keystroke.
- Clicking a highlight activates its comment through the decoration's
  `data-comment-id`.

Known limitation (accepted v1): if prefix+snippet+suffix still matches multiple
locations after a large edit, placement may pick the wrong one. A bare-text
search can also re-attach a deleted snippet to another copy of it elsewhere.

## UI

- **Panel**: a collapsible right rail docked to the right edge of the Artifact
  panel (`components/blocks/artifacts/task-artifact-panel.tsx`), between Artifact
  content and the task-details column. Integrates with the existing resize system
  in `task-sidebar-overlay.tsx` (`ARTIFACT_RESIZE_BOUNDS`, `SidebarResizeHandle`).
  When collapsed the panel is **fully hidden** (no strip) — a comment icon with a
  count badge in the artifact panel header toggles it open. Mobile: the same
  header toggle opens the comments over the whole editor area, below the
  artifact header, like the task details drawer (no resize handle). The
  header stays visible, and its toggle closes them, as does a close (X)
  button in the Comments header. Version history covers the editor the same
  way, with its own close button, and picking a version closes it. On
  phones the header's save-status slot takes no width until a save starts,
  so the name gets the room. The artifact
  drawer and the full page end above the floating mobile nav. Compact
  artifact panel (thread-workspace sidebar): the rail floats over the editor's
  right edge as an overlay (no resize handle, capped at 85% of the panel) —
  a docked column would squeeze the editor to nothing in a narrow sidebar.
  In the side panel and the full page, the docked rail narrows (down to its
  220 px minimum) whenever its width would leave the editor under 360 px, and
  the editor's side gutters tighten below 480 px. When even the minimum
  doesn't fit, the rail floats as in the compact panel.
- **Add comment**: selecting text shows a floating "Comment" affordance near the
  selection; confirming opens the composer in the panel. A mouse selection
  shows it on mouseup, a keyboard selection (Shift+arrows, select all) on
  keyup. Mod+Alt+M (Google Docs' shortcut) opens the composer on the
  selection, focused, as pressing Comment does; the button names it in its
  tooltip and `aria-keyshortcuts`, and the shortcuts dialog lists it. With a
  draft already open, either one keeps the draft on its quote and focuses it. A touch selection (long press, dragged handles) shows
  and moves it on `selectionchange`, and hides it when the selection is gone;
  tapping Comment keeps the quote even though the tap clears the selection. A "+" button in the
  rail header (left of the filter button, hidden when the rail is read-only)
  opens the same composer for a general (non-anchored) comment with the input
  focused. The "+" and filter controls use the compact panel-header icon-button
  treatment (`icon-sm`: 28px target, 14px glyph). The pending block shows a
  "New comment" label instead of the quoted snippet. General comments never
  enter the Detached group and sort by creation time (after located threads in
  document order).
- **Comment card**: shows the **commented snippet as a quote** (a blockquote of
  the copied `anchorText`) above the comment body, so the referenced text is
  always visible — including when the comment is detached.
- **Highlights**: commented ranges get a highlight style in the content; the
  active comment's range is emphasized. Clicking a highlight scrolls/focuses its
  panel item; clicking a panel item scrolls/focuses its highlight. Overlapping
  ranges stack visually (darker where they overlap).
- **Thread**: root comment + flat replies + reply composer. Author gets edit;
  author/admin get delete (behind a confirmation dialog — deleting a root also
  deletes its replies). **Resolve/un-resolve is a root-only action** — replies
  have no resolve control. Mutation failures surface as error toasts; a failed
  composer submit keeps the draft. When the task is archived (panel disabled)
  the rail is fully read-only: no reply, resolve, edit, or delete controls.
- **Resolved**: dimmed inline and in panel (cards at 60% opacity, full on hover
  or focus, so they stay readable); a panel filter can additionally hide
  resolved. Default filter shows all (resolved dimmed).
- **Sorting**: the panel's filter dropdown also selects the thread order —
  **Document order** (default; by the anchor's located position in the content,
  detached/unlocated fall back to creation time), **Newest first**, or **Oldest
  first**. The new-comment composer is inserted at the position matching the
  selected sort (top for newest-first, bottom for oldest-first, at its document
  position for document order), so a submitted comment stays where the composer
  was. The filter and sort choices persist per browser in localStorage
  (`task-artifact-comment-prefs`) together with the rail's open/closed state
  (`isOpen` — toggling the rail, activating a comment, or starting a new
  comment updates it), as does the panel width
  (`task-artifact-comments-width`).
- **Detached**: shown in the panel (e.g. a "Detached" group) with the copied
  snippet visible, no highlight, still replyable/resolvable/deletable.

### Send open comments to a thread

A send button in the comments-rail header (next to the filter) hands the open
comments to a CLI thread so an agent can address them. It is visible only when
the rail has at least one open (unresolved) root and the panel is not
read-only. The dropdown offers three destinations:

1. **Task threads** — up to 5 unarchived threads already associated with the
   task (`api.cli.threads.lists.listByAssociatedTask`), newest activity first.
2. **New thread** — the threads workspace with the task pre-attached
   (`?attachedTask=<taskRef>`, same as the task header's thread link).
3. **Search threads…** — a cmdk picker over all project threads
   (`components/blocks/thread/thread-picker-dialog.tsx`). Its result list fills
   the dialog's available height and scrolls internally; it does not inherit
   the shared command list's compact maximum height. Result and pagination rows
   omit the command item's selection indicator because activating either
   navigates or loads more rather than selecting persistent state. **Containers
   — groups, including workflow-run ones — are filtered out** (OS-1716): `listByProject` pages
   the roots and a container is one, but it has no composer of its own — its
   URL redirects to a child tab — so picking one seeded a draft key nothing
   reads and the message silently vanished. Because that filter is per loaded
   page, the empty state waits for the last page: a page of only containers
   still offers "Load more".

Existing-thread destinations in both the recent list and search results reuse
the shared compact thread-row content, including task context, status/unread
state, agent, runtime, and relative activity time.

All three seed the destination composer through the thread-draft store and then
go to the thread, leaving the user free to edit before sending. **A mounted
`ThreadDraftProvider` owns the seed** (`seedDraft`, OS-1716): it merges the new
text into the *live* in-memory row, so text the user typed a moment earlier —
still inside the provider's 200 ms persist debounce, not yet in storage — is
kept rather than overwritten. Only hosts with no provider (the task and artifact
routes) seed through storage directly
(`lib/threads/artifact-comments-handoff.ts`), where the provider's mount-time
read picks it up after navigation. Going through storage while a provider is
mounted cannot work: two writers holding different fields of the same row and
reconciling by whole-row timestamp lose one side's edit either way.

Because the composer does not remount for the same thread either, the seed is
also pushed into the live editor: `seedDraft` bumps the draft's `seedCount`, and
the composer applies the text once per change (`ThreadComposerSeedSync`), so
typing after a seed is never reverted and re-sending identical text still
re-seeds. The new-thread composer folds `seedCount` into its `draftScopeKey`
instead, remounting the editor it seeds on mount only.

**Sending keeps the open artifact open.** Which sidebar holds it is URL state —
`?artifact=` when the task detail sidebar hosts it (the task tab), or
`?threadArtifact=` for the workspace's own artifact tab — so a bare push of the
thread route dropped the param and closed the artifact as the send navigated.
That was the whole of the reported symptom: "clicking Send → Thread just closes
the artifact." A push that stays within the threads route therefore carries the
current query string over; arriving from another page (task detail, board) leaves
that page's query behind, since it does not describe the thread route. The
new-thread destination carries it too, minus `?threadArtifact=` — that tab
belongs to a thread, and there is no thread yet.

Inside the thread workspace the host's own tab switch runs instead
(`onNavigateToThread` → `navigateToThreadTab`), which likewise preserves the
query and additionally selects the tab when the destination is a group sibling —
siblings share the workspace's active-thread state, so a route push alone would
not switch tabs. Both artifact hosts reach it: the workspace's artifact tab
directly, and the task tab through `ThreadTaskPane` → `TaskDetailSidebar`. The seed is
an **upsert**: a previously seeded block for the same artifact (matched header
through footer, tolerating a renamed artifact) is replaced instead of stacked,
so re-sending is idempotent; the user's own draft text is kept and the block
is appended after a blank line. Seeding also clears the draft's stored
`composerContent` so the new text is what the composer renders. The composer
preserves the message's line structure — plain-text drafts are converted to a
paragraph-per-line Tiptap doc (`plainTextToDoc` in
`prompt-input-tiptap-textarea.tsx`) instead of being parsed as HTML, which
would collapse newlines — and the composer forces uniform paragraph styling
(`!text-sm !leading-6 !mt-0`) so seeded lines render textarea-like instead of
inheriting the tiptap template's 1rem/20px-margin paragraphs.

The composed message is plain editable text: a header naming the artifact
(name + artifactId), then one block per open comment, followed by a footer
telling the agent to resolve addressed comments via
`set_artifact_comment_status` (MCP) or `convoy tasks artifacts comments
resolve` (CLI). Each block leads with `# `-prefixed technical metadata and the
`> `-quoted anchor snippet, then the unquoted comment body:

```
# comment id: <id>          ← the id an agent needs to resolve the comment
# lines: <start>-<end>      ← 1-based lines of the artifact `content` string
                              (as returned by get_artifact / `convoy
                              tasks artifacts get`); a single line renders as
                              just "<n>"; omitted when the snippet can't be
                              located in the source (locateAnchorLines)
> <anchor snippet lines>    ← omitted for anchor-less comments
<comment body>
Reply: <reply>              ← one line per reply, if any
```

The composer shows the `> ` anchor lines as a quote block, like any quote it
loads from text ([thread-selection-quote.md](thread-selection-quote.md#editing-a-message)).
Once the user edits the message, it sends with a blank line on each side of
that quote.

Resolved comments are never included, regardless of the rail's filter state.
The message is composed when a destination is picked. In the Tiptap editor,
lines come from the live doc serialized as Markdown, which is what
`get_artifact` returns; the read copy can lag it by a snapshot.

Frontend hook `lib/artifacts/hooks/use-artifact-comments.ts` paralleling
`use-task-comments.ts` (`usePaginatedQuery`, `PAGE_SIZE`, create/update/delete +
`setStatus`). Components under
`components/blocks/artifacts/artifact-comments/` paralleling the existing
`components/blocks/tasks/comments/` set. Real-time via Convex live queries (no
optimistic layer required for v1, matching task comments).

## Agent Access (MCP + CLI)

Agents read, write, reply to, and resolve artifact comments through MCP tools
(`list_artifact_comments`, `create_artifact_comment`,
`reply_to_artifact_comment`, `set_artifact_comment_status`, and
`get_artifact` with `includeComments`) — contracts in
`docs/specs/mcp-server.md`. The `convoy` CLI mirrors them under
`convoy tasks artifacts comments list|add|reply|resolve|unresolve` and
`convoy tasks artifacts get --comments [--comments-status]`.

- The backend functions (`listByArtifact`, `create`, `reply`, `setStatus`)
  accept an optional `apiKey`; agent-created comments are authored as the API
  key's owner. `create` and `reply` also take `attributionToken`: a comment
  made with a `convoy` command from a thread stores `attribution`, and its
  author line shows the agent for the owner
  ([agent-attribution.md](agent-attribution.md)). `update`/`remove` remain
  web-only.
- Agents provide a bare `anchorText` (+ optional 1-based `occurrence`); the
  server derives prefix/suffix context and offset hints from the artifact's
  markdown source. Web anchors are captured from rendered text instead — for
  snippets containing markdown syntax the context candidate may not match the
  rendered document, but the bare-text fallback in the anchor ladder still
  re-attaches plain snippets.
- `setStatus` takes a batch of root comment ids (1–100) and is atomic.

## Non-Goals (v1)

- AI answering a comment (v2). The seam is there: `setStatus`/reply plumbing
  and `artifactComments.attribution`.
- HTML Artifact comments.
- Nested replies (replies-to-replies).
- Comment-level (non-artifact) or cross-artifact comments.
- Comment activity in task history, and notifications for comments on task
  artifacts (revisit after v1). Project artifact comments notify:
  [notifications.md](notifications.md#artifact-comments).

## Manual Verification

Run the list in the side panel, the compact panel (thread sidebar), the
mobile drawer and the full page. Also check:

- A second browser types before a highlight → the highlight moves with its text.
- An archived task's artifact (read-only) still shows its highlights.
- A comment made before OS-2894 lands on the same text it quoted.

1. Open a task with a markdown Artifact; select text → "Comment" appears →
   create a comment. Highlight shows; panel item appears; snippet is copied in.
2. Reply to the comment; confirm flat replies and reply count.
3. Edit the Artifact around the comment (type before it) → highlight tracks the
   text live, including typing from another browser.
4. Delete the anchored text → comment detaches (kept, shows snippet, no
   highlight). Re-type the exact text → it re-attaches.
5. Create two comments on identical snippets in different paragraphs; edit
   heavily → confirm context keeps each on its own occurrence.
6. Resolve a comment → dimmed; toggle the filter → hidden; un-resolve → back.
7. As a non-author member: can resolve/un-resolve; cannot edit; cannot delete
   others'. As admin: can delete others'.
8. Trigger an agent `replace_in_artifact` that removes commented text,
   and one whose `oldString` is exactly the quoted text → the comment detaches
   without being lost.
9. Click the "+" in the rail header → composer opens focused, no quoted
   snippet → submit → a general comment appears with no highlight and no
   quote; it never shows in the Detached group.

Backend unit tests (`pnpm web:test:once`) for `artifactComments`: create
root/reply, list pagination, update (author-only), delete cascade, `setStatus`
permissions, and anchor fields round-trip.
