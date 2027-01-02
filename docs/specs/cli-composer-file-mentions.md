# Composer @-File Mentions Specification

Typing `@` in a thread composer opens a file autocomplete for the selected
working directory, served live by the connected CLI. Selecting a file inserts
an atomic pill that serializes as inline `@path` text — Claude Code / Codex
resolve `@path` natively, so no structured payload accompanies the message.
The same menu lists attachments, artifacts, agents, people, Skills, workflows,
automations, task Lists and models; see [Filters](#filters-os-3439). A second `@` turns the
menu into one that [changes the thread's settings](#thread-settings-os-3446).

Ticket: OS-1144 (part of the OS-1141 epic). Modeled on t3code
(`docs/analysis/t3code-file-mentions.md`).

## Related Specs

- Slash commands (the sibling `/` trigger and pill pattern): `docs/specs/slash-commands.md`
- Worktree op channel: `docs/specs/cli-worktrees.md`
- Run diffs (the op kinds this shares infrastructure with): `docs/specs/cli-thread-run-diffs.md`

## User-visible behavior

- An `@` token at the caret (start of text or after whitespace, no further `@`
  or whitespace inside: `/(?:^|\s)(@@?[^\s@]*)$/`) opens the suggestion menu at the
  `@`, listing up to 50 matching repo files — basename emphasized, directory
  muted. A bare `@` lists the top files alphabetically. The menu's left edge
  follows the `@` rather than the caret, so it holds still while the token
  grows.
- A `Shift+Enter` hard line break counts as whitespace for that match, so the
  trigger fires at the start of every continuation line, not just the first
  line of the composer. Slash-command and file-mention pills are the opposite:
  they count as non-whitespace content, so `@` directly after a pill stays
  plain text.
- The list searches the **selected working directory** of the composer
  (threads page, task sidebar, and existing-thread
  composers). No file rows when no profile/path is resolved or the agent is
  **offline**. The Artifacts section still applies offline: for a searchable
  or empty query it holds the menu open while it searches and when it finds
  nothing. Only when no section applies (no row in any category,
  and a query with nothing to search, like `@./`) does `@` stay plain text.
- Arrow keys navigate, Enter/Tab select, Escape dismisses — identical to the
  slash-command menu, except that Tab takes a
  [suggested category](#filters-os-3439) first. After Escape the `@` menu stays
  closed while the same word grows (`@types/node`); any deletion opens it
  again. Inside a dialog or popover, the
  first Escape closes only the menu and the second closes the host. Losing editor focus dismisses it too, on the same terms
  (`docs/specs/slash-commands.md` → Composer Behavior). While a newer query is
  loading, the previous results stay rendered. With the agent online, the
  Files section shows from the first keystroke: until rows arrive it holds a
  skeleton row ("Searching files…" to a screen reader), or "No files found", so arriving
  files don't shift the attachments, artifacts and models around them.
  Enter waits while the open menu has nothing to pick, and Enter and Tab wait
  while a section above the highlighted row is still searching; while they wait,
  Shift+Enter (Enter on touch) still adds a line. Tab with nothing to pick
  moves the focus on once no list is searching. Shift+Tab is the composer's
  [mode shortcut](cli-thread-modes.md), so the menus let it through. With a row to pick, those pick
  it too. The rules are in
  [project-artifacts.md](project-artifacts.md#threads).
- Selection replaces the `@query` token with a pill displaying `@path` in
  the text color and medium weight, plus a trailing space. The pill is atomic
  (deleted as a unit).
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
  stale results are never consumed: one effect owns a search from its request to
  its result, and the next search stops it. A failed request or read ends the
  search with no files. Accepted v1 caveat: each search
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
  (`kind: "slash" | "mention" | "pullRequest"`); `serializeNode` maps
  `fileMention` nodes to `@path`.
- `mention-menu/`: the categories, the menu, and its keyboard. See
  [Filters](#filters-os-3439).
- `thread-composer.tsx` — derives `FileMentionContext` (profileId, pathId,
  isProfileOnline) from the resolved context selectors and passes it down.
  The agent-automation config editor passes none (no live path) — mentions
  are unavailable there by design.

## QA checklist

- `@` in a new-thread composer with a connected agent lists repo files;
  typing narrows with basename matches first.
- Enter inserts an `@path` pill; the sent message contains plain `@path`.
- `@` with the CLI offline lists everything but files; `@f:` says why.
  `@zzz` shows "No results found" and Enter does nothing until Escape;
  `@./` with no attachment or model rows stays plain text.
- Slash commands still work; `/` and `@` menus never show simultaneously.
- Backspace deletes a pill atomically.
- Every prefix and alias opens its category alone. Clicking Models after
  `@claude` lists only models, and All brings the other sections back.
- In the task list's Runs popover, `@` lists agents at once and opens no
  subscription for them.
- An agent, person, Skill, workflow, automation and List pill survives a reload, a
  send, and an edit of the sent message.

## Attachment mentions

`@` also selects a current attachment locally (OS-2767), under an Attachments
heading. The order of every section is in [Filters](#filters-os-3439).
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
  Models are the last section of a mixed list, after the files. `@m:` lists
  them alone.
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
  resolved, the menu leaves out only the files.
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

## Filters (OS-3439)

A row of filters stays above the results: All, then one per category. A prefix
typed after `@` does the same.

| Filter | Prefixes | Lists |
| --- | --- | --- |
| Agents | `@agent:` `@a:` | the project's agents |
| People | `@person:` `@p:` | the project's [members](#agent-person-workflow-and-automation-mentions) |
| Skills | `@skill:` `@s:` | the project's [Skills](#skill-mentions-os-3441) |
| Models | `@model:` `@m:` | [models](#model-mentions-os-2739) |
| Files | `@file:` `@f:` | files of the working directory |
| Attachments | `@attachment:` `@att:` | the draft's [attachments](#attachment-mentions) |
| Artifacts | `@artifact:` `@art:` | [artifacts](project-artifacts.md#threads) |
| Workflows | `@workflow:` `@w:` | the project's workflows |
| Automations | `@automation:` `@au:` | the project's automations |
| Lists | `@list:` `@l:` | the project's [task Lists](#list-mentions-os-3511) |

- **The token is the filter.** Clicking a filter rewrites the token and keeps
  the query: Models after `@claude` makes it `@model:claude`, and All makes it
  `@claude` again. No other state exists, so typing and clicking can't disagree.
  One limit follows: All can't show a query that itself starts with a prefix
  (`@file:a:foo` becomes `@a:foo`, which is Agents).
- A known prefix needs its colon and ignores case. It opens that category even
  with no query. An unknown prefix (`@foo:bar`) and a path (`@agent/review.ts`)
  are ordinary searches of everything.
- While you type a name that starts a prefix, an alias or a filter's label, a
  "Search in" section above the results suggests those categories with both
  prefixes. Tab completes the first one, which carries a "Tab" key hint. The
  highlight starts on the first result, so Enter on `@agents` still inserts
  `AGENTS.md`. Enter completes a category once the arrow keys are on it, or when
  the search ends with no result. A click always completes it.
- Backspace on an empty scoped query (`@model:`) leaves `@` and All.
- After a known prefix, except Files, the query can have spaces, so `@p:maria s`
  finds Maria Santos and `@@m:opus 5.6` that model. It takes up to four words
  with one space between them. Once a second word finds nothing the menu closes
  and stays closed as with Escape, since the words are the message. Another filter keeps only the first word.
  Without a prefix, a space ends the search.
- A category with no match says so ("No models found") and never lists another
  category. The mixed list leaves out a section with no rows, except Artifacts
  and Files, which say so in place so the rows under them don't jump on each
  keystroke, and a list that is still loading. When nothing matches at all, one
  "No results found" replaces them.
- Without a query, a mixed list shows 4 rows of each kind, so more kinds are in
  sight. Under `@@` a setting's current value is the first of them.
- A composer that takes no artifacts has no Artifacts filter, and one that takes
  no files has no Attachments filter while it has none. An edited message takes
  files but no artifacts. The typed prefix still says why.
- A mixed list shows Attachments, Artifacts, Agents, People, Skills, Workflows,
  Automations, Lists, Files, then Models. Files can fill 50 rows, so the short
  lists go above them. Agents, people, Skills, workflows, automations and Lists
  show at most 8 rows each there, and all of them under their own filter. Artifacts keep their
  cap of 8 under both, with the attached tasks' first, because each search is a
  server read; typing narrows it.
- Agents, people, Skills, workflows, automations and Lists show a name that is the query
  first, then names that start with it, then names with a later word that does.
  A match inside a word (`@re` and Andrew) shows only under the list's own
  filter, so Enter on a short query doesn't take it before a file. A Skill named
  `read-docs` still comes before `README.md` for `@read`; `@f:read` skips it.
- Each section's heading shows its short prefix (Skills `@s:`), so the full list
  teaches the shortcuts.
- The `@` menu is up to 600 px wide and 400 px tall, and stays within the
  composer's edges. It opens above the caret when 280 px fit there, whatever the
  number of rows, so it doesn't change sides as a search narrows. The filters scroll sideways when they don't fit in one row,
  as on a phone, and fade at an edge with more behind it. "Configure thread"
  stays in place next to them ("Configure" on a phone).
- The focus stays in the editor. The rows are a `listbox`: the editor names it
  with `aria-controls` and the highlighted row with `aria-activedescendant`, and
  a status line announces the number of results or why there are none. The status
  line is there before the menu opens, since a screen reader reads only changes
  to a region it knows.
- Every composer with an organization has all of it: new threads, task and
  quick composers, and replies.

`mention-menu/categories.tsx` registers each `@` category once: label, prefixes,
icon, place in the mixed list, and search. The filters, the parser, the
sections and the keyboard all read that list. A kind of thing mentioned by ID
also has a name in `RESOURCE_MENTION_KINDS` (its links) and an entry in
`resource-mentions/kinds.ts` (icon, query, row details), and the types and one
test per kind fail while either is missing.

### Agent, person, workflow and automation mentions

A mention is a reference. It doesn't change the thread's agent, delegate, assign
a task, notify anyone, start a workflow, or run or enable an automation.

- A row shows the name and what the item is: an agent's or workflow's
  description, a person's email, or an automation's trigger. A paused automation
  has a "Paused" badge and can still be mentioned.
- People are found by name (OS-3441). The email shows in the row and never goes
  into the message.
- Items of one kind with the same name also show when they were created (people
  have no such date) and the end of their ID, outside the text that gets cut
  off. The pill's tooltip has the whole ID.
- The lists hold what the project's own pages list: no deleted items, and
  nothing from another project.
- No CLI command is needed. The ID in the mention is what `convoy project-agents`,
  `convoy workflows` and `convoy automations` take. A person's is the user ID a
  task's assignee takes.

### List mentions (OS-3511)

A List is mentioned the same way, and a mention moves no task. The menu has the
system Lists [Backlog and Archived](task-lists.md), then the project's active Lists.

- Rows have the order and the icons of the List dropdown: dashed circle for
  Backlog, box for Archived, then a circle in each List's color, in the project's
  List order. Other kinds sort by name.
- The pill is the same icon and the name in the text color. The link carries no
  color, so the pill reads it from the current project's [subscribed](#reads)
  Lists. In another project's thread, on a shared page, or for an archived List
  the circle is neutral.
- A system List has no row, so its key stands in for the ID: `list:backlog` and
  `list:archived`. `--list` and the MCP tools take a List's ID and `backlog` as
  they are. Archived tasks have no List identifier there; an agent finds them
  with the archived search.
- A List someone archived is not in the menu. A mention of it from before keeps
  its name and ID.
- No CLI command is needed: `convoy lists list` shows the Lists and their IDs.

### Skill mentions (OS-3441)

Picking a Skill under `@` inserts the pill the `/` menu inserts, so a Skill has
one kind of mention. Its link, the check on send, and what the agent reads are
in [skills.md](skills.md#composer-mentions). Picking one sends nothing, and
`/skill:` still works.

- `@` lists the same Skills as `/`: the project's own, matched by name. The
  commands and skills a runtime advertises stay under `/`, because a runtime
  doesn't say which of them are skills.
- The rows come from the `/` catalog, which loads when the composer gets focus,
  so they add no query. They share its failure too: a catalog query that fails
  takes the composer down, as it does for `/`.

### Pill colors

Each kind of mention has its own color, the same in the composer and in the sent
message:

| Kind | Color |
|---|---|
| Person | Blue (`info`) |
| Agent | Teal |
| Workflow | Pink |
| Automation | Yellow |
| Skill | Violet |
| Model | Its runtime's color |
| File, artifact | The text color |
| List | The text color, with the icon in the List's color |

An agent's or workflow's own color stays in the menu. In a pill it would make two
agents look like two kinds, and the link carries only the name and ID.

### Wire format

The message text carries `@[<name>](<kind>:<id>)`, with `agent`, `person`,
`workflow`, `automation` or `list` as the kind, in the form
[models](#pill-and-wire-format) use:
`@[Code Review](agent:pd73…)`. The name is the one at the time of the mention;
the ID stays right after a rename. Brackets and line breaks are left out of the
name, since they would end the link early. If nothing is left, the kind stands
in, or the slug for a model.

The pill shows only the name, so whatever else it carries must not be able to
hide words from the sender. `toResourceMention` accepts only an ID of lowercase
letters and digits, `toModelMention` only a slug its runtime takes (retired ones
included), and both need a name. Links, stored drafts, pasted HTML and thread
titles all go through them; anything refused stays as its visible text.

`splitMentionLinks` (`lib/threads/mention-links.ts`) reads every such link, so
drafts, pastes, queued and edited messages, sent messages and thread titles
treat resources and models alike.

### Reads

- `ResourceMentionSubscriptions`, mounted once in the organization layout, keeps
  the five lists of the [current project](app-sidebar.md#current-project)
  subscribed. Composers ask for the same queries
  with the same arguments, so Convex adds no subscription when a menu opens, and
  the rows are there on the first keystroke. This covers composers that mount on
  demand, like the task list's Runs popover.
- It subscribes only for a role that can run threads (`cli:thread`).
- A composer reads a list only while an open `@` token searches it. That matters
  for a composer of a project other than the current one, which has no standing
  subscription.
- A query that fails leaves its section saying "Couldn't load agents" and breaks
  nothing else, as far as the layout and the menu go: `useQueries` returns the
  error where `useQuery` would throw it through the layout and take every page
  down. A screen that reads the same list itself, like the agent picker of Quick
  thread, still shows its own error.
- Agents and workflows come from the queries their pages use
  (`agents.projectAgents.listByProject`, `workflows.core.listByProject`). The
  agents' includes their prompts, but it changes only when someone edits an
  agent. People come from the assignee picker's `projects.members.listAssignable`,
  which reads each membership and its user, and reruns when a member joins,
  leaves, changes role or edits their profile.
  Automations have `automations.core.listNames`: `list` returns each
  automation's prompt and last run, so a standing subscription to it would send
  every prompt again after every run. `listNames` still reads the whole
  documents and reruns with them, but its result stays the same, so nothing is
  sent.
- Lists have `tasks.lists.listNames`, for the same reason: it returns only names
  and colors, so pinning a List or changing its default view sends nothing. It
  reads at most the 20 active Lists a project can have.
- Files and artifacts are searched only while the token asks for them, so
  `@m:` never waits for a file search or shows its rows.

## Thread settings (OS-3446)

`@@` opens the same menu in "Configure thread" mode. Picking a row changes a
control of the composer. It inserts nothing, sends nothing, and starts no
workflow or automation. A single `@` still only mentions.

| Filter | Prefixes | Picking a row |
| --- | --- | --- |
| Agents | `@@agent:` `@@a:` | sets the new thread's agent, or No agent |
| Workflows | `@@workflow:` `@@w:` | sets the workflow Send will start, or No workflow while one is set |
| Models | `@@model:` `@@m:` | sets the model, and its runtime where that can change |
| Modes | `@@mode:` | sets the mode |
| Effort | `@@effort:` | sets the reasoning effort |

- Everything in [Filters](#filters-os-3439) applies: the token is the filter,
  Tab completes a suggested setting, and the keys are the same. Backspace on
  `@@model:` leaves `@@`, and on `@@` leaves `@` with its mentions.
- `@@review` searches every setting. Each row of such a search ends with its
  action, such as "Set agent"; under one filter, or without a query, the heading
  says it. The current value has a check. A mixed list shows at most 8
  rows per setting. Unlike under `@`, a match inside a word counts there too.
- The best match leads, whichever setting it belongs to: `@@plan` highlights the
  Plan mode above an agent named "Release planner". Equal matches keep the
  table's order. A mode matches by the name it shows only: `agent` is also the
  stored value of Act, which has full access. While the workflows load, only an exact match goes above them,
  so Enter waits rather than take a worse match.
- Without a query the highlight starts on a current value, so Enter on a bare
  `@@` or `@@model:` changes nothing. When no row is current, nothing is
  highlighted and Enter waits for an arrow key or a click.
- A mixed search with no match says "No settings found" and holds Enter, so a
  mistyped shortcut isn't sent. Escape closes the menu and changes nothing.
- **The menu offers what the visible controls allow**, under the same
  conditions, and calls the same handlers. A setting the composer can't change
  has no filter and no rows, and its prefix says why ("This thread's agent can't
  be changed"). A reply has the thread's runtime only, so it lists that
  runtime's models. While the controls are disabled, `@@` is plain text.
- Models are the ones the model selector lists, with the selected runtime's
  first. A runtime the machine doesn't offer has no models or effort here, even
  when it is the selected one; a reply's fixed runtime keeps them. A pick keeps
  the runtime's key when that key has the model. Where the selector groups a
  runtime's models by provider, the row names the provider.
- Picking removes the shortcut and nothing else, and keeps the focus in the
  editor. Picking the current value only removes the shortcut.
- The shortcut goes before the setting changes. A draft that held only the
  shortcut is then empty, so an agent's or workflow's prompt fills it, as it
  does from the selectors. Typed text stays.
- That prompt replaces the text inside the mounted editor, so the focus, the
  attached task, artifacts and files stay, including files still uploading. An
  open menu closes.
  Hosts change `seedKey` for this; a new `draftScopeKey` starts over. A message
  held for [computer setup](cli-user-environments.md#managed-setup) is dropped:
  the new text needs its own Send.
- It works in every composer with these controls, including the ones that store
  a prompt for a workflow step, an automation or a recurring task.
- No CLI command: `@@` only changes the controls of the composer on screen. The
  CLI has no composer, and `convoy threads create` takes the runtime, model and
  effort as flags.

`mention-menu/settings.tsx` registers each setting once, like the categories
above it. `ThreadComposer` builds `ThreadSettingControls` from the props its
controls get, with null for each one that can't be changed.

Agents come from the list the composer's agent selector already has. Workflows
come from the list `@` keeps [subscribed](#reads), read only while a `@@` token
searches them and the composer can start one. Opening the menu adds no
subscription in the current project.
