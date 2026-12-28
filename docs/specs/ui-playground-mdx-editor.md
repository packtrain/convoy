# App MDXEditor Playground Specification

This document defines the reusable MDX editor in `apps/web` and its playground demo route in the main web app.

## Scope

- Applies to `apps/web/components/mdx-editor/` and `apps/web/app/playground/mdx-editor/`.
- Covers the reusable editor kit plus the web-app playground demo route.
- Does not cover visual parity with the Tiptap UI.

## Project Shape

- Reusable editor code lives under `apps/web/components/mdx-editor/`.
- The editor kit remains self-contained within that folder, including any local UI primitives and its stylesheet.
- Playground-only preview/evaluation UI lives under `apps/web/app/playground/mdx-editor/`.
- The web-app playground shell consumes the shared editor but remains separate from it.

## Routes

- `/playground`
  - Acts as the main playground index for `apps/web`.
  - Links to `/playground/mdx-editor`.
- `/playground/mdx-editor`
  - Hosts the MDX editor playground.
- `/playground/mermaid-diagrams`
  - The shared editor, seeded with one Mermaid diagram of each common type, an invalid diagram, and a plain code block.

## MDX Editor Demo

- The editor runs client-side only.
- The editor shell should clip the toolbar within the same rounded container so the top corners read as one surface rather than a rounded body plus a protruding top bar.
- The page uses a responsive split layout:
  - wide screens: editor left, preview/source right
  - narrow screens: stacked layout
