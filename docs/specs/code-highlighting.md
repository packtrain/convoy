# Code highlighting

How the web app colors code in a thread without blocking the page (OS-3192).
Themes are a separate subject:
[Code diff theme](cli-thread-run-diffs.md#code-diff-theme-os-1684).

## Rules

- Shiki runs in a Web Worker for markdown code blocks and for the diffs and
  files inside tool rows. The main thread only renders the result.
- The settled HTML is the same as when Shiki ran on the main thread. The markdown
  worker uses the same Shiki version and options as `@streamdown/code`, and
  one highlighter per language and theme pair.
- Code is readable before it is colored. A block or diff shows plain text at its
  final line count first, then its colors.
- Highlighting never fails a view. Without `Worker`, or when a worker script
  does not load, the code highlights on the main thread as before.

## Markdown code blocks

`lib/code-highlighting/markdown-code-plugin.ts` wraps the `@streamdown/code`
plugin and replaces its `highlight`. All blocks share one worker.

- `ThreadRoutePreloader` starts the worker while the thread's data loads. Its
  start takes several hundred milliseconds (Shiki, its WebAssembly and the `ts`
  grammar), which the first block would otherwise wait for.
- At most 1,500 tokens render per animation frame, in the order the blocks were
  requested. `TextPart` upgrades the newest text first, so the blocks at the
  bottom of the thread get their colors first.
- A block over 1,500 tokens renders alone, as a React transition. Smaller blocks
  are not transitions: React would hold them until every queued markdown
  upgrade had rendered.
- The last 200 highlighted blocks per theme pair stay in memory, so a row that
  scrolls back into view has its colors at once.

## Diffs and files in tool rows

`DiffWorkerPool` (`lib/code-highlighting/diff-worker-pool.tsx`) wraps the
transcript and gives `@pierre/diffs` its own worker pool, with one worker.

- The pool starts when the page is idle. Diffs receive it only once the worker
  has answered, because a diff that holds a pool that never starts stays blank.
- The pool's theme overrides the theme each diff passes, so `DiffWorkerPool`
  updates it when the code diff theme changes.
- The Changes tab, pull request and worktree diffs are outside the wrapper and
  still highlight on the main thread.

## Text waiting for markdown

`TextPart` shows plain text until its upgrade runs. That text has
`content-visibility: auto`, so the browser does not lay out off-screen text that
is about to be replaced.

No CLI command: this changes how the browser renders, not what a user or agent
can do (hard rule 19).
