# Task Description Editor

## Scope

Defines rich-text editing behavior for the task description editor in the task details sidebar.

## Live Editing

The description of an existing task is a live collaborative document
([Collaborative documents](collaborative-documents.md), OS-2851).

- Several people can edit it at once. Each keystroke goes to the server as a
  step, others see it within a round trip, and nobody's cursor jumps.
- Agent writes (`update_task` with a description, `replace_in_task_description`,
  `convoy tasks update --description`, `convoy tasks replace-description`)
  merge in as steps that touch only the blocks they change. Typing in another
  block survives.
- There is no whole-document save and no debounce. `tasks.description` is a
  read copy that the editing client refreshes about 3 s after its last edit
  and when the editor closes.
- Undo undoes only your own edits.
- A viewer without `task:update` sees the description read-only and live. If
  nobody has opened it for editing yet, the viewer sees the stored copy.
- While the live doc loads, the sidebar shows the editor skeleton.
- The create-task dialog and the mobile create panel have no task yet. They
  keep the old local editor, and the description is saved with the task.

## Long Descriptions

- In the task details sidebar, a description taller than 240px of content
  is clipped to that height with a fade at the bottom and a `Show more`
  pill (OS-2583). Short descriptions render in full with no pill.
- Clicks in the side padding follow the same line as the pointer, as in [artifacts](task-artifacts.md).
- Clicking `Show more` expands the description without focusing the
  editor, so a mobile keyboard stays closed. Clicking into the text or
  focusing the editor any other way also expands it.
- Expansion is one-way: the description stays open until the sidebar
  shows another task.
- The create-task dialog and mobile create panel keep their own fixed
  max-height with scrolling instead.

## Theme

- The editor (`components/mdx-editor/editor.tsx`) follows the app's resolved
  theme. A caller's `theme` prop overrides it (OS-2256).
- Code blocks are readable in both themes: plain code text uses the
  foreground color and line numbers the muted foreground under
  `mdx-editor-kit--light`.
- Table add-row and add-column controls are transparent until the table is
  hovered or holds focus. They show a `+` glyph, in a lighter grey in light
  mode. The row and column menus use lucide glyphs for every table action.
- A row's `...` menu trigger appears only while that row is hovered, and a
  column's only while that column is hovered. A trigger also stays visible
  while its menu is open or it has keyboard focus.

## Toolbar Interaction Rules

- Toolbar controls must not steal focus from the ProseMirror editor before their command or overlay can take over.
- Trigger buttons for overlays or menus should cancel `pointerdown` so the current editor selection remains available.
- Toolbar roving-focus keyboard navigation must ignore focused form controls and editable fields inside overlays.
- While the editor is focused, app-level shortcuts must not steal editor-owned formatting chords such as `Cmd/Ctrl + B`.
- This applies in particular to controls that open secondary UI such as the link popover, heading/list menus, and image insertion actions.

## Markdown

Descriptions are stored as ProseMirror doc JSON. Agents read and write them
as Markdown (OS-2850, [ADR 0019](../adr/0019-task-descriptions-stay-on-tiptap-with-a-markdown-projection.md)).

### One schema

- `TASK_DESCRIPTION_SCHEMA_EXTENSIONS` in `lib/tasks/task-description-markdown.ts`
  lists every extension that shapes the schema. The editor spreads it into its
  own extensions, and the server parses with it. Editor-only extensions
  (Typography, Dropcursor, FileHandler, Placeholder, Selection) add behavior,
  not nodes or marks.
- Every node and mark in that list must survive serialize → parse unchanged.
  `task-description-markdown.test.ts` has one case per node and mark and fails
  when the schema gains one without a case.
- Nothing without a Markdown form goes in the schema. Text alignment and
  multicolor highlight were removed for that reason: alignment has no Markdown
  form, and a highlight's color was lost on serialize. Stored docs that still
  carry `textAlign` or a highlight `color` load fine. The attribute is ignored
  and dropped at the next save.