- The editor is seeded with representative starter content.
- Editor state remains local to the playground page.
- Every edit updates the rendered preview and the raw MDX source panel.
- The starter document includes a GitHub-flavored Markdown table so rich-text editing, rendered preview, and serialized source are exercised together.
- The kit has no table of contents. Markdown artifacts, its only user, moved to the Tiptap editor in OS-2894, and their table of contents moved with them to `apps/web/components/blocks/artifacts/artifact-editor/`. Its behavior is in [Task artifacts](task-artifacts.md#table-of-contents).

## Reusable Kit Boundary

- The reusable unit is the editor kit only, not the playground shell.
- The kit exports a single controlled editor component:
  - `MdxEditor`
  - props: `value`, `onChange`, optional `baselineMarkdown`, optional `className`, optional `theme`, optional `showDiffMode`, optional `stickyToolbar`, optional `toolbar`, optional `density`, optional `disabled`
- The kit must not depend on:
  - `next/link`
  - preview rendering logic
  - demo copy or layout chrome
- Theme-specific MDXEditor and CodeMirror overrides belong in the kit stylesheet; shared theme tokens needed by the editor may be provided by app-global CSS.
- Rich-text spacing keeps a visible gap when a level 1-4 heading is immediately followed by a paragraph.
- Source and diff CodeMirror views use 16px editor text for readability.
- Compact rich-text density keeps compact content padding.
- Rich-text import normalizes unsafe raw angle-bracket prose and prose colon-directive markers outside code so literal placeholders such as `<project role>` and command names such as `web:lint` remain visible as text instead of being parsed as MDX/JSX or unsupported directives. Autolinks are no exception: MDX has no autolink syntax, so `<https://example.com>` and `<person@example.com>` are escaped to text rather than left to fail the parse.
- Rich-text export removes editor-only angle-bracket and colon-directive escapes outside code before publishing changes, and decodes the HTML character references the serializer emits for prose (`&amp;`, `&lt;`, `&#x20;`) so `Logging & Audit Trail` is stored as typed. References inside code stay verbatim. Opening and saving unedited Markdown preserves raw angle-bracket placeholders and command names instead of storing escape sequences or HTML entities.
- Rich-text import preserves fenced code blocks as editable code blocks. Unsupported or unlabeled no-metadata fences fall back to plain-text code-block editing instead of failing the whole document.

## Capabilities

- The initial plugin set must support:
  - admonitions via directives
  - admonition insertion from the toolbar for `note`, `tip`, `info`, `caution`, and `danger`
  - headings
  - lists
  - blockquotes
  - thematic breaks / horizontal rules
  - GitHub-flavored Markdown tables, including cell editing, alignment serialization, row/column controls, and a toolbar insertion action
  - links
  - markdown shortcuts
  - source/diff mode
  - a basic formatting toolbar
- The toolbar mode switch is a single cycling button:
  - when `showDiffMode` is `true`, it cycles `rich-text -> diff -> source -> rich-text`
  - when `showDiffMode` is `false`, it cycles `rich-text -> source -> rich-text`
- Mermaid diagrams: see [Mermaid code blocks](#mermaid-code-blocks).
- When source or diff mode returns to rich text, the editor normalizes the current source markdown before MDXEditor re-imports it.

## Mermaid Code Blocks

- A ` ```mermaid ` fence renders as a diagram, here, in artifacts and in chat. The language matches in any case (`Mermaid`, `MERMAID`), and saving keeps the case the author typed (OS-3403). `Mermaid` is in the code-block language picker, so switching an existing block to it renders the diagram at once.
- The markdown stays a plain fenced code block: saving, source/diff mode, and CLI/MCP reads see the fence unchanged.
- The source editor is hidden by default. The diagram's **Edit diagram source** button reveals it under the diagram and focuses it. The diagram re-renders as the source changes. When focus moves to another part of the editor, the source folds away again.
- While the source is mid-edit and fails to parse, the last good diagram stays and the parser message shows under it. A diagram that never parsed shows the message, the raw source, and the edit button.
- Rendering uses `mermaid` through `@streamdown/mermaid` (the instance chat uses), loaded lazily on the first diagram. `securityLevel: "strict"` sanitizes the SVG. The theme follows the app theme: `neutral` in light mode, `dark` in dark mode.
- Mermaid's `initialize` is global and persists across client navigation, so every renderer passes its theme on each render. Chat passes the same mapping through Streamdown's `mermaid.config`; without it, chat would draw with whatever theme the editor set last.

### Diagram viewer

- A toolbar in the diagram's top-right corner appears on hover or keyboard focus (always on touch devices): edit source, download, fullscreen, zoom out, zoom in, reset view. The buttons are the app's ghost `icon-sm` buttons with `TooltipExt` labels (see [Panel header icon buttons](../guidelines/frontend-development.md#panel-header-icon-buttons)), in a frame styled like the code block's language toolbar. The toolbar stays visible while its download popover is open.
- Inline, the diagram shows at natural size, scaled down to the content width. Diagrams taller than `40rem` clip at that height; drag to pan, zoom out, or open fullscreen to see the rest.
- Drag pans. The zoom buttons step by 1.25×, clamped to 0.25×–8×. Inline, ctrl/⌘+wheel (and trackpad pinch) zooms, and a plain wheel scrolls the page. Reset restores 1× with no offset.
- Fullscreen opens a dialog portaled to `<body>` (so transformed ancestors such as the artifact panel can't confine it). The diagram fits the screen, and any wheel zooms. Escape or the close button exits. Fullscreen has its own view state and the same download and zoom controls.
- Download opens a popover with three settings and a **Download** button: **Format** (PNG or SVG, default PNG), **Theme** (Light or Dark, default Light) and a **Transparent background** switch (default off). Settings persist while the diagram stays mounted. The file is saved as `diagram-<theme>.<format>`. The export theme ignores the site theme, so a dark-mode user still gets a light diagram for a document or slide unless they pick Dark.
- An export re-renders the diagram with `%%{init: {"theme": …}}%%` appended to its source. Mermaid applies a directive to that render only, inside its render queue, so the export never changes the global config the on-screen diagrams use. A directive the author wrote is overridden for the export. If the source is invalid mid-edit, the export fails with a toast.
- Unless transparent, the export gets the app's background for its theme (`#ffffff` light, `#131313` dark, matching `--background` in `app/globals.css`): a `background-color` on the SVG root, and a canvas fill for PNG. PNG renders at 2×, scaled down when a side would pass the browser's 16384px canvas limit. Both formats give the SVG pixel dimensions from its `viewBox` and re-serialize it as XML so `foreignObject` labels survive rasterizing.
- Read-only surfaces (`disabled`) block pointer events on the editor. The diagram viewport and toolbar opt back in, so viewers can pan, zoom, open fullscreen, and download. The edit button is hidden there.

## Preview Behavior

- Preview rendering is local and playground-only.
- Preview failures must not interrupt editing.
- When preview compilation fails, the page should show inline feedback while keeping the editor interactive.

## Boundaries

- No Convex or backend changes are part of this feature.
- Preview, raw source, and inspection-only UI remain playground-only behavior.
- Task artifacts don't use the kit since OS-2894. The kit and the artifact editor share `MermaidDiagram` (`components/custom/mermaid-diagram.tsx`, styles in `mermaid-diagram.css`) and the code-block language list (`lib/editor/code-block-languages.ts`).
- Table support is not configurable: every consumer of the kit renders and edits tables, because every surface shows markdown authored elsewhere (skills, prompts, agents) that may contain them.
