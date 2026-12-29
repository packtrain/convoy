# Composer @-File Mentions Specification

Typing `@` in a thread composer opens a file autocomplete for the selected
working directory, served live by the connected CLI. Selecting a file inserts
an atomic pill that serializes as inline `@path` text — Claude Code / Codex
resolve `@path` natively, so no structured payload accompanies the message.
The same menu also lists models; see [Model mentions](#model-mentions-os-2739).

Ticket: OS-1144 (part of the OS-1141 epic). Modeled on t3code
(`docs/analysis/t3code-file-mentions.md`).

## Related Specs

- Slash commands (the sibling `/` trigger and pill pattern): `docs/specs/slash-commands.md`
- Worktree op channel: `docs/specs/cli-worktrees.md`
- Run diffs (the op kinds this shares infrastructure with): `docs/specs/cli-thread-run-diffs.md`

## User-visible behavior

- An `@` token at the caret (start of text or after whitespace, no `@` or
  whitespace inside: `/(?:^|\s)(@[^\s@]*)$/`) opens the suggestion menu at the
  caret, listing up to 50 matching repo files — basename emphasized, directory
  muted. A bare `@` lists the top files alphabetically.
- A `Shift+Enter` hard line break counts as whitespace for that match, so the
  trigger fires at the start of every continuation line, not just the first
  line of the composer. Slash-command and file-mention pills are the opposite:
  they count as non-whitespace content, so `@` directly after a pill stays
  plain text.
- The list searches the **selected working directory** of the composer
  (threads page, task sidebar, and existing-thread
  composers). No file rows when no profile/path is resolved or the agent is
  **offline**. The Artifacts section still applies offline: for a searchable
  or empty query it shows "Searching artifacts…" or "No artifacts found" and
  keeps the menu open. Only when no section applies (no attachment or model
  rows, and a query with nothing to search, like `@./`) does `@` stay plain
  text.
- Arrow keys navigate, Enter/Tab select, Escape dismisses — identical to the
  slash-command menu. Losing editor focus dismisses it too, on the same terms
  (`docs/specs/slash-commands.md` → Composer Behavior). While a newer query is
  loading, the previous results stay rendered. With the agent online, the
  Files section shows from the first keystroke: until rows arrive it holds a
  "Searching files…" row with a spinner, or "No files found", so arriving
  files don't shift the attachments, artifacts and models around them.
  Enter and Tab wait while the open menu has nothing to pick, or while a
  section above the highlighted row is still searching; Shift+Enter (Enter on
  touch) still adds a line. The rules are in
  [project-artifacts.md](project-artifacts.md#threads).
- Selection replaces the `@query` token with a blue pill (same accent as
  slash-command pills) displaying `@path`, plus a trailing space. The pill is
  atomic (deleted as a unit).
- The message text sent to the agent contains plain `@path` at the pill's
  position. Drafts persist pills via the stored editor JSON; text loaded
  without it follows [Restored and sent text](#restored-and-sent-text).
- The `/` trigger takes precedence when both could match (mutually exclusive
  tokens in practice).
- **Mention in reply (OS-1159)**: Changes-card file rows and diff-viewer
  section headers offer a mention action that appends the file's `@path`
  pill to the end of the composer draft (with a separating space) and
  focuses it. Imperative path: `ThreadComposerControllerApi.insertFileMention`
  → the textarea's `mentionApiRef` → the Tiptap `insertFileMention` command.
  It works regardless of agent online state (the pill is just text on send);
  it no-ops fail-soft when the composer is unmounted.

## Restored and sent text

The message stores only `@path`, so a pill is recognized from the text: when a
composer loads text (a draft, an edited message, a stored prompt) and in sent
and queued messages.

- `@` must start a token, and the path's last segment must have an extension
  that starts with a letter. `@src/foo.ts`, `@README.md` and `@.env.local`
  become pills; `@types/node`, `@radix-ui/react-slot` and `me@acme.com` stay
  text. Closing punctuation stays outside the pill.
- Nothing checks that the file exists. A package named like a file
  (`@vercel/next.js`) shows as a pill, and a file without an extension
  (`@Makefile`) or with a space in its path stays text. The agent receives the
  same text either way.
- Typing never triggers this; it runs only on loaded text.

## Search pipeline

```
keystroke → @-token detect (client, sync) → 150 ms debounce
  → cliWorktreeOps.enqueue { kind: "searchFiles", pathId, query }
  → CLI: searchWorkspaceFiles(op.path, op.query) → complete { files }
  → web watches the op row → menu renders
```

- Op rows carry a typed optional `query` column and are TTL-pruned after 10
  minutes (`FILE_OP_TTL_MS`). Empty-string queries are valid; a missing query
  is rejected (`SEARCH_FILES_QUERY_MISSING`).
- One op per debounced keystroke; a newer enqueue replaces the watched op and
  stale results are never consumed. Accepted v1 caveat: each search
  round-trips web→Convex→CLI→Convex→web (~300–700 ms debounced). Upgrade path
  if sluggish: the CLI uploads a gzipped file index once per claim and the
  client filters locally.

## CLI file index (`apps/cli/src/lib/git/file-index.ts`)

- Listing: `git ls-files --cached --others --exclude-standard -z` (tracked +
  untracked-but-not-ignored). Non-git paths fall back to a recursive fs walk
  skipping `.git`, `node_modules`, `.next`, `.turbo`, `dist`, `build`, `out`,
  `.cache`, `.convex`. Capped at 25k entries.
- Cache: in-memory per-cwd promise cache, 15 s TTL, max 4 cwds (concurrent
  builds dedupe onto one promise).
- Search: query normalized (trim, strip leading `@`/`.`/`/`, lowercase),
  substring filter, t3code basename-first scoring (exact basename 0 → exact
  path 1 → basename prefix 2 → path prefix 3 → `/query` segment 4 →
  substring 5), sorted by score then path, top 50. Files only — no directory
  entries in v1.
- Version skew: a pre-0.19 CLI fails the op cleanly (fail-soft); the menu
  shows "No files found". Restarting the agent picks up the handler.

## Web pieces

- `components/blocks/thread/prompt-input-file-mention-extension.ts` — the
  `fileMention` Tiptap inline atom node (attrs `{ path }`), cloned from the
  slash-command extension; `renderText` → `@path`.
- `lib/threads/hooks/use-file-mention-search.ts` — debounce + enqueue + watch.
  Uses the raw Convex client (`useConvex`), not `useQuery`/`useMutation`, so
  the composer renders without a provider in unit tests; the hook is inert
  when the client, context, or query is absent.
- `prompt-input-tiptap-textarea.tsx` — dual-trigger `getSuggestionState`
  (`kind: "slash" | "file"`); file results arrive async and are mirrored into
  a ref for the keyboard handler; `serializeNode` maps `fileMention` nodes to
  `@path`.
- `thread-composer.tsx` — derives `FileMentionContext` (profileId, pathId,
  isProfileOnline) from the resolved context selectors and passes it down.
  The agent-automation config editor passes none (no live path) — mentions
  are unavailable there by design.

## QA checklist

- `@` in a new-thread composer with a connected agent lists repo files;
  typing narrows with basename matches first.
- Enter inserts a blue `@path` pill; the sent message contains plain `@path`.
- `@` with the agent offline lists only attachments, artifacts and models.
  `@zzz` shows "No artifacts found" and Enter does nothing until Escape;
  `@./` with no attachment or model rows stays plain text.
- Slash commands still work; `/` and `@` menus never show simultaneously.
- Backspace deletes a pill atomically.

## Attachment mentions

`@` also selects a current attachment locally (OS-2767). Matching attachments
come first, under an Attachments heading, then artifacts under Artifacts
([project artifacts](project-artifacts.md#threads), OS-2865), then repository
paths under Files, then models under Models. A heading shows only when its
section has rows, except Files while the agent is online.
Pasting files inserts references immediately, while picker and drop only attach.
See [attachment references](cli-message-attachments.md#attachment-references-in-the-composer)
for identity, upload states, naming, and restoration rules.

## Model mentions (OS-2739)

The `@` menu also lists models, so a message can name one (for example "ask
@Opus 5.5 to review this"). A mention is text and nothing else: it starts no
thread and changes no selector. The agent reads the slug and can pass it to
`convoy threads create --cli-type <runtime> --cli-model <model>`. No CLI
command is needed; the CLI already accepts the slug.

### Menu

- Same trigger, same token rule, same keyboard handling as file mentions.
  Models are listed **after** the file results; typing narrows both. A bare
  `@` therefore shows attachments first, then artifacts, then files, and models
  at the bottom.
- Models are matched by case-insensitive substring on the label and on the
  runtime name, so `@claude` and `@opus` both find Claude Opus 5.5.
- Sources, read with `getCliModelOptions(runtime, availableClis)` for the
  composer's selected profile:
  - Claude Code and Codex: their built-in catalogs, always listed. Codex on
    AWS lists only the models its provider serves, as the model selector does.
  - Antigravity: the profile's advertised catalog, listed only when the
    profile has reported one.
  - The `default` slot and legacy slots the selector no longer offers are left
    out. OpenCode and Cursor are out of scope.
- Models need no online agent. With the agent offline or no working directory
  resolved, the menu shows attachments, artifacts and models only.
- Each row: runtime icon, model label, muted runtime name.

### Pill and wire format

- Selecting a model inserts an atomic `modelMention` pill (attrs
  `{ runtime, model, label }`) plus a trailing space. The pill shows the
  runtime icon and the label, with the label in the runtime's color.
- The message text sent to the agent is a markdown link:
  `@[Claude Opus 5.5](model:claude-code/opus-5-5)`. The slug after `model:`
  is `<runtime>/<cliModel>`, exactly the values `threads create` takes.
- Color follows the **runtime**, not the model's vendor (OS-2740): Claude
  Code orange, Codex the normal text color, Antigravity blue. An Antigravity
  Claude model is blue, so the color tells you which CLI runs it.

### Sent messages and restore

- The sent-message view turns each `@[label](model:runtime/model)` token into
  the same colored pill, hiding the slug. A token whose runtime is not one of
  the three stays plain text.
- A draft rebuilt from plain text (`plainTextToDoc`) and an edited message or
  stored prompt rebuilt with `buildComposerJsonFromPromptContent` turn the
  same tokens back into pills, so the slug never shows in the composer.
- Pasting text into the composer turns the same tokens into pills too
  (`transformPasted` on the `modelMention` node, so text copied from another
  editor converts as well; Tiptap paste rules skip that case).
- A thread title derived from the first message (`deriveTitleFromSeed`)
  replaces each token with its label.