### Encoding

| Node or mark | Markdown |
|---|---|
| Heading, blockquote, lists, code block, image, link, bold, italic, inline code | CommonMark |
| Hard break | `\` at the line end; `<br>` in a table cell |
| Task list | `- [ ]` / `- [x]`, nested by indent. A list mixing `- [ ]` and plain `-` items splits into a task list and a bullet list. |
| Table | GFM pipe table; the first row is the header |
| Table column widths | `<!-- table-widths: 240 auto -->` on the line above the table, once a column is resized |
| Horizontal rule | `---` |
| Strike | `~~text~~` |
| Highlight | `==text==` (one color) |
| Underline | `<u>text</u>` |
| Empty paragraph | an extra blank line, or `&nbsp;` after another empty one |
| Empty list or task item | `&#160;` as its text |
| Overlapping bold and italic | `<strong>` / `<em>` where the delimiters would cross |

- Literal text is escaped so it reads back as text: `*[]~`, backticks, `==`,
  `_` unless it sits between two letters or digits, `<`/`>`/`&` (as entities),
  a line that starts with `#`, `-`, `+`, `|`, `1.` or `1)` followed by a space,
  or leading spaces, a line of only `=`, and a heading's trailing ` #`.
  A bare URL is left as written, `&` included, so it reads back as the same
  link.
