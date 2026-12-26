# Quote selected thread text

Select text in a thread message, then click **Add to chat** or press
`Cmd/Ctrl + L`. The selection lands in the composer as a quote block, and the
next message says which part it is about without retyping it.

Lines selected in a diff quote the same way, as a citation with the file path
and line range ([Code lines](#code-lines)).

Tickets: OS-2874, OS-2966 (code lines). Mockup: `/playground/thread-quote`.

## Related specs

- Composer pills and serialization: [cli-composer-file-mentions.md](cli-composer-file-mentions.md)
- Drafts: [cli-thread-drafts.md](cli-thread-drafts.md)
- Shortcuts: [keyboard-navigation.md](keyboard-navigation.md)
- Run diff viewer: [cli-thread-run-diffs.md](cli-thread-run-diffs.md)
- PR reader line comments: [github-integration.md](github-integration.md)

## Selecting

- Any text in the thread's transcript counts: assistant prose, plan cards, tool
  output, user messages. A selection inside an editable field (the inline
  edit-last-message composer, a question answer) does not.
- While a non-empty selection sits in the transcript, a floating **Add to chat
  ⌘L** button shows above it, centred and kept 8px inside the viewport. It is
  placed from the selected lines visible in the transcript, so text running
  past an ellipsis or scrolled away does not move it. When above would cover
  what sits over the transcript (the thread header), it goes below the
  selection instead, and it never leaves the transcript's visible area. It follows the selection while the transcript
  scrolls, and hides when the selection collapses, leaves the transcript, or
  scrolls out of view. Touch screens get the button without the keycap, and
  always below the selection, clear of its handles: the OS copy menu takes the
  space above, so text stays copyable and the button stays tappable.
- `Cmd/Ctrl + L` does the same as the button. It is taken only while the
  selection is in this thread's transcript; anywhere else the browser keeps it
  (focus the address bar). Split panes each listen for their own transcript.
- A selection inside an [Inline fork](cli-thread-fork.md#inline-forks) goes to that
  fork's composer.
- Read-only viewers get neither the button nor the shortcut: quoting writes to
  the composer, and a viewer has none.

## Selection to Markdown

The quote is Markdown, rebuilt from the selected DOM, so tables, code blocks,
lists, headings, links, bold and inline code survive. The rendered message is
parsed with the task description schema and written out by its Markdown
serializer (`lib/tasks/task-description-markdown.ts`); there is no second
Markdown writer.

- A selection inside one block (a few words of a paragraph, a list item or a
  table cell) is inline text, without the block's own syntax. Marks around it
  stay: a word picked out of bold text is still `**bold**`, and a task ref
  picked out of a task link is still a link.
- External links keep their destination. Streamdown renders them as buttons
  (the link-safety dialog), so the button carries the URL on `data-href`.
- User messages are shown as plain pre-wrapped text, so a selection inside
  one is quoted as that text, line breaks kept. In a wider selection their line
  breaks become Markdown hard breaks.
- A selection inside one code block or `pre` (tool output) is a fenced code
  block, keeping the language when the block has one.
- A selection across table rows or list items keeps the table or list. Rows
  picked from a table body get the table's header row back, so a data row is
  never read as column names.
- Code block headers, action buttons and other icon-only buttons are left out.
  A button with text (a Check result row) is content and is kept. Items laid
  out side by side in a flex or grid row (a Check's label and value) are
  separated by a space.
- If the rebuilt Markdown comes out empty, the plain selected text is used.

## In the composer

- The quote is a block inserted at the composer's cursor (where it was when the
  composer lost focus), and the cursor moves to an empty line under it. Quote
  again and the next block goes wherever the cursor is, so quotes and comments
  interleave in one message. No per-quote comment fields.
- The block is a left border and the quoted text, clamped to three lines. No
  rounded corners, background, or source header. The preview skips code fences,
  table separator rows and blank lines, and shows code and tables in mono; the
  message still sends the whole Markdown.
- It can't be edited in place. × on hover (or focus) removes it, and Backspace
  on the line below selects it, then deletes it. A selected quote's left
  border turns the primary color, with no ring or rounding. It shows only while
  the composer has focus, so a restored draft doesn't open with a quote that
  looks about to be deleted.
- A quote inserted while the cursor has a quote block selected goes after that
  block instead of replacing it.
- Drafts keep quote blocks: the composer document is saved with the draft
  ([cli-thread-drafts.md](cli-thread-drafts.md)).

## Sending

A quote block is sent as a Markdown `>` blockquote. A blank line separates it
from the text around it, so the next line isn't pulled into the quote; empty
composer lines next to a quote add nothing. The CLI and agents get plain
Markdown text, so nothing changes outside the web app.

```text
> | Step | Owner |
> |---|---|
> | Popover | web |

Why is the popover web-only?
```

## In a sent message

- A sent message shows each `>` blockquote as the composer's quote block: the
  same left border and muted text, clamped to three lines, with the same lines
  skipped in the preview. The blank line on each side of the quote is the
  block's margin and adds no empty line. The message text is unchanged, so the
  agent and "Copy" still get the whole quote.
- Any run of lines starting with `>` counts, whoever wrote it: the composer, a
  CLI user, or an agent.
- This covers the transcript, steered messages, and the hover preview of a
  queued message. The one-line queue row has no room for a block and keeps the
  `>` text.
- ponytail: the three-line clamp has no way to expand. Add one when someone
  needs to read a long quote back from the transcript.

## Editing a message

Editing a queued message or the last sent message rebuilds the composer from
the message text. `>` blockquotes and code citations come back as quote
blocks, without the blank lines around them, and the message sends as the
same text if nothing is changed. Any text the composer loads goes through the
same step, so an artifact-comments handoff shows its quoted anchor text as a
quote block too.

## Code lines

Diffs render in a shadow DOM, so code is picked by line, not by text
selection.

- **Run diff** (thread sidebar, Changes tab): click a line number to select
  it, drag over the numbers or Shift-click to extend. One selection at a time
  across the files; selecting in another file replaces it, and clicking the
  single selected number again clears it. An **Add to chat ⌘L** row shows
  under the lowest selected line. Clicking a line's code still opens a review
  comment; its number no longer does. The working-tree and history views have
  no line selection.
- **PR reader** (thread sidebar's pull request tab): selecting lines already
  opens the GitHub line-comment editor. In the thread sidebar the same
  **Add to chat ⌘L** row shows above that editor. Quoting closes the editor.
  When commenting is blocked (no Linked GitHub account that may review) there
  is no line selection, so no quoting either. The full reader page has no
  composer and no row.
- `Cmd/Ctrl + L` does what the row does while the row is on screen; a hidden
  tab's row leaves it alone. Read-only viewers get no row.
- The selected rows are quoted with their `+`/`-`/space markers. The range
  names new-file lines, from the selected rows that exist in the new file;
  when only removed rows are selected it reads `removed lines A-B` in old-file
  numbers. Paths are the ones "Mention in reply" uses: from the thread's
  checkout or folder in the run diff, from the repository root in the PR
  reader.
- In the composer the citation is a quote block with a header row: file
  icon, path in mono, and the range. Under it, the lines preview in mono,
  clamped to three. Removing, Backspace and drafts work as for any quote.
- It is sent without `>` markers, as the review-comment header and a fence
  (a longer fence when the code holds one):

  ````text
  @apps/web/foo.ts (lines 40-42):
  ```diff
   const a = 1;
  -const b = 2;
  +const b = 20;
  ```
  ````

- A sent message shows each such block as a chip: file icon, file name and
  range. Hovering or focusing the chip shows the path and the quoted lines.
  The pattern also matches review-comment excerpts
  ([cli-thread-run-diffs.md](cli-thread-run-diffs.md#inline-review-comments-os-1155)),
  so those show as chips too, with their note as text after them.
- ponytail: full-file tabs have no line selection yet. Add it with pierre's
  `File` line selection when someone asks.

## No CLI command

Quoting is an input aid for the web composer. An agent or CLI user who wants to
quote writes the `>` lines, or the `@path (lines A-B):` header and a fence, in
their message, so there is no `convoy` command
(AGENTS.md hard rule 19).
