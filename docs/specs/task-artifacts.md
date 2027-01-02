# Task Artifacts Specification

This document defines the canonical model and UX for task-level document artifacts.

## Overview

Artifacts are documents associated with a task, either markdown (editable in-app) or html (render-only in-app). They are intended for:
- Agent-produced outputs (plans, reviews, implementation summaries, html reports/previews)
- User-authored notes/docs in the task sidebar
- User-uploaded markdown and html files

Artifacts are separate from binary task attachments.

Artifacts can also belong to a project instead of a task, be linked from
tasks, be private, and keep versions: see [Project Artifacts](project-artifacts.md).

Artifact create/delete maintain the denormalized `tasks.artifactCount` used by
the task-list resource indicator — see "Denormalized Resource Counts (OS-882)"
in `docs/specs/task-attachments.md`.

## Canonical Data Model

### Artifacts Table

OS-2991 replaced `taskArtifacts` with `artifacts` and migrated the rows
([project-artifacts.md](project-artifacts.md#artifacts)).

```typescript
artifacts: {
  projectId: Id<"projects">; // the task's project
  taskId: Id<"tasks">;
  name: string;
  fileName: string; // generated from name, not unique; extension follows contentType (.md / .html)
  contentType: "markdown" | "html"; // defaults to markdown on create; immutable after create
  source: "user" | "agent";
  runId?: string; // optional provenance from agent run
  createdBy: Id<"users">;
  updatedBy: Id<"users">;
  createdAt: number;
  updatedAt: number;
}
```

Indexes:
- `by_task_and_updatedAt` on `taskId`, `updatedAt`

The markdown or HTML source lives in `artifactContents { artifactId, content }`
(index `by_artifact`), one row per artifact, so list reads don't load bodies.

## Naming Rules

- `name` is user-visible title.
- `fileName` is generated from `name` with an extension derived from `contentType` (`.md` for markdown, `.html` for html).
- `fileName` is not unique. Convoy finds artifacts by ID, so two "Plan" artifacts both get `plan.md`, in one task or one project, private or Team, whoever created them. No lookup runs and no suffix is added, so a name can't hint at a private artifact.
- A rename regenerates `fileName`; a move or a visibility switch leaves it unchanged.
- Downloads use `fileName`; the browser handles a collision in the local folder.
- `contentType` is immutable after creation; renames keep the original extension. Switching type means creating a new artifact.

## Permissions

Task artifacts use task permission parity:
- Read/list: `ProjectPermission.TASK_VIEW`
- Create/update/delete: `ProjectPermission.TASK_UPDATE`

## Convex API Namespace

- Module: `apps/web/convex/artifacts/artifacts.ts`
- Namespace: `artifacts.artifacts`

Endpoints:
- `artifacts.artifacts.listTaskArtifactsByTask`
- `artifacts.artifacts.getTaskArtifact`
- `artifacts.artifacts.getTaskArtifactSafe` (string-safe lookup for URL state)
- `artifacts.artifacts.createTaskArtifact`
- `artifacts.artifacts.updateTaskArtifact`
- `artifacts.artifacts.moveTaskArtifact`
- `artifacts.artifacts.deleteTaskArtifact`

## Moving Artifacts Between Tasks

An artifact can move to another task in the **same project** (OS-1711). Move, not
copy: the artifact leaves the source task.

- `moveTaskArtifact({ artifactId, taskId })` requires `TASK_UPDATE`. That
  permission is project-scoped, so the source check also covers the target.
  `taskId: null` moves it to the project
  ([Project artifacts → Moving](project-artifacts.md#moving)).
- A target task in another project is rejected (`Tasks must be in the same
  project`) — comments carry a task-scoped permission anchor.
- The move is a no-op when the artifact already belongs to the target task.
- `fileName` and `name` stay unchanged, even when the target has an artifact
  with the same file name.
- Every comment on the artifact has its denormalized `taskId` re-anchored to the
  target task. Comment permissions resolve through the artifact's `projectId`
  ([Project artifacts → Permissions](project-artifacts.md#permissions)).
- Both tasks' `artifactCount` are adjusted (source clamped at zero) without
  bumping `updatedAt`.
- Activity: `artifact_removed` on the source task, `artifact_added` on the
  target. The trail reads as delete-then-create; that is deliberate for v1 —
  reusing the existing events avoids new activity types.
- The artifact's `updatedAt`/`updatedBy` are stamped, because its owner changed.
  An attachment move leaves `uploadedAt`/`uploadedBy` alone: those record the
  upload, which did not happen again.
- **Archived tasks are not gated.** The target is checked for `isDeleted` only,
  matching `createTaskArtifact` / `saveTaskAttachment` — for these, archiving is
  enforced in the UI, not the backend (only rename and edit are refused on the
  server). So a resource cannot be dragged *out* of an archived
  task but can be moved *into* one via drag, CLI, or MCP. Left consistent with
  the other write paths on purpose; OS-1763 decides the invariant for all three.

## Task Sidebar Behavior

- Artifacts are listed in task details.
- Clicking an artifact selects/highlights it and opens an artifact panel.
- Artifact panel appears to the left of the existing task sidebar content and uses full sidebar height.
- In narrow hosts that cannot grow (the thread-workspace sidebar), the artifact panel opens in **compact mode** instead: it fills the sidebar width, covers the task details (which stay mounted and return when the artifact closes), and the comments rail floats over the editor's right edge (see `docs/specs/artifact-comments.md`). No horizontal scrolling is introduced.
- On mobile, task details render in a full-viewport right drawer; selecting an artifact opens a second bottom drawer above the task details drawer.
- Mobile artifact drawer dismissal clears only `artifact` and keeps the current task details drawer open.
- On constrained desktop widths, the artifact panel shrinks before the task details panel so the combined overlay remains inside the main content area.
- If a previously saved wide details-sidebar width would collapse artifact visibility, the details sidebar is capped while artifact is open so the artifact panel remains visibly usable.
- Desktop resize behavior is CSS-driven (not JS-throttled measurement in page render state) so browser window resizing remains smooth while preserving the same width constraints.
- While an artifact is open there are two resize handles: the artifact panel's left edge resizes the artifact panel, and the artifact/details boundary resizes the task details panel. Drags show a guide line and apply on mouse up; see `docs/specs/task-sidebar-resizing.md`.
- The artifact panel must not clip behind the app sidebar while selected.
- Markdown artifacts open editor-first in the live Tiptap editor (`apps/web/components/blocks/artifacts/artifact-editor/`, [Live editing](#live-editing)) on every surface: the side panel, the compact panel, the mobile drawer and the full page.
- Markdown artifact content defaults to a narrow, centered readable measure (capped at 60rem). The header's `...` menu has a Full width / Narrow width item; it applies to rich text only (source mode stays full width), persists in `localStorage` across artifacts and sessions, and is hidden for html artifacts, in source mode, and while the text column (the editor less a pinned outline) is too narrow for the cap to apply.
- Clicking either margin beside editable rich text places the caret at the nearest edge of the line at the click height without scrolling. Clicking below the document still puts the caret at the end.
- Html artifacts are render-only in-app: the panel renders the content in a sandboxed iframe (`sandbox="allow-scripts"`, no `allow-same-origin`, via `srcDoc`) instead of the editor. Content edits happen via MCP/CLI; the name remains renamable in the panel header.
- All artifacts show an "Open full page" button in the panel header that opens `/o/<orgSlug>/<projectAlias>/artifacts/<artifactId>` in a new tab. That page reuses the artifact panel in a full-page mode: html renders in a full-height sandboxed iframe; markdown is editable with the same rename + autosave behavior as the panel (shared `useArtifactNameAutosave` hook), including the comments rail toggle and the `...` menu. Invalid/inaccessible IDs show a not-found state. If the owning task is archived (or its state is still loading), the full page stays read-only, matching the panel's archived-task behavior.
- In full-page mode the header's "Open full page" and close buttons are replaced by a "Back to task" button (in the same header position) that navigates to the artifact opened over the task details sidebar on the project view — `/o/<orgSlug>/<projectAlias>?task=<taskRef>&artifact=<artifactId>` (plus `archived=true` for archived tasks). The button is hidden until the owning task has loaded. Once it has, the owning task's ref follows the artifact name (`Release plan ‹ ABC-42`) and links to the task page (`appRoute.task`). The full page never wraps in the mobile drawer; it is its own viewport.
- The artifact name and breadcrumb ("Artifacts" or the task ref) share a baseline and sit vertically centered with the file icon and chevron.
- The panel header keeps the visibility menu, Open full page (or Back to task), pin, comments, and close as buttons. Everything else sits in its `...` menu (**More actions**): Markdown source / Rich text, Full width / Narrow width, Version history, a **Download** submenu, Copy link, and, for members on a project artifact, Delete…. Version history can compare two versions ([Comparing versions](project-artifacts.md#comparing-versions)).
- All artifacts show the Download submenu, including in compact, mobile, and read-only panels. Its first item ("Markdown" or "HTML") downloads the currently loaded source using the artifact's canonical filename (`.md` for Markdown, `.html` for HTML). Its "PDF" item opens the print dialog ([Download as PDF](#download-as-pdf)).
- On the full-page artifact route, the owning project stays highlighted as active in the app sidebar (the route resolves to the `artifacts` project section in sidebar route state, like `threads`).
- Raw artifact html is never served on the app origin; rendering always goes through the sandboxed iframe.
- There is no dedicated document upload control. Markdown and html files go through the normal Resources attach/drop flow: when an attached or dropped file matches `.md`, `.html`, or `.htm` (case-insensitive), it becomes an artifact instead of a binary attachment. The file is read client-side and created with the matching `contentType`; the artifact name derives from the file name. Other files in the same drop become attachments as usual. Agent-created and user-uploaded artifacts render identically.
- The artifact pill badge shows `md` or `html` based on `contentType`.
- Prose placeholders such as `<project role>` and command names such as `web:lint` show as literal text ([First edit](#first-edit) lists what the codec changes).
- Fenced code blocks stay editable code blocks, and ` ```mermaid ` fences render as diagrams ([Code blocks](#code-blocks)).
- When artifact content grows, the artifact editor toolbar remains pinned to the top of the artifact editor scroll region while the document body scrolls underneath it.
- Markdown artifact surfaces (including read-only ones) have a table of contents ([Table of contents](#table-of-contents)).
- Content saves through the live doc as you type. The name autosaves 800 ms after typing stops and flushes when the panel closes. A read-only panel (archived task, viewer) shows "Read-only" where the save status goes.
- The header's save status covers the name only. It does not show `Saving...` during the debounce window; it appears only once the save request starts, then transitions to `Saved` on success.
- Markdown artifacts have rich-text and source modes; there is no diff mode.
- Archived tasks render the same artifact panel in read-only mode. The resource pill stays clickable so the panel is reachable; archiving gates only mutations (attach, create, rename, edit, delete), never opening. The server enforces rename and edit too: `updateTaskArtifact` and `replaceInTaskArtifact` refuse an archived task's artifact with "Artifacts on an archived task are read-only" and write nothing, for the web, CLI and MCP alike (OS-2937). Create, move and delete are gated in the UI only ([OS-1763](/o/opensana/OS?task=OS-1763)).
- The artifact pill is a real link to the full page route (`/o/<orgSlug>/<projectAlias>/artifacts/<artifactId>`), so middle-click, ⌘/ctrl-click and "copy link address" get native browser behavior; a plain left click opens the sidebar panel instead of navigating. Its right-click context menu (long-press on touch) offers "Open in new page" and "Copy ID" (the artifact document ID). Hosts without project route params fall back to a non-link pill with no context menu.
- Resources shows the first 10 items, counting attachments and artifacts
  together in display order (attachments first). A muted "N more" pill with a
  down chevron reveals the rest. The same pill reads "Show less" with an up
  chevron when expanded. Running and failed uploads always show and don't
  count toward the 10. The list starts collapsed for each task.
- Deleting an artifact from the resource list requires confirmation.
- Artifact pills are drag sources: dragging one onto a task row (project table
  or the detail sidebar's subtasks table) moves the artifact to that task
  (OS-1711). Attachment pills work the same way. Archived tasks (`disabled`) and
  hosts without project/task context render non-draggable pills. Moving is
  desktop-only — see [Resource Drops Into
  Rows](task-table-drag-and-drop.md#resource-drops-into-rows-os-1711).
- Dropping an artifact pill on a thread composer attaches the artifact to the
  draft by reference (OS-3036), the way a task is attached. Each dropped
  artifact gets its own removable pill. A message carries up to 10, and
  dropping one already attached does nothing. The composer accepts the drop
  only for an artifact of its own project, and only while its attach controls
  are enabled. Attachment pills are not accepted, so the composer doesn't
  highlight for them. The drag tells the kinds apart by an
  `application/x-convoy-resource-kind-<kind>` marker, because drag data can't
  be read during dragover.
- The message stores each artifact's ID and its name at send time
  (`cliMessages.artifacts`), so the message list draws the pills without
  reading the artifacts. A sent pill opens the artifact. The CLI adds one
  `artifact(convoy): <artifactId> <name>` line per artifact before the message
  body. The agent reads the current content with `convoy tasks artifacts get`
  or `get_artifact`, so edits made after sending reach it. Sending
  checks that each artifact belongs to the thread's project and that the
  sender can view its tasks. The composer won't send artifacts to a CLI older
  than 0.240.0, which would drop the lines; a warning icon's popover says
  to update. A CLI with no known version (an offline one reports none) is
  asked to connect a 0.240.0 or later CLI, or to remove the artifacts when
  the pills can be removed (not in edit-resend). A message with artifacts is never
  sent as a raw runtime command. The CLI folds line breaks in a name to
  spaces, so a name can't forge another header line.
- Edit and resend keeps the message's artifacts: the edit form shows them as
  locked pills and takes no new artifact drops. A fork copies them. A queued
  message's row names its artifacts, and its Edit puts them back as removable
  pills. If they'd push the draft past 10, Edit refuses and leaves the message
  queued. A steered message shows its artifact pills inline, where its other
  content goes.
- No CLI command or MCP argument sends artifacts: an agent already names an
  artifact by its ID in the message text. The reference exists for the
  composer drop and the `@` menu ([project artifacts](project-artifacts.md#threads)).

## Live Editing

Markdown artifacts open in a live Tiptap editor (epic OS-2888). Several
people and agents can edit one artifact at once, on the synced docs of
[Collaborative documents](collaborative-documents.md). HTML artifacts never
get a doc. MDXEditor is gone from artifacts since OS-2894; it stays for the
settings prompt and skill editors.

**The editor.** The description editor's toolbar and extensions, with the
panel's layout: sticky toolbar, the narrow/full width toggle, the inline table
of contents on desktop and the toolbar's table-of-contents drawer on mobile,
built from the doc's headings, pinnable as a sidebar on desktop. Download
serializes the live doc. Archived tasks and viewers without `TASK_UPDATE` see
the read copy, read-only, and create no doc. Permission can load or change
while the editor is open (the full page and thread sidebar start read-only
until the task's role loads); the same editor and its toolbar follow it
without remounting the doc. Comments work in both, with
highlights drawn as editor decorations
([Anchoring](artifact-comments.md#anchoring)). Images upload as project files
([Images](#images)). Tables are built from the toolbar and a cell menu, as in
descriptions ([Tables](task-description-editor.md#tables), OS-2956).

**The doc.** `convex/artifacts/artifactSync.ts` calls `defineSyncApi` with
`normalizeArtifactId`. Its client API is `api.artifacts.artifactSync.*`.

- The doc is created the first time someone who can edit opens the artifact,
  from `content`. Artifacts nobody opened that way have no doc. There is no
  backfill and no schema change.
- `checkWrite` rejects HTML artifacts ("Only Markdown artifacts can be edited
  live") and archived tasks ("Artifacts on an archived task are read-only").
  `updateTaskArtifact` and `replaceInTaskArtifact` refuse archived tasks with
  the same error, with or without a doc.
- `content` stays the read copy, as Markdown. Each snapshot from an editor
  writes it, stamps `updatedAt` and `updatedBy` with the sender, and logs
  `artifact_updated`. A snapshot that leaves the Markdown unchanged writes
  nothing. The catch-up in `open` writes `content` only.
- The codec is `ARTIFACT_SCHEMA_EXTENSIONS` and its Markdown form. That list is
  the description list for now: code blocks and Mermaid diagrams add editor
  behavior, not nodes ([Code blocks](#code-blocks)). The first snapshot rewrites
  `content` in the codec's form, so Markdown it can't hold changes then
  ([First edit](#first-edit)).

**Checklist items.** Clicking a checkbox or pressing Space on it toggles the
live task item's `checked` attribute in one editor transaction. The control
reads its state from the document, without relying on a native input change
or moving the caret first. Read-only artifacts ignore activation.

**Writes and reads with a doc.** When a doc exists, every content write goes
through `editSyncedDocMarkdown`, and the mutation stores the resulting
Markdown as `content`. Without a doc, writes store the string as before.

- `updateTaskArtifact` with `content` (MCP `update_artifact`, CLI
  `update`) is a whole rewrite merged per top-level block. A block someone
  changed after the writer read it goes back to the writer's copy. The tool
  help points at `replace` for part edits. The web panel never sends
  `content`.
- `replaceInTaskArtifact` (MCP `replace_in_artifact`, CLI `replace`)
  matches against the live doc's Markdown, with the same matching rules.
- `getTaskArtifact` (MCP `get_artifact`, CLI `get`) returns the live doc
  as Markdown. `getTaskArtifactSafe`, the web panel's subscription, keeps
  returning the read copy, so it doesn't rerun on every step.
- `create` on `artifactComments` derives an `anchorText` anchor from the same
  Markdown `getTaskArtifact` returns, so an agent can quote what it read.
- No new CLI command or MCP tool: the existing ones gain the live doc through
  these mutations and queries.

Which side of `content` each caller uses:

| Caller | Reads or writes |
|---|---|
| `getTaskArtifact` (MCP, CLI), comment `anchorText` | live doc, else `content` |
| `updateTaskArtifact`, `replaceInTaskArtifact` | live doc as steps, then `content` |
| `getTaskArtifactSafe` (web panel, full page) | `content` |
| A read-only copy with no live doc, and its Download | `content` |
| Download from a live doc | the editor's doc |
| Panel autosave | `name` only |
| Live editor's source mode | the editor's doc, both ways: edits apply as the editor's own steps ([Source mode](#source-mode)) |

**Size.** Artifact content has no length cap of its own (the old 200,000
character cap is gone). Convex's 1 MB document limit bounds the row, and the
sync component's 1 MB limit bounds a live doc, whose ProseMirror JSON is
larger than its Markdown.

**Lifecycle.** `deleteArtifact` deletes the doc, so deleting an artifact or
permanently deleting its task removes it. A move keeps it, since the ID stays.

**Costs.** An open live editor costs what a description editor does
([Collaborative documents → Costs](collaborative-documents.md#costs)). Each
markdown content write and each `getTaskArtifact` call reads the newest
snapshot and its steps; HTML artifacts skip that read.

### First Edit

There is no backfill and no copy of the pre-Tiptap Markdown. When `open`
creates a doc, `content` is parsed with the codec, and the first snapshot writes
it back serialized. Whatever the codec can't hold changes at that point.

`apps/web/scripts/auditArtifactRoundTrip.ts` measures this on a JSONL export of
`artifactContents` (`npx convex data artifactContents --prod --limit 10000 --format jsonl`,
with `CONVEX_DEPLOY_KEY=` empty so `.env.local` doesn't override `--prod`). From
`apps/web`, run `pnpm exec tsx scripts/auditArtifactRoundTrip.ts <export.jsonl>`;
`--list <construct>` prints the IDs where that construct changes. It compares
what marked reads before and after: code spans, code blocks, lists (parent,
start, checkboxes), tables and breaks. Constructs inside code don't count.

The prod export of 2026-12-11 had 1,846 Markdown artifacts. OS-2893 fixed one
loss: 6 artifacts didn't parse and became one plain-text paragraph (a tight
list item with text after a nested list or code block). They parse now.
OS-2916 fixed another: Tiptap's ordered-list tokenizer stripped one space too
few from the lines after an item's first line, so a code block in an item
gained a leading space on every parse (4 artifacts, one of them lost the block)
and 9 more rendered differently. `patches/@tiptap__extension-list@3.35.2.patch`
strips up to where the item's text starts, as upstream's fix does
(ueberdosis/tiptap#8405, merged after 3.35.2). Drop the patch on the first
release that has it.

No prod artifact has front matter, footnotes or `:::` admonitions, so the
schema has no node for them. What still changes on the first edit (an artifact
can be in several rows):

| Change | Prod artifacts | Effect |
|---|---|---|
| Whitespace at the ends, soft line breaks, `*`→`-`, `_`→`*`, padded table columns, added escapes | most of the 1,498 that change | none: 1,215 of them give the same GFM HTML once whitespace outside code is folded |
| Inline code inside bold or italic | 154 | the code loses the bold or italic. Code excludes every mark but a link |
| Loose lists become tight | 75 | the blank lines between items go |
| `<key>`-style placeholders (41) and `\<` (4) become `&lt;` | 45 | none: the editor shows them as text. The script's placeholder row also counts JSX tags in one raw JSON artifact |
| A code span with a space at one end (`` `# ` ``) | 24 | the space moves outside the code. `@tiptap/markdown` moves edge whitespace out of every mark |
| Two spaces in code in a table cell | 2 | they become one |
| A tight list becomes loose | 6 | its items get paragraph wrappers, mostly from a blank line after a code block inside an item |
| Raw HTML (`<details>`, JSX outside a fence) | 3 | the tags show as literal text |
| An artifact that is raw JSON, unfenced | 2 | `\"` reads as a Markdown escape, so the JSON breaks. In one of them, template literals stop being code spans |
| Ordered lists | 2 | a nested list moves to another parent (1), a list starting at 0 starts at 1 (1). Tiptap's ordered-list tokenizer |
| Other HTML differences | 3 | mark nesting order (`**[a](u)**` becomes `[**a**](u)`), an extra empty paragraph, a leading space kept as `&#32;` |
| Footnotes, front matter, `:::note` | 0 | would become text: front matter turns into a rule and a heading, a footnote definition into a link |

The largest artifact (92,403 characters) is 155,759 bytes of ProseMirror JSON,
15% of the sync component's 1 MB doc cap.

### Paste as Markdown

In editable rich text, the clipboard dropdown at the end of the formatting toolbar offers
Paste as plain text, Paste as Markdown and Format selection as Markdown.
The last action also appears on right-clicking selected text. This menu closes
on Escape or a click outside. Only the post-paste suggestion has a dismiss
button. Shift-right-click keeps the browser menu. Leave ordinary paste unchanged. After a paste with
a heading, bold text, link, code fence or consecutive bullets, show a Markdown
detected bar with Format and Dismiss. Match the task multi-select toolbar
and center it 24px above the bottom of the editor column. It stays in
view during scrolling. Escape, a selection change or an edit dismisses it. Undoing conversion restores the original paste.

Paste as Markdown also works through Mod+Alt+V and the slash menu (search
for paste or markdown). Use the source editor codec even for short fragments.
Keep the selection while the dropdown is open. If the document or selection
changes during clipboard access, cancel the insertion. These actions operate
on the browser clipboard and selection. The CLI already accepts Markdown.

### Slash menu

In editable rich text, type `/` at the start of a block or after whitespace.
The menu opens with four suggested commands (Heading 1, To-do list, Table
and Code block) above Basic blocks. Rows show Markdown hints where available.
Filtering by name or alias removes the Suggested section. Up and Down wrap.
Enter or a click chooses. Escape and the fixed Close menu button leave the
typed text in place. Paths, inline code,
code blocks, remote edits, source mode and read copies leave the menu closed.
The menu belongs to artifacts only. Saved prompts and runtime commands stay
in chat. This editor gesture needs no CLI command. The CLI already writes
the resulting Markdown.

- Text, headings 1 through 6, lists, checklists, quotes, code and Mermaid
  convert the current block. Choosing `/h2` after `Hello world ` produces
  `## Hello world`. The Turn into menu groups conversions.
- Insert a divider, table, image, link, emoji, local date or time. Images
  and links use the same controls as the toolbar.
- Toggle bold, italic, underline, strike, highlight or inline code for
  subsequent typing, or clear formatting.
- Duplicate, delete or move a top-level paragraph or heading. Hide actions
  that would affect a containing list, quote or table. Table cells expose
  inline commands only.

### Code Blocks

A fenced block is the schema's `codeBlock`, and its `language` attribute is
the fence's info string, both ways. An unlabeled fence
has no language. The editor adds a node view and highlighting only, so its
schema matches the server's (`ARTIFACT_EDITOR_EXTENSIONS` in
`components/blocks/artifacts/artifact-editor/code-block-view.tsx`).

- While the caret is in a block and focus is in the editor or on the picker, a
  language picker shows inside its top-right corner, over the code. Its menu opens beside it on the
  current language; a choice returns focus to the editor. Tab in a block moves
  focus to its picker, ahead of any diagram controls in the doc. The list is `codeBlockLanguages` (`lib/editor/code-block-languages.ts`, shared with MDXEditor), one
  entry per language: an alias (`typescript`, `py`, `yml`) shows its language's entry. A language
  outside it shows its own tag ("elixir"; "Plain text" for none), unhighlighted, and its fence
  keeps that language until someone picks another.
- The picker's languages are highlighted with Shiki in the user's code theme,
  the pair chat's code blocks use (`resolveMarkdownCodeThemes`); a theme change
  re-highlights open editors. Shiki loads on the first highlighted block.
  Typing maps the current colors; a block re-tokenizes once typing pauses for
  150 ms. A block over 20,000 characters, plain text, Mermaid and other
  languages stay unhighlighted.
- A `mermaid` block, in any case, renders with `MermaidDiagram` (`components/custom/`, shared with MDXEditor), so the viewer,
  download and error behave as
  [Mermaid code blocks](ui-playground-mdx-editor.md#mermaid-code-blocks) says.
  Its source shows while the focused caret is in the block, and folds away when
  the caret or focus leaves. **Edit diagram source** puts the caret at the
  source's end.
  Edits from other browsers redraw the diagram, since it renders from the node.
- Read-only, diagrams render with their viewer, without the edit button, the
  picker or the source editor. A diagram that never parsed still shows its raw
  source with the error.

### Table of Contents

Built from the doc's headings (`artifact-editor/inline-table-of-contents.tsx`,
`mobile-table-of-contents.tsx`, `table-of-contents.tsx`). It moved here from
MDXEditor's kit in OS-2894.

- Desktop: a marker rail at the editor's left, one marker per heading. It
  holds its place with CSS sticky, vertically centered in the visible editor
  area, and positions inside the editor root, so the panel's transformed
  ancestors don't move it. Markers close up as headings pile up instead of
  dropping the tail. Hovering the rail, or activating it (Tab focuses the
  closed rail; Enter or a click opens it), opens a popover with the heading
  titles, the artifact name as its title on one truncated line. Focus alone
  doesn't open it, so the closed outline stays one Tab stop. A pointer leaving
  it doesn't close it while keyboard focus is inside.
- Mobile: no rail. A toolbar button opens the headings in a bottom drawer;
  picking one scrolls to it and closes the drawer.
- Each heading gets an id `mdx-heading-<slug>` (the MDXEditor-era prefix, so
  shared links still land), numbered `-2`, `-3` for repeats and skipping an
  id another heading already has (`Plan`, `Plan`, `Plan 2` give `plan`,
  `plan-2`, `plan-2-2`). `*`, `_` and `~` drop out of the slug, as in
  MDXEditor. Empty headings have no entry. Clicking an entry scrolls to the
  heading and sets the URL hash. Opening a URL with that hash scrolls to it,
  on mobile with the drawer closed too, and again when the live editor
  replaces the read copy. ProseMirror drops the `id` attribute when it
  redraws a heading, so the outline finds headings by position, not by id.
- The active entry is the last heading above the viewport threshold of the
  artifact scroll container, measured again on scroll and when the text
  reflows (pinning, the width toggle). A clicked entry stays active while its
  smooth scroll settles.
- Long titles truncate with an ellipsis and show the full title as a native
  tooltip. Navigation works when editing is disabled. Source mode shows none.
- Pinning (OS-2932, as MDXEditor had it): the flyout has a **Pin table of
  contents** button beside its title. Pinned, the rail and flyout give way to
  a sidebar at the editor's left (`w-60`, right border, full editor height)
  and the content drops the padding it kept for the rail. The sidebar's
  header holds the title and an **Unpin table of contents** button, and is as
  tall as the editor toolbar (measured, 41 px until then) so their bottom
  borders line up. With no headings it says to add some. Unpinning brings the
  rail back. Pinning or unpinning doesn't replay the URL hash.
- When the editor is under 720 px wide (the sidebar plus a readable text
  column), a pin shows as the rail instead, and the flyout offers no Pin
  button. The preference stays, so the sidebar returns when there is room.
  This differs from MDXEditor, whose sidebar squeezed the text to nothing in a
  narrow panel (UX review of OS-2888).
- The rail is one button ("Table of contents", `aria-expanded`), the outline's
  only Tab stop. Hover, click or Enter opens the flyout, and the closed flyout
  is `inert`. Escape closes it from anywhere and, when focus was inside it,
  returns focus to the button. It claims that Escape, so an open task panel
  stays open; the next Escape closes the panel.
- The pin is one preference for every artifact, kept in `localStorage` as
  `convoy.mdx-editor.toc-pinned` (`"true"` / `"false"`), MDXEditor's key, so
  a pin set there still applies. Mobile never pins and keeps the drawer.

### Source Mode

The live editor's header `...` menu has a **Markdown source** item. It swaps the editor for a plain-text editor holding the
doc as Markdown, and **Rich text** swaps back. The mode isn't saved; each panel
opens in rich text. Source mode is full width, has no table of contents, and
offers no Comment button. Picking a comment in the rail whose highlight is
placed switches back to rich text and scrolls to it. A general or detached
comment stays in source mode.

- The Tiptap editor stays mounted, hidden, so it keeps syncing. The text is
  that editor's doc serialized with the artifact codec.
- An edit applies 800 ms after typing pauses. It applies right away when the
  user switches back, closes the panel or leaves the page, and before Download
  or Send to thread read the doc. It doesn't go through `updateTaskArtifact`.
  It merges per top-level block (`applySourceEdit` in
  `artifact-editor/source-sync.ts`):
  1. Block keys of the text are matched against the doc the text was
     serialized from (`matchKeys`). An empty paragraph has one shared key, so
     the text's blank paragraphs match the doc's; an unmatched one in the doc
     stays, since the text never holds a trailing one. Each changed run pairs
     old and new blocks in order; extra new blocks are additions, extra old
     ones deletions.
  2. Each base block is found in the current doc by mapping its range
     through every doc change since. Within the range, the block with the
     same Markdown wins, else the one holding the block's mapped start, so a
     peer's Enter at the start of a block leaves the new first paragraph to
     them. Blocks outside every range (a peer's new paragraph) belong to
     nobody.
  3. The hidden editor applies one change per block, never a step across a
     block boundary: a new level or type in place (`setNodeMarkup`), then a
     replace of only the changed content; a delete of a deleted block; an
     insert of added blocks after the block they follow. Everything else
     stays as it is now. The sync extension sends the steps like typing, and
     if a peer's steps reach the server first, prosemirror-collab rebases
     them. Since none spans a boundary, a paragraph a peer inserted between
     blocks survives that too.
- While an edit is pending, doc changes don't touch the text. Once it
  applies, the text re-serializes if the doc has changes from others. An idle
  text re-serializes on every doc change. The caret stays beside the same
  text: found by the common prefix and suffix, else by the text before or
  after it, trying 32, 16, 8 and 4 characters.
- Typing back to the text as shown applies nothing. Our own edit coming back
  as normalized Markdown (`*` bullets become `-`) leaves the text as typed.
- Leaving the page with an edit still in its pause applies it and asks the
  browser to confirm the unload.
- Sending and its failures are the sync extension's: unconfirmed steps
  retry, and a rejected one shows "Couldn't sync your edits".
- Read-only (archived task, viewer, no live doc), the text is read-only and
  follows the read copy.
- Known limits.
  - A block both people changed in the same pause takes the text's version.
  - A block a peer deleted drops the text's edit to it, though blocks the
    text added after it stay.
  - When the peer's steps reach the server first, our steps are rebased by
    position, as rich-text typing is. Text typed at the exact spot where the
    peer pressed Enter follows the split. A level change racing a split
    inside that heading fails its step, so the level stays and the peer's
    paragraph stays.
  - An edit reparses the whole text, so Markdown that reads back as
    different blocks (two adjacent lists) reshapes them, as an agent rewrite
    does. Parsing is the shared codec's cost: about 50 ms at 1,000 blocks
    and 2.5 s at 8,000.
- No CLI command: `convoy tasks artifacts get` and `update` already read and
  write the Markdown.

## Images

Markdown artifacts show images written as `![alt](url)`, in the live editor on
the panel and the full page. The schema node is the description list's
`image`, with the per-node round-trip test in
`lib/tasks/task-description-markdown.test.ts`, which includes a `/files/` link.

**Upload.** In the live editor, a pasted image, a picked one (the image
button) and one dropped onto the editor upload as
[project files](project-files.md) of the artifact's task's project. The editor
inserts the `/files/<id>` link, so the Markdown stores
`![](/files/<id>)`. The description editor keeps uploading task attachments
and takes no drops, since the task sidebar owns file drops; the uploader is
`TaskDescriptionEditor`'s `uploadImage` prop.

- `insertUploadedImages` (`lib/editor/image-upload-placeholders.ts`) runs every upload,
  for artifacts and descriptions. Files of a type project files don't take, or
  over 50 MB, are skipped with "Only images can be added here" before anything
  changes, so a refused file never deletes the selection. Otherwise a selected
  range is deleted at once, as any paste does.
- Each file gets an inline placeholder at the insertion point: a spinner and
  "Uploading <name>…". It is a decoration, local to the uploader's editor, so
  peers, agents and the Markdown never see it. Its point is mapped through
  every transaction, so a peer's or an agent's edit meanwhile doesn't misplace
  the image: text typed at that point goes after it. Each image replaces its
  own placeholder as soon as its upload finishes. The placeholders that shared
  its point move to the edges of the inserted image node, earlier files before
  it and later ones after, so a paste's images keep their order, and so do two
  pastes at one caret. Tiptap may fit a block image outside the paragraph or
  add a paragraph before it in a list item, so neither mapping the old point
  nor the whole changed range would be enough. It inserts without moving the
  user's selection. When the caret sits in the empty paragraph at the point,
  the image goes before that paragraph instead of replacing it, so typing
  between two files' completions lands after the images and never replaces
  one.
- A failed upload keeps its placeholder with Retry and Remove and no toast.
  A network failure reads "<name>: Upload failed. Check your connection.", a
  server message (`ConvexError`, such as the size limit) is shown after
  "Upload failed.", and anything else, an HTTP status included, reads "Upload
  failed. Try again." The file name truncates; the reason wraps. Retry uploads
  the file again into the same place; Remove drops the placeholder and
  changes nothing in the doc. The other files of that paste still go in.
- When the editor turns read-only (an archived task, lost access), Retry is
  hidden, an upload that finishes is not inserted, and its placeholder reads
  "You can't edit this document now." Remove still works. An upload that
  starts read-only (a file picker closing after the task was archived) changes
  nothing, not even the selection.
- The description editor's controlled `value` skips `setContent` when it is
  the editor's own save echoed back, since replacing the whole document would
  move every placeholder to the top.
- Progress is a spinner, not a percentage: uploads go through `fetch`, which
  reports no upload progress.
- Paste: when the clipboard HTML is nothing but one `<img>` (a browser's "Copy
  image"), its image file uploads, or the `<img>` itself when it is a `data:`
  one, decoded by the browser (`fetch` on the URL) byte for byte, MIME
  parameters included, and the HTML isn't pasted too. Any other HTML
  (spreadsheet cells, a page with text and images) pastes as content, keeping
  web images. `transformPastedHTML` first removes the images whose `src`
  `isForbiddenImageSrc` refuses, since Tiptap's own filter misses ` data:` and
  a tab in the scheme, and the transaction filter would then drop the whole
  paste. Image files with no HTML upload.

Agents upload with `convoy tasks artifacts upload-image <taskId> <file>` and put
the line it prints in the Markdown they write.

**Moves.** Images belong to the project. A move to another task changes
nothing in the Markdown, and the links keep working.

**`data:` URLs are rejected.** A write fails with "Markdown artifacts can't
hold data: image URLs. Upload the image with
`convoy tasks artifacts upload-image <taskId> <file>` and link the /files/ URL
it prints." when it adds an image with a refused `src`. HTML artifacts are not
checked. `dataImageSources` (`convex/lib/contracts/artifactImages.ts`) finds
them for every check below: a `src` that isn't a string, or one a browser
reads as `data:`, since URL parsing drops tabs and newlines anywhere and
controls and spaces in front.

- `createTaskArtifact`, `updateTaskArtifact` and `replaceInTaskArtifact` parse
  Markdown that has a `![` with the artifact codec, so escapes like `data\:`
  count. A write is refused only for a `data:` source the content before it
  didn't hold: an image already stored doesn't block a typo fix elsewhere.
  That covers the MCP tools and the CLI.
- `submitSteps` refuses a step that puts one in the doc, as a node or as an
  image's new `src`, and `submitSnapshot` a snapshot that holds one, current or
  stale, before the component stores it (the sync handler's `checkContent`).
  The check runs on the step or doc as ProseMirror parsed it (`toJSON()` after
  `Step.fromJSON` / `nodeFromJSON`), not the raw JSON, which can spell a type as
  `["image"]` and still load as one.
  These have no "already held" exception, so moving an old `data:` image in
  the live editor is refused.
- The live editor refuses the local transaction first (a `filterTransaction`
  plugin in `artifact-doc-editor.tsx`), whatever made it: the `![](…)` input
  rule, paste, drop or source mode. A refused step would stay in the sync
  queue and block every later save, so it must never get there. The toast
  shows the message.
- Source mode checks before it applies an edit: one that adds a `data:` image
  isn't applied, and the text stays. Leaving source mode (the toggle, or a
  comment that jumps to its highlight) is blocked until the image is taken
  out, and Download fails with the message instead of saving older content.
  Send to thread still sends the comments, with line hints from the read copy.
  Closing the panel drops the draft; a reload asks first.

The 2026-12-11 prod export had no Markdown artifact with a `data:` image, so no
existing artifact is locked out.

**Download.** With images, Download saves `<name>.zip`: the `.md`, with each
fetched image's `src` set to `./images/<name>` in the parsed doc and the doc
serialized again, and the image files. Links, code and text that mention the
URL keep it.

- A name is the URL's last path segment without its extension (at most 80
  characters), plus the extension for the response's content type, with `-2`,
  `-3` for repeats. Repeats are matched ignoring case, since `Foo.png` and
  `foo.png` are one file on macOS and Windows.
- Only the project-file image types count. A response of another type (a
  login page, `image/x-exe`), a failure, a 404, a foreign host without CORS, or
  no answer within 30 s leaves the image out, and the `.md` keeps its URL.
- Images are fetched one at a time without credentials. Each body is read in
  chunks and cancelled past 50 MB, or past what is left of a 200 MB total,
  whatever its length header said; that image keeps its URL. A response
  refused on its headers is aborted too, and no fetch starts once the budget is
  spent.
- A linked image, `[![alt](src)](href)`, loses its link in the zip. The live
  editor's image node can't hold a link either, so the zip matches what the
  editor shows; the plain `.md` download keeps it.
- With no image fetched, or none in the Markdown, Download saves the plain
  `.md`. Images are stored in the zip without compression (`fflate`, level 0).
- The panel shows "Preparing download…" while it fetches, ignores a second
  click meanwhile, and toasts "Could not download artifact" with the reason on
  failure.

**Known limitation:** an image removed from an artifact, or an artifact that is
deleted, leaves its project file in place, counting toward the project's
storage. Nothing cleans them up until OS-2259
([Project files → Lifecycle](project-files.md#lifecycle)).

## Download as PDF

The Download menu's "PDF" item opens the browser's print dialog on the
artifact alone, where the user picks Save as PDF. Convoy doesn't render PDFs
itself: a server-side renderer would mean headless Chromium in the deployment
(self-hosted too) running untrusted html artifacts, and client-side libraries
produce image-only PDFs.

- **Markdown** prints the rendered doc (the editor's `[data-task-description-editor]`
  element), also from source mode. While a markdown artifact panel is open,
  every `beforeprint` copies the doc into a `<body>`-level `data-print-clone`
  host and flags `<html>` with `data-printing="artifact"`; `afterprint` (also
  fired on cancel) removes it. The `@media print` rules in `app/globals.css`
  that thread printing uses then hide the app and paginate the copy
  ([Thread printing → Implementation](cli-thread-print.md#implementation)).
  The copy must come from `beforeprint`, not from the click: Chrome renders
  the preview again when a setting changes (picking Save as PDF, say), with a
  `beforeprint`/`afterprint` pair each time, so a one-off copy is gone by the
  second render and the app prints instead. That copy serves Cmd/Ctrl+P.
  The PDF item prints from a hidden same-origin `<iframe>` instead
  (`printArtifactDoc`, OS-3004): Chromium evaluates `prefers-color-scheme` as
  light while the app's window prints, and next-themes (theme System) turns
  the whole page light behind the dialog. The frame gets copies of the
  page's stylesheets, the `<html>` class and style (theme, `next/font`
  variables), the `<body>` class, a `data-print-clone` copy of the doc, and
  the artifact's name as its title. It prints once the stylesheets and fonts
  load and is removed on its `afterprint`. Only the frame enters print mode,
  so the app keeps its theme. Cmd/Ctrl+P still prints the app's window and
  still flips a System theme while the dialog is open; fixing that would mean
  replacing next-themes' system listener.
  The artifact takes the print from an open thread pane: its copy replaces the
  pane's, and the pane skips its own while the flag is set. Dark mode prints in
  light colors. The page title is the artifact's name for the print, so Save as
  PDF suggests it as the file name. With the doc not yet rendered, the item
  toasts "The artifact is still loading".
- **HTML** prints from inside its sandboxed frame, which is the only document
  that has the page's own layout and styles. The panel's frame is
  `printable`: its sandbox adds `allow-modals` (a sandboxed frame can't call
  `print()` without it), and a script inserted after the doctype calls
  `print()` when the parent posts `convoy:artifact:print`. The frame keeps
  its opaque origin. Inline html attachments and the text attachment dialog
  are not printable and get neither. One side effect: the artifact's own
  scripts may now open `alert`/`confirm` dialogs in the panel.
- **No CLI command.** The feature renders the doc in the user's browser.
  Agents already read the source with `convoy tasks artifacts get`, and a CLI PDF
  would need a headless browser on the user's machine.

## URL Deep-Linking

- Query key: `artifact`
- Value: artifact document ID (stable across rename)
- Example: `?task=ABC-42&artifact=<artifactId>`

Rules:
- Selecting an artifact updates `artifact` in URL.
- Clearing/closing artifact panel removes `artifact` but keeps `task`.
- Changing task clears stale artifact selection.
- Invalid/inaccessible artifact IDs are self-corrected by clearing `artifact`.
- Opening/closing task details from task-row interactions updates `task` via push navigation so browser Back/Forward traverses prior task selections.

The thread route has a second, **host-level** key for the same panel:
- Query key: `threadArtifact` — the artifact as its own sidebar tab, with no task selected (OS-1569; see `docs/specs/cli-thread-detail-sidebar.md`).
- Unlike `artifact` it is not task-scoped: it survives task changes and is unaffected by the task tab's self-correction. Both may be set at once.
- Same panel component in `compact` mode; the tab resolves the owning task itself for the read-only gate and the comments handoff.

## MCP Tools

Artifacts are exposed via MCP tools:
- `list_artifacts`
- `get_artifact` — with `versionId`, one of its versions
- `list_artifact_versions` — the artifact's versions ([project-artifacts.md](project-artifacts.md#versions))
- `create_artifact`
- `update_artifact` — Artifact rewrite and metadata updates
- `replace_in_artifact` — Exact string replacement in artifact content
- `move_artifact` — Move an artifact to another task in the same project (`taskId` accepts an ID or a ref)
- `delete_artifact`

## One-shot CLI

Artifacts are also exposed via one-shot CLI commands under `convoy tasks artifacts`:
- `list <taskId>`
- `get <artifactId>`
- `create <taskId>`
- `update <artifactId>`
- `replace <artifactId>`
- `move <artifactId> --to-task <taskId>`
- `delete <artifactId>`
- `upload-image <taskId> <file>` — upload an image as a [project file](project-files.md) and print `![<name>](/files/<id>)` ([Images](#images))

Rules:
- Commands that take a task (`list`, `create`, `move --to-task`) accept a task ID or ref. Commands that take an artifact use its document ID.
- `list` returns artifact summaries without content.
- `get` returns the full artifact including content and content type.
- `create`/`update` support inline `--content` and file-based `--content-file` input.
- `create` supports `--content-type <markdown|html>` (default `markdown`); invalid values fail before any request.
- `update` supports `--clear-content` and `--clear-run-id`.
- `replace` supports `--old-string` / `--old-string-file`, `--new-string` / `--new-string-file`, and `--replace-all`.
- Partial replace edits use exact string matching: default mode requires exactly one match, `--replace-all` replaces every occurrence, and zero matches always fail.
- MCP reports zero-match and multiple-match replace failures as tool errors (`isError: true`) inside a successful JSON-RPC response so expected editor misses are not logged as uncaught mutation failures.

Task info commands keep artifact content out of the embedded resource payload:
- `convoy tasks get <taskId>` returns artifact summaries and appends a text-mode artifact summary section.
- `convoy tasks refs <REF...>` returns artifact summaries per matched task and appends grouped text-mode artifact summary sections.

## Lifecycle and Cleanup

When a task is permanently deleted, all artifacts for that task are deleted,
with their live docs ([Live Editing](#live-editing)).

## Activity Log Events

Artifact operations emit task activity events:
- `artifact_added`
- `artifact_updated`
- `artifact_removed`
