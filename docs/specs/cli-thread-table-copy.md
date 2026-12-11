# Copy a Rendered Table

Agents often reply with a Markdown table. Pasting a selection of the rendered
table into Slack or an email gives broken cells, so each rendered table offers
a copy menu (OS-2885).

## Scope

- `apps/web/components/blocks/table-copy/`, mounted as the `table` override in
  `apps/web/components/ai-elements/message.tsx`.
- Every table `MessageResponse` renders: thread replies, plans, reasoning, task
  comments, GitHub bodies. Markdown artifacts use the editor, not
  `MessageResponse`, and have no menu.
- No CLI command: copying is a browser clipboard action (rule 19 exception).

## Trigger

- A `Copy table` icon button sits in the table's top-right corner. It shows on
  hover or keyboard focus of the table, and always on touch screens.
  The last header cell gets extra right padding so its text never sits under
  the button. A table wide enough to scroll sideways can still pass header
  text under it while scrolled.
- It opens a menu with three items, in order:
  - `Copy as aligned text`
  - `Copy as HTML`
  - `Copy as image`

## Formats

Cells are read as plain text from the rendered table (Streamdown's
`extractTableDataFromElement`). Bold, links, and inline code keep their text
and drop their formatting. Runs of whitespace inside a cell collapse to one
space.

- **Aligned text:** the header row, a dash rule, then the body rows. Each
  column is padded with spaces to its widest cell; columns are two spaces
  apart; trailing spaces are trimmed. Width counts code points, so wide CJK or
  emoji characters can misalign a column.
- **HTML:** a `<table>` with inline borders and padding, so Google Docs,
  Notion, and email clients paste a real table. The clipboard item also carries
  the aligned text as `text/plain` for targets that only take text.
- **Image:** a PNG drawn on a canvas at 2× scale: white background, dark text,
  grey grid, bold header row on a light grey fill. No DOM-to-image dependency.
  A large table drops toward 1× to stay within 16,384 px a side and 16.7M
  pixels (Safari's canvas cap). Past that the copy stops before touching the
  clipboard and toasts
  `Table is too large for an image. Copy it as HTML or aligned text.`

## Feedback

- Success toasts `Table copied`.
- A browser without `navigator.clipboard.write` or `ClipboardItem` toasts
  `Clipboard is not available`. A failed write toasts `Failed to copy table`.