- A link or image destination holding a space, `(`, `)`, `<`, `>` or `\` is
  wrapped in `<…>`. Brackets in image alt text are escaped.
- A code block's fence is one backtick longer than the longest run inside it.

### Parsing

- `@tiptap/markdown`'s `MarkdownManager` parses, on its own `marked` instance.
  It runs in the Convex default runtime (checked on a preview deployment with
  `tasks/core:update` then `getById`). There is no DOM, so raw HTML stays
  literal text, except what the serializer writes: `<u>`, `<em>`,
  `<strong>`, `<br>`, and the `table-widths` comment above a table.
- The schema and the manager are built on first use. Every function in
  `tasks/core.ts` still imports Tiptap and marked; loading that bundle takes
  about 20 ms on a cold isolate, and building them about 7 ms more.
- One pass over the parsed doc fixes what marked produces and the schema
  rejects:
  - An image written inline (in a paragraph, heading, or list item) is lifted
    out into its own block, because the schema's images are blocks. Whitespace
    next to it is trimmed.
  - Conflicting marks resolve to the innermost one: ``**`x`**`` is code, and
    `*a *b* c*` is one italic. Code and a link can share text.
  - In a tight list item, text after a nested list or code block is a
    paragraph. Tiptap's list parser would leave it as raw Markdown text, and
    the item would not fit the schema (OS-2893).
  - A soft line break becomes a space, outside code.
  - A link whose href Tiptap's `isAllowedUri` rejects (`javascript:`) becomes
    plain text.
  - An image with an empty alt gets `alt: null`, as the editor stores it.
- `patches/@tiptap__extension-list@3.35.2.patch` fixes Tiptap's ordered-list
  tokenizer, which stripped one space too few from an item's later lines, so
  a code block in a `1.` item gained a space on every parse (OS-2916). Upstream
  fixed it after 3.35.2 (ueberdosis/tiptap#8405); drop the patch then.
- If the result still does not fit the schema, the description is stored as one
  plain-text paragraph and the server logs a warning.

### Limits

These do not round-trip. Typing can reach the first few; the rest need a doc
built outside the editor.

- A table cell with more than one paragraph reads back as one paragraph with
  hard breaks. A block inside a cell (a list, a code block) is lost.
- Spaces at the start or end of a mark move outside it, and spaces at the end
  of a paragraph are dropped.
- A hard break at the end of a paragraph or heading is dropped. A hard break
  inside a heading splits it into a heading and a paragraph.
- A mark that starts or ends with punctuation right next to a letter
  (`a**(b)**c`) reads back as literal text, by CommonMark's flanking rules.
- Two adjacent lists of the same type merge, and an empty paragraph between
  two lists moves into the first one's last item.
- An empty heading becomes a paragraph. A horizontal rule inside a list item
  is lost.
- A table without a header row gains an empty one.
- Image `width` and `height`, and image alt text that ends in a backslash.
- Text that is a bare URL reads back as a link. Its escaping is skipped only
  in prose; in a link's text it is escaped as usual. A URL that itself holds
  link syntax (`?q=[a](b)`) still reads back as a nested link.

### Where it applies

- Writes: `tasks.core.create` and `tasks.core.update` normalize any
  non-JSON string, so MCP `create_task` / `update_task` and
  `convoy tasks update --description` all store doc JSON. Once the task has a
  live doc, `update` merges the write into it instead
  ([Agent edits](collaborative-documents.md#agent-edits)).
- Replace: `tasks.core.replaceInDescription` (MCP
  `replace_in_task_description`, `convoy tasks replace-description`) matches
  an exact string in the Markdown, with the artifact rules: one match unless
  `replaceAll`, and zero matches is an error.
- Reads: MCP `get_task` / `get_tasks` return Markdown. `tasks.core.getById`
  and `tasks.core.getByRefs` take `descriptionFormat: "markdown"`, which
  `convoy tasks get` and `convoy tasks refs` pass. Without it they return the
  stored JSON, which is what the web app reads. No raw-JSON flag exists for
  agents: the Markdown carries everything the schema holds.

## Markdown Copy

- The toolbar exposes an icon-only `Copy as markdown` action.
- Clicking the action copies the current editor document to the clipboard as markdown without mutating editor content or stealing editor focus on pointer down.
- The copied Markdown is the same text agents read (see [Markdown](#markdown)).
- If the Clipboard API is unavailable or copying fails, the editor fails soft and reports the failure without changing the description.

## Toolbar

- Marks: bold, italic, strike, underline, highlight (one color, `Mod-Shift-H`), link, image.
- No text alignment control (see [One schema](#one-schema)).
- `Insert table` adds a table; see [Tables](#tables). Horizontal rules render
  and can be edited, but have no insert button. They come from agents and
  paste.
- The toolbar stays one row. When it has less than 560px for its actions,
  undo, redo, quote, code block, strike, underline, highlight, `Insert table`
  and `Copy as markdown` move into a `More formatting` menu at the end;
  headings, lists, bold, italic, link and image stay inline. A toolbar narrower than that scrolls horizontally.
- A live description ends the toolbar with the avatars of the other people in
  it ([Collaborative documents → Presence](collaborative-documents.md#presence)).
  Arrow keys reach them like the buttons; a toolbar item that isn't a button
  joins the one Tab stop with `data-toolbar-item`. Whatever ends the toolbar
  (avatars, the mobile table of contents) counts against that 560px.

## Tables

Every Tiptap editor (descriptions, Markdown artifacts) has the same table
controls (OS-2956). They live in
`components/blocks/tasks/task-description-table-controls.tsx`.

- `Insert table` in the toolbar puts a 3×3 table with a header row at the
  caret. It is disabled while either end of the selection is in a table or a
  code block: a table there would land inside a cell, and a Markdown cell
  can't hold one.
- While the editor has focus and the caret is in a cell, that cell gets a
  blue outline and two small chevron buttons appear (OS-3048): `Column
  options` centered above the cell on the table's top edge, and `Row options`
  centered beside it on the table's left edge. A text range inside one cell, or
  a selection of several cells, counts too (the outline and buttons follow the
  cell the selection's head is in); a range that reaches outside the cell
  shows none of them. The column menu: add column left or right, delete
  column, delete table. The row menu: add row above or below, delete row,
  delete table. Delete table is in both so neither handle hides it. Delete row
  and delete column are disabled on the last row or column, and follow edits
  made while the menu is open. The controls move with the caret from cell to
  cell. An open menu belongs to its table: it closes when someone else
  deletes that table or the caret moves to another one.
- Neither button sits on a column border, so dragging a border only resizes
  the column (OS-3041) and never opens a menu.
- `Shift+F10` opens the row menu from the keyboard, focused on its first item.
  `Shift+F10` again inside an open menu switches to the other one, row to
  column and back. Picking an action or pressing Escape puts focus back in
  the editor with the caret where it was. Closing it by clicking or focusing
  elsewhere leaves focus there. Tab stays with the table: it moves between
  cells and adds a row in the last one. The shortcut is listed in the
  shortcuts dialog and in [Keyboard navigation](keyboard-navigation.md).
- The first row is always the header, since a GFM table has exactly one,
  there. After a menu action, the first row's cells become header cells and
  the rest plain cells. Adding a row above the header makes the new row the
  header; deleting the header promotes the next row. Only the table the
  action ran on changes: after Delete table, the table that follows is left
  as it was. There is no header on/off toggle: a table without a header has
  no Markdown form, and the Markdown would gain an empty header row the
  screen doesn't show.
- Read-only editors show neither control.
- No CLI command: agents edit tables, widths included, as Markdown, through the
  existing description and artifact writes.

### Column widths

- Dragging a column's right border resizes it (OS-3041). Read-only editors
  show the widths but have no handle. While dragging, the column shows its
  new width and the border line follows the mouse; the width saves on release
  (OS-3171).
  A drag ends without resizing when its
  table is deleted (by a collaborator, say) or the editor turns read-only. A width is in pixels, the unit Tiptap
  resizes in. A table wider than its editor scrolls sideways, so a table sized
  in the expanded artifact view scrolls in the narrower description sidebar.
- The widths are written as an HTML comment on the line above the table:
  `<!-- table-widths: 240 160 auto -->`. Each entry is one column's `colwidth`,
  and `auto` is a column nobody resized, which sizes itself. A table with no
  resized column gets no comment, so existing descriptions and tables agents
  write keep their Markdown.
- Reading, the comment joins the table on the next line; only a line that
  holds nothing but the comment counts. Missing entries are `auto`, extra ones
  are dropped, and an entry that is not a positive whole number is `auto`. A
  comment with no table under it, or with another comment under it, stays
  literal text, in the browser's parser too.
  GitHub and other Markdown renderers hide the comment.
- Agents keep the widths because the comment is part of the Markdown they
  read: `replace_in_task_description` on a cell leaves it alone, and an
  `update_task` rewrite copies it. An agent adding a column adds `auto`.
- Rejected: widths from the dash count in the `| --- |` row, as Pandoc does.
  The serializer already pads that row to the cell text, so every existing
  table would gain widths, and a `|---|` rewrite would drop them unseen.

## Heading Menu

- The heading dropdown exposes an explicit `Normal text` option as the first menu item.
- Selecting `Normal text` converts the current convertible block selection back to a paragraph.
- Selecting the currently active heading level still toggles that block back to paragraph text.
- The heading dropdown trigger remains unchanged: same icon, same label, and heading-active trigger state.

## Link Popover

- Clicking the link toolbar button opens the link popover without immediately dismissing it.
- Opening the link popover preserves the active editor focus/selection long enough for link commands to operate on the current selection.
- The link URL input owns arrow-key, Home/End, Tab, and text-editing interactions while it is focused.
- Existing link marks in the current selection do not auto-open the popover on initial task load.
- The link popover remains interactive after opening and exposes the URL input plus apply/open/remove actions.

## Related

- See `docs/specs/task-detail-title-input.md` for title-editing rules in the same sidebar.
- See `docs/specs/task-attachments.md` for attachment and clipboard-image behavior around the task sidebar.
