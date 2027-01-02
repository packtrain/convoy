# CLI One-Shot Commands

This specification defines non-interactive, one-shot `convoy` commands that run once, print results, and exit.

Manual command catalog:
- See `docs/specs/cli-one-shot-manual-tests.md` for copy-pasteable commands to run in this workspace.

## Scope

Commands covered:

- `convoy orgs list`
- `convoy projects list`
- `convoy projects archive|unarchive <project>`
- `convoy projects auto-archive <project>`
- `convoy task-types list`
- `convoy project-agents list`
- `convoy project-agents create ...`
- `convoy project-agents update <projectAgentId> ...`
- `convoy worktree-setups list`
- `convoy worktree-setups get [repo]`
- `convoy worktree-setups set [repo] --file <path> | --script <text>`
- `convoy worktree-setups delete [repo]`
- `convoy prompts list`
- `convoy prompts create ...`
- `convoy prompts update <promptId> ...`
- `convoy skills list`
- `convoy skills show <skillId>`
- `convoy skills create ...`
- `convoy skills update <skillId> ...`
- `convoy skills remove <skillId>`
- `convoy lists list`
- `convoy lists create`
- `convoy lists update <list>`
- `convoy lists set-default <list>`
- `convoy tasks list`
- `convoy tasks closed`
- `convoy tasks search <query>`
- `convoy tasks get <taskId>`
- `convoy tasks refs <REF...>`
- `convoy tasks attach <taskId> <file...>`
- `convoy tasks attachments list <taskId>`
- `convoy tasks attachments download <taskId> <attachmentId> [--output <path>] [--force]`
- `convoy tasks attachments move <taskId> <attachmentId> --to-task <taskId>`
- `convoy tasks attachments delete <taskId> <attachmentId> [--yes]`
- `convoy artifacts list [<taskId|ref> | --task <ref> | --private | --team | --folder <folderId>]`
- `convoy artifacts get <artifactId> [--version <versionId>]`
- `convoy artifacts create [<taskId|ref> | --task <ref> | --project [id]] [--private | --team] [--folder <folderId>] ...`
- `convoy artifacts update <artifactId> [--private | --team] ...`
- `convoy artifacts move <artifactIds...> (--to-task <taskId|ref> | --to-project | --to-folder <folderId> | --to-root)`
- `convoy artifacts pin <artifactId>`, `convoy artifacts unpin <artifactId>`
- `convoy artifacts versions <artifactId>`, `convoy artifacts restore <artifactId> --version <versionId>`
- `convoy artifacts delete <artifactIds...>`
- `convoy artifacts folders list [--parent <folderId> | --search <text>]`
- `convoy artifacts folders create --name <name> [--parent <folderId>] [--color <hex>] [--private]`
- `convoy artifacts folders update <folderId> [--name <name>] [--color <hex> | --clear-color]`
- `convoy artifacts folders move <folderIds...> (--to-folder <folderId> | --to-root)`
- `convoy artifacts folders delete <folderIds...>`
- `convoy artifacts threads <artifactId>`
- `convoy artifacts upload-image <taskId|ref> <file>`
- `convoy tasks artifacts ...` is an alias that hands its arguments to
  `convoy artifacts` ([project artifacts](project-artifacts.md#cli)).
- `convoy tasks create ...`
- `convoy tasks update <taskId> ...`
- `convoy tasks move <taskId> ...`
- `convoy tasks move-to-list <taskId|ref...> --list <list>`
- `convoy tasks import-issue <owner/repo#n> [--list <list>]`
- `convoy tasks link-issue <task> <owner/repo#n>`
- `convoy issues link-pr <owner/repo#n> <pr>`
- `convoy tasks recurrence set|pause|resume|run|remove <taskId|ref> ...`
- `convoy tasks occurrences <taskId|ref> [--limit <n>]`
- `convoy tasks comments add <taskId|ref> ...`
- `convoy tasks delete <taskId> ...`
- `convoy threads list [<containerId>]`
- `convoy threads get <threadId>`
- `convoy threads messages <threadId>`
- `convoy threads create ...`
- `convoy threads send <threadId> [content] [--at <time> | --in <duration>] [--cli-model <model>] [--cli-effort <effort>] [--cli-mode <mode>] [--source-thread <threadId>]`
- `convoy threads scheduled <threadId>`
- `convoy threads unschedule <scheduledMessageId>`
- `convoy threads attach <threadId> [file...] --message-id <id> --session-id <id> [--reuse <ref> ...] [--inline] [--caption <text> ...] [--check <key> ...]`
- `convoy threads rename <threadId> <title>`
- `convoy threads attach-task <threadId> <task>`
- `convoy threads attach-pr <threadId> <pullRequest>`
- `convoy threads create-pr <threadId> --title <text> [--body <text> | --body-file <path>] [--base <branch>] [--draft]`
- `convoy threads watch-pr <threadId> [<pullRequest>]`
- `convoy threads unwatch-pr <threadId>`
- `convoy threads subscribe <threadId> [--events <list>]`
- `convoy threads unsubscribe <threadId>`
- `convoy threads answer <threadId> --request <requestId> --answer <text> ...`
- `convoy threads submit-guide <threadId> <file|->` or `--failed --note <why>`
- `convoy threads read-guide <threadId> [--base]`
- `convoy threads checks <threadId>`
- `convoy threads move-worktree <threadId> <path>`
- `convoy profiles list`
- `convoy profiles rename <profileId> <name>`
- `convoy environment list`

This feature intentionally does **not** add `convoy mcp ...` command surface.

## Architecture

- One-shot commands call public Convex APIs directly via generated `api.*` refs and API key auth.
- No JSON-RPC MCP transport is used by these commands.
- Commands are fail-fast and non-interactive.
- An argument that takes only a document ID rejects hyphenated input (a ref)
  locally. Convex IDs never contain a hyphen, and production would redact the
  validator error to a bare "Server Error" (OS-2267).

## Output Modes

All one-shot commands support:

- `--output <text|json>`
- `--json` as alias for `--output json`

Exception: `tasks attachments download` uses `--output <path>` for the local
download destination to match file-download CLI convention. It still supports
`--json` for JSON output.

Defaults:

- Default mode is `text`.
- `json` mode emits JSON payload only (no extra prose).

Paginated one-shot commands standardize on:

- `--limit <n>`
- `--cursor <cursor>`

Cursor pagination is the canonical CLI pagination model. JSON output preserves the raw paginated payload shape from Convex (`page`, `isDone`, `continueCursor`).

## Project/Organization Resolution

For `task-types`, `project-agents`, `worktree-setups`, `lists`, and `tasks` commands that need a project:

1. Use `--project` when provided.
2. Otherwise use resolved profile `project_id`.
3. If neither exists, fail with a setup hint.

`--project` supports:

- Convex project ID
- Project alias

The app calls a project a workspace, so the CLI takes both words (OS-3431):

- `--workspace` is a second name for `--project` on every command, the bare
  form of `artifacts create` included. When both are given, the last one wins.
  A command forwarded to a remote always sends `--project`.
- `convoy workspaces`, `convoy workspace` and `convoy workspace-agents` run
  `convoy projects`, `convoy project` and `convoy project-agents`.
- Where a thread runs, in the path as it is or in a new worktree, is `--run-in
  local|worktree` (`--automation-run-in` on `project-agents`). It was
  `--workspace` before CLI 0.290.0, with no fallback for the old meaning.
- Output, errors and the other flags, such as `--project-name`, say "project".

`--org` supports:

- Convex organization ID
- Organization slug

Rules:

- `--org` requires `--project`.
- Alias matches are case-insensitive.
- If alias matches multiple orgs, command fails and requires `--org`.

`prompts` commands additionally take `--scope project|organization` (default
`project`; same two words the MCP `scope` argument accepts, with no aliases).
Under `--scope organization`, `--org` names the target organization on its own
(no `--project` needed) and is resolved by ID or slug through
`organizations.core.getByRef`, so an organization owning no accessible project
is still a valid target. When `--org` is omitted, the organization of the
resolved project is used. Under project scope `--org` keeps its usual meaning —
it disambiguates `--project` — and passing it alone is an error that points at
`--scope organization`.

Any command that resolves an organization this way fails by naming `--org` when
neither `--org` nor a resolvable project is available. The project-shaped "No
project configured" error is wrong for an organization-scoped call: the flag the
caller is missing is `--org`.

## Command Behavior

### `orgs list`

- Source of truth: `organizations.core.listForUser` — the caller's memberships,
  narrowed by API key scope (unscoped keys see every membership, an org-scoped
  key sees only that organization).
- `projects.listAccessible` supplies the project counts only, so an
  organization with no accessible project is still listed, with a count of 0.
- Output includes organization id, slug, name, and accessible project count.

### `projects list`

- Source of truth: `projects.listAccessible`.
- `--org` filters by org ID or slug.
- Archived projects are left out. `--archived` lists only the archived ones
  ([project-archive.md](project-archive.md)).

### `projects archive` / `projects unarchive`

- `convoy projects archive <project>` and `convoy projects unarchive <project>`
  call `projects.core.setArchived`. `<project>` is an ID or alias; `--org`
  picks one when the alias exists in several organizations.
- `projects unarchive` then calls `projects.core.hasPausedRecurringTasks`. When
  it is true, the text output adds "Its Recurring tasks stay paused. Resume
  them one by one with convoy tasks recurrence resume." and `--json` has
  `hasPausedRecurringTasks`. When the query fails, as on an older server that
  lacks it, the line is skipped and the key is left out.
- Rules: [project-archive.md](project-archive.md).

### `projects auto-archive`

- `convoy projects auto-archive <project>` prints how long closed tasks wait
  before they are archived, from `projects.core.getById`.
- `--after <days|never>` sets it through `projects.core.update`. The CLI rejects
  anything but `never` or a whole number of 1 or more before it calls the server.
- Rules: [task-auto-archive.md](task-auto-archive.md).

### `task-types list`

- Calls `api.tasks.core.listTypes` after resolving the project.
- Returns the canonical built-in task-type summaries available to the project.
- Text output prints the stable key, display name, icon key, and color.
- JSON output returns the task-type summary array unchanged.
- Inaccessible projects return an empty catalog through the same fail-soft query
  contract used by other task reads.

### `project-agents list`

- Calls `api.agents.projectAgents.listByProject` after resolving the project.
- Text output prints the name, ID, category, color, and automation state.
- JSON output returns the public Project-agent rows unchanged.

### `project-agents create`

- Calls `api.agents.projectAgents.create`.
- Requires `--name` and `--color`.
- Supports optional `--description`, `--prompt`, and `--category`.
- Assignment automation is configured as a whole value with
  `--automation enabled|disabled` plus optional prompt, CLI type/model/effort,
  mode, and `--automation-run-in local|worktree`.
- Text output prints the created Project-agent ID; JSON output is
  `{ projectAgentId }`.

### `project-agents update`

- Calls `api.agents.projectAgents.update` with only provided fields.
- Supports updating name, appearance color, description, prompt, and category.
- Explicit clear flags send `null` for nullable text fields and automation.
- Automation updates replace the whole automation configuration, matching the
  MCP contract; automation detail flags require `--automation`.
- Empty updates and conflicting set/clear flags fail before the mutation.

### `worktree-setups list | get | set | delete`

Spec: [cli-worktrees.md](cli-worktrees.md#worktree-setup-scripts). No MCP
tool: an agent that needs these has a shell.

- `[repo]` is an `owner/repo` key or a remote URL; the CLI lowercases it and
  rejects anything that is not `owner/repo` (`isRepoKey`) before calling the
  server, with an error that names `[repo]`. Without it the
  command takes the `origin` remote of the current directory through
  `toRepoKey` (`apps/cli/src/commands/worktree-setups/normalize.ts`, a copy of the server's;
  `normalize.test.ts` runs both on the same cases). No origin, or an origin
  with no key, fails with an error that names `[repo]`.
- `list` calls `api.cli.worktreeSetups.list`. Text output prints repo key,
  `r<revision>`, last editor, date, and the caller's approval; registered
  repos without a script print "no script". JSON returns the rows unchanged.
- `get` reads the same list and prints only the script on stdout, so it can
  be redirected into a file. A repo without a script fails. JSON output is the
  row's setup plus `repoKey`.
- `set` calls `api.cli.worktreeSetups.save`. It needs exactly one of `--file`
  and `--script` (`resolveRequiredStringInput`). Text output prints the repo
  key, the revision, the settings URL, and "Approve it in the web before it
  runs. New worktrees for this repo fail for everyone until they approve it."
  When the text did not change it prints "No change … (revision N)" only.
  JSON output is `{ repoKey, setupId, revision, changed, settingsUrl }`.
- `delete` calls `api.cli.worktreeSetups.remove` with the project and repo
  key, without a confirmation prompt, like `skills remove`. JSON output is
  `{ repoKey, deleted: true }`.

### `prompts list`

- Calls `api.slashCommands.core.listByProject` or
  `api.slashCommands.core.listByOrganization` depending on the resolved scope.
- Text output prints the scope, `/key`, description, and ID.
- JSON output returns the prompt rows unchanged.

### `prompts create`

- Calls `api.slashCommands.core.createInProject` or
  `api.slashCommands.core.createInOrganization` depending on the resolved scope.
- Requires `--key` and `--content`.
- Supports optional `--description`, `--category`, `--auto-expand`, and
  `--auto-submit`.
- Text output prints the created prompt ID; JSON output is `{ promptId }`.

### `prompts update`

- Calls `api.slashCommands.core.update` with only provided fields.
- Takes a prompt ID argument and no scope flags: scope and permissions come from
  the stored prompt.
- Supports updating key, content, description, category, auto-expand, and
  auto-submit; `--clear-description` and `--clear-category` send `null`.
- Empty updates and conflicting set/clear flags fail before the mutation.

### `skills list`

- Calls `api.skills.core.listByOrganization`. Skills are organization-scoped in
  this release, so there is no `--scope` flag: `--org` names the organization on
  its own, and is otherwise the resolved project's organization
  (`docs/specs/skills.md`). With neither available the error names `--org`.
- Text output prints `v{version}`, `/{name}`, description, category, and ID.
- JSON output returns the Skill rows unchanged.

### `skills show`

- Calls `api.skills.core.get` with a Skill ID and fails when it resolves to
  nothing.
- Text output prints the columns, then `SKILL.md`, then the other files' paths.
- JSON output returns the whole bundle, file content included.

### `skills create`

- Calls `api.skills.core.createInOrganization`.
- Requires `--name` and `--content` or `--content-file` (mutually exclusive);
  `SKILL.md` is sent verbatim, so the content is neither trimmed nor parsed.
- Supports optional `--description`, `--category`, and `--org`.
- Text output prints the created Skill ID; JSON output is `{ skillId }`.

### `skills update`

- Calls `api.skills.core.update` with only provided fields.
- Takes a Skill ID argument and no `--org`: scope and permissions come from the
  stored Skill.
- Supports `--name`, `--content` / `--content-file`, `--description`,
  `--category`, `--clear-description`, and `--clear-category`.
- Empty updates and conflicting set/clear flags fail before the mutation.

### `skills remove`

- Calls `api.skills.core.deleteSkill` with a Skill ID (a soft delete).

### `lists list`

- Calls `api.tasks.lists.list`.
- Uses cursor pagination:
  - `--limit <n>` default `20`, max `50`
  - `--cursor <cursor>` for follow-up pages
- Supports:
  - `--archived`
  - `--query <query>` for List name/ref search
- Text output includes List ref, name, raw ID, archived state, and which default
  the List holds.
- The first page of active Lists starts with Backlog, read from
  `api.projects.core.getById`.
- JSON output preserves the raw paginated payload shape and adds `backlog` on
  that first page.

### `lists create`

- Calls `api.tasks.lists.create`.
- `--name <name>` required; `--ref <ref>` and `--color <hex>` optional
  (ref is derived from the name when omitted; color must be from the List
  palette, validated server-side).
- Text output prints the created List name and ID; JSON output is `{ listId }`.

### `lists update <list>`

- Resolves `<list>` (raw List ID or bare List ref) via `api.tasks.lists.resolve`,
  then calls `api.tasks.lists.update`.
- Requires at least one of `--name`, `--ref`, `--color`, `--clear-color`.
- `--color` and `--clear-color` are mutually exclusive; `--clear-color` sends
  `color: null`.
- Only the provided fields are sent; the update mutation treats each of
  `name`/`ref`/`color` as optional and leaves omitted fields unchanged.
- Scoped refs containing `/` fail fast in the CLI; system Lists (`BACKLOG`)
  don't resolve.
- Archive, unarchive and delete are not exposed (OS-896).

### `lists set-default <list>`

- Calls `api.tasks.lists.setDefaults` with `defaultListId` for `--tasks` and
  `defaultViewListId` for `--view`
  ([Default lists](task-lists.md#default-lists)). Needs at least one flag.
- `<list>` resolves like in `lists update`, and `BACKLOG` is accepted.
- JSON output is `{ listId, tasks, view }`.

### `tasks list`

- Calls `tasks.listByProject`.
- Supports `--archived` and a single `--status <status>` filter.
- Supports `--list <list>` where `<list>` is a raw List ID or bare List ref.
- Supports `--include-links`: text output prints each task's external links as
  indented sub-rows. JSON output always carries `externalLinks` regardless of
  the flag (the API payload is unchanged).
- Scoped List refs containing `/` fail fast in the CLI.
- Status values are normalized locally and validated server-side.
- Supports `--recurring`: only Recurring tasks, from every List unless
  `--list` is given ([recurring-tasks.md](recurring-tasks.md#cli)).
- A Recurring task's text row ends with
  `[recurring: every 1w on mon at 09:00 Europe/Berlin]`, plus `, paused` when
  paused. JSON rows carry the task's `recurrence` field. `tasks search` rows
  carry the same field and marker.

### `tasks closed`

- Calls `tasks.core.listClosed`: newest closed first, all Lists, archived
  tasks and subtasks included.
- `--status Done|Canceled` (default `Done`), `--limit <n>` (1–200, default 50),
  `--since <date>` (inclusive) and `--until <date>` (exclusive), both ISO-8601.
- Unparseable dates fail locally; status and limit are validated server-side.
- Text rows start with the UTC closed date. Full rules:
  [task-closed-at.md](task-closed-at.md).

### `tasks search`

- Calls `tasks.searchByProject`.
- Uses cursor pagination:
  - `--limit <n>` default `20`, max `50`
  - `--cursor <cursor>` for follow-up pages
- Supports:
  - `--archive-mode active|archived`
  - `--status <status>`
  - `--assignee-id <userId>`
  - `--unassigned`
  - `--list <list>` where `<list>` is a raw List ID or bare List ref
- Text output prints a next-page hint when `continueCursor` is present.
- Next-page hints preserve `--list`. Pagination currently applies to `tasks search`;
  future paginated task commands must preserve `--list` as well.
- Scoped List refs containing `/` fail fast in the CLI.
- Status values are normalized locally and validated server-side.

### `tasks get`

Accepts a raw task ID, a project-scoped ref such as `OS-2246`, or an
organization-scoped ref. Ref lookup reuses the configured project and the shared
task resolver; `--project` and `--org` select context explicitly. Raw IDs avoid
project discovery. Missing refs fail before fetching dependent task resources.

Default response is a rich composed task payload:

- task core (`tasks.getById`)
- artifacts (`artifacts.artifacts.listTaskArtifactsByTask`)
- files (`taskAttachments.listTaskAttachmentsByTask`)
- subtasks (`tasks.listByParent`)

Comments are opt-in:

- `--comments <n>` includes the latest `n` comments from `tasks.comments.listByTask`
- `n` must be an integer from `1` to `50`
- without `--comments`, comments are not fetched and `comments`/`commentsHasMore` are omitted from JSON output

Text output also appends an `Artifacts:` section at the end listing artifact summaries without content.
When `--comments` is provided, text output also appends a `Comments:` section with author, timestamp, and content.
A task with a cover prints `Cover: <file name> (<attachmentId>)`.
Text output includes a `Links: <n>` count line and, when the task has external links, a `Links:` section listing each link as `[kind] label (id) [url]`. JSON output carries `externalLinks` on the task core.

Text output includes a `Runs: <n>` count line and, when the task has CLI thread
work, a `Runs:` section listing each run as
`[status] title (threadId) cliType userName [via agentName]`, newest activity
first. This reads the `agentThreadWork` rows `getById` attaches (OS-1094, OS-2579), so it needs
no extra query and — unlike every `cliThreads` list, which is `userId`-scoped —
shows **all** users' runs, which is what makes it the answer to "is someone already
working this ticket?". The `threadId` feeds `threads get` / `threads send`. Two
consequences of reading a denormalized summary: it carries no runtime target (use
`threads get`), and its ordering is `updatedAt`, which is restamped on title and
status changes rather than being true last-activity.

On a Recurring task, `tasks get` also calls `tasks.recurrences.core.get`. Text
output adds `Repeat: <rule>` in `recurrence set` flag terms,
`Create in: <name> (<ref>)` when a List is chosen (with ", archived: occurrences
go to the default List" once it is archived, or `a deleted List: occurrences go
to the default List`), `Next: <ISO time>|paused|stopped`, `Last run:`, and
`Runs on: <profile> · <path>, as <name>` while it starts a thread (" · new
worktree" after the path with that workspace; ": the CLI profile is gone, pass
--profile-id and --path-id" once that profile or path is gone; ": the agent is
gone, set another with `tasks update --delegate-to-agent`" once the delegated
agent is deleted; " · workflow <name>" with a Workflow, and ": the workflow is
gone, pass --workflow or --no-workflow" once it is deleted); JSON output replaces the task's `recurrence`
summary with the full Recurrence, including `nextFireAt`, `actingUser` and the
kept `occurrences`. Plain tasks make no extra query.

### `tasks recurrence set | pause | resume | run | remove`

[recurring-tasks.md](recurring-tasks.md#cli) owns the behavior.

- `set <task> --every <n><h|d|w|mo|y> [--at HH:mm] [--on mon,thu] [--day <1-31>] [--month <1-12>] [--tz <iana>]`
  reads the stored Recurrence first, applies the given flags on top of it, and
  sends the whole rule to `tasks.recurrences.core.set`. A plain task needs
  `--every`; its other flags default to the web popup's rule (Monday, 09:00,
  day 1, January) and `--tz` to the machine's timezone.
- `--list <list>` sends `targetList` (a List ID, bare ref or `BACKLOG`, resolved
  by the server) and `--under-task` sends `targetList: null`. Both at once fail
  with "Use --list or --under-task, not both." Without either, the stored choice
  stays.
- `--date-prefix` and `--no-date-prefix` send `datePrefix`: whether an
  Occurrence's name starts with its slot time. Without either, the stored
  choice stays; a new Recurrence has it on.
- `--background` and `--no-background` send `backgroundThread`: whether each
  Occurrence's thread is a background thread. Without either, the stored
  choice stays; a new Recurrence has it off.
- `--start-thread` and `--no-start-thread` send `startThread`. `--prompt
  <text>`, `--profile-id`, `--path-id`, `--run-in local|worktree`,
  `--cli-type`, `--cli-model`, `--cli-effort` and `--cli-mode` send `thread`: the given flags over the
  stored composer, with the prompt wrapped as `{ displayContent }`. A new
  `--cli-type` drops the stored model, effort and mode. Without a stored
  profile, any of these flags needs `--profile-id` and `--path-id` ("--profile-id
  and --path-id are required when no CLI profile is stored."). The flags are
  named as in `threads create`; `--profile` is the global profile-key option.
  The server takes only the caller's own profile, so passing `thread` makes the
  caller the Acting user.
- `--workflow <id|name>` sends `thread.workflowId`, and `--no-workflow` drops it,
  in the same patch. The ID or name is matched, a name without case, against
  `workflows.core.listByProject` for the task's project (read with
  `tasks.core.getById`), which costs two more queries; a name two Workflows share fails with "Several workflows are
  named "<name>". Pass its ID", and no match with "Workflow "<name>" not
  found".
- Flags are parsed locally (`--every` format, `HH:mm`, weekday names, ranges);
  the server validates the rule and the timezone.
- `pause` and `resume` call `set` with only `paused`; on a plain task they fail
  with "This task does not repeat".
- `remove` calls `tasks.recurrences.core.remove`; it succeeds on a plain task.
- `set`, `pause` and `resume` re-read the Recurrence and print `Repeat:`,
  `Create in:` (only when a List is chosen), `Next:` and `Runs on:` (only
  while it starts a thread) lines. JSON output is `{ taskId, recurrence }`; `remove` prints
  `recurrence: null`.
- `run` is Run now: it calls `tasks.recurrences.core.runNow` with the
  attribution token and prints `✓ Created <ref> (<id>)`. JSON output is
  `{ taskId, occurrenceId, refId }`. When the Acting user is gone the mutation
  returns `{ ok: false, message }` and the command fails with that message,
  "Alice is no longer in this workspace", or "The CLI profile is gone. Pick one
  in Repeat" when the switch is on and its CLI profile or path is gone.
- The others send no attribution token: they create no task and write no
  activity entry.

### `tasks occurrences`

`occurrences <task> [--limit <n>]` reads `tasks.recurrences.core.get` once and
prints the kept Occurrences, newest first: ref, status, slot time in ISO, name
and id, then `thread: <status>` for one the Recurrence started a thread on.
JSON output is `{ taskId, occurrences }`, each with `_id`, `clientId`,
`refId`, `name`, `status`, `slotAt` and, with a thread, `threadStatus`. Archived Occurrences are not listed. On a plain task it fails with "This task
does not repeat". `--limit` takes a whole number from 1.

### `tasks links upsert`

- Calls `api.tasks.core.updateExternalLink` with `op: "upsert"`.
- Usage: `convoy tasks links upsert <taskId> --id <id> --kind <kind> [fields]`.
- `--id` is required; deterministic IDs make repeated upserts idempotent.
- `--kind` must be one of `commit|branch|pull_request|url`.
- Per-kind required flags, validated client-side with clear errors:
  - `commit` → `--sha`
  - `branch` → `--name`
  - `pull_request` / `url` → `--link-url`
- Optional flags: `--title`, `--repo`, `--branch`, `--identifier`, `--link-url`.
- The link URL flag is `--link-url` (not `--url`) because `--url` is the global
  Convex backend URL override.
- Output prints the upserted link line and the task's total link count; JSON
  output is the mutation result (`{ taskId, externalLinks }`).
- Content rules (sha/url format, lengths, 20-link cap) are validated
  server-side; see `docs/specs/task-external-links.md`.

### `tasks links delete`

- Calls `api.tasks.core.updateExternalLink` with `op: "delete"`.
- Usage: `convoy tasks links delete <taskId> --id <id>`.
- Idempotent: deleting a missing link ID succeeds.

### `tasks refs`

- Calls `tasks.getByRefs` with resolved project.
- Preserves input order.
- Enriches matched tasks with the same resource set as `tasks get`.
- Text output keeps the compact `Matches`/`Missing` summary and then appends per-task artifact detail sections for matched tasks.
- Supports `--comments <n>` with the same opt-in comment behavior as `tasks get`.

### `tasks attach`

- Calls `tasks.attachments.generateTaskAttachmentUploadUrl`, uploads each local
  file to the signed Convex storage URL, then calls
  `tasks.attachments.saveTaskAttachment`.
- Usage: `convoy tasks attach <taskId> <file...> [--cover]`.
- `--cover` also makes the image the task's cover ([task-covers.md](task-covers.md)).
  It takes exactly one file, and rejects more or a non-image before uploading.
- `<taskId>` accepts a raw task ID, a bare task ref resolved against the current
  project, or a scoped ref like `org-slug/ABC-5`.
- Supports multiple files and uploads them sequentially.
- Multi-file upload is best-effort: if one file fails, later files are still
  attempted. Output is printed with both `attachments` and `failures`; the
  process exits nonzero when any file fails.
- Shows a spinner per file while upload/save is in progress.
- Content type is inferred from common file extensions and defaults to
  `application/octet-stream`. Text and source extensions map to text types so
  the web app can [preview them](task-attachments.md#text-attachment-preview-os-2133),
  and audio extensions map to audio types so it can [play them](task-attachments.md#audio-preview).
- JSON output returns `{ taskId, attachments, failures }`; each uploaded
  attachment includes `attachmentId`, `storageId`, `fileName`, `fileSize`, and
  `contentType`, and each failure includes `file` and `error`.
- The root `tasks` command has a singular `task` alias, so
  `convoy task attach ...` is also valid.

### `tasks attachments list`

- Calls `tasks.attachments.listTaskAttachmentsByTask`.
- Usage: `convoy tasks attachments list <taskId>`.
- `attachments` has a singular `attachment` alias.
- `<taskId>` follows the same ID/ref rules as `tasks attach`.
- Text output prints attachment name, ID, formatted size, content type, and
  upload timestamp. JSON output preserves the API attachment rows including
  signed `url` values.

### `tasks attachments download`

- Calls `tasks.attachments.listTaskAttachmentsByTask`, verifies the attachment
  belongs to the task, then downloads from the signed `url`.
- Usage:
  `convoy tasks attachments download <taskId> <attachmentId> [--output <path>] [--force]`.
- Default output path is the current directory with the attachment's original
  filename reduced to a safe basename (OS-1902): the server-supplied name is
  untrusted, so `../outside.txt`, `/etc/passwd`, `C:\x.txt`, `..\x.txt`, `..`
  and control characters all land in the current directory as a plain file
  name. `toSafeFileName` in `apps/cli/src/lib/file-name.ts` is shared with the
  thread attachment cache.
- `--output <path>` is the local file path for this command and is used as
  given, because the user chose it; use `--json` for machine-readable output.
- An existing file at the target path fails with
  `<path> already exists. Pass --force to overwrite it.` instead of being
  silently replaced. `-f, --force` overwrites, matching `convoy init`.
- JSON output returns `{ taskId, attachmentId, outputPath }`.

### `tasks attachments move`

- Calls `tasks.attachments.listTaskAttachmentsByTask`, verifies the attachment
  belongs to the source task, then calls `tasks.attachments.moveTaskAttachment`.
- Usage:
  `convoy tasks attachments move <taskId> <attachmentId> --to-task <taskId>`.
- Both task arguments accept an ID or a ref, like the other attachment commands.
- `--to-task` is required. The target must be in the same project.
- JSON output returns `{ attachmentId, fileName, fromTaskId, taskId }`.

### `tasks attachments delete`

- Calls `tasks.attachments.listTaskAttachmentsByTask`, verifies the attachment
  belongs to the task, then calls `tasks.attachments.deleteTaskAttachment`.
- Usage:
  `convoy tasks attachments delete <taskId> <attachmentId> [--yes]`.
- Prompts for confirmation by default. `--yes` skips confirmation.
- JSON output returns `{ taskId, attachmentId, deleted }`.

### `artifacts list`

- With a task (`<taskId>` or `--task`), calls `artifacts.artifacts.listTaskArtifactsByTask`.
  The task accepts an ID or ref, resolved like `tasks get` (`--project`, `--org`).
- Without one, reads every page of `artifacts.artifacts.listProjectArtifacts` for the
  project (`--project`, else the configured one): the team's artifacts and your private ones.
  `--private` (`owner: "private"`) or `--team` (`owner: "team"`) narrows it; neither combines with a task.
  `--folder <folderId>` lists only what is directly in that folder; without it every folder is covered.
- Returns artifact summaries only (no content). `--json` includes each `preview` there is; the text output shows names and IDs, and `private` on private ones.
- An empty task value fails instead of listing the project.

### `artifacts get`

- Calls `artifacts.artifacts.getTaskArtifact`.
- Returns the full artifact including markdown content.
- `--version <versionId>` returns that version's name and content instead,
  with a `version` object (JSON) or a `Version:` line (text). A version of
  another artifact fails as not found.

### `artifacts create`

- Calls `artifacts.artifacts.createTaskArtifact`, then refetches via `artifacts.artifacts.getTaskArtifact`.
- The task (`<taskId>` or `--task`) accepts an ID or ref, resolved like `tasks get` (`--project`, `--org`).
- Without a task, `--project` (bare or with an ID or alias) creates a project artifact, Team unless
  `--private`. `--private` or `--team` without a task means `--project`; they conflict with each other.
- `--folder <folderId>` creates it in that folder, in the folder's own project unless `--project` names one. In a private folder it is private, and `--team` fails.
  It fails with a task.
- Neither a task nor `--project` sends no target, and the server applies the agent default
  (docs/specs/project-artifacts.md#agent-defaults): it fails outside a Convoy thread. An empty task value fails.
- Supports `--name`, `--content`, `--content-file`, `--content-type`, `--preview`, and `--run-id`.
  The server rejects `--preview` for Markdown.
- `--content` and `--content-file` are mutually exclusive.

### `artifacts update`

- Calls `artifacts.artifacts.updateTaskArtifact`, then refetches via `artifacts.artifacts.getTaskArtifact`.
- Supports `--name`, `--content`, `--content-file`, `--clear-content`, `--preview` (html only), `--private`/`--team` (a project artifact's owner only), `--run-id`, and `--clear-run-id`.
- `--content`, `--content-file`, and `--clear-content` are mutually exclusive.
- `--run-id` and `--clear-run-id` are mutually exclusive.
- Empty updates fail fast.
- `--content` replaces the whole content. A block someone edited since you read the artifact goes back to your copy, so the help points at `replace` for part of it.

### `artifacts move`

- Calls `artifacts.artifacts.moveTaskArtifact` for one ID. Several IDs, up to
  100, go in one `artifacts.batch.move`
  ([project-artifacts.md](project-artifacts.md#several-at-once)): what can't move
  stays, the rest go through, and the command exits 1. Text output prints "Moved
  2 of 3" with each ID and each error, and JSON output is `{ moved, failed }`.
- Usage: `convoy artifacts move <artifactIds...> (--to-task <taskId> | --to-project | --to-folder <folderId> | --to-root)`.
- Exactly one of the four is required.
- `--to-task` accepts a task ID or ref, resolved like `tasks get` (`--project`,
  `--org`). A private project artifact moved into a task becomes Team, and the
  help says so: the CLI has no confirm dialog.
- `--to-project` moves the artifact out of its task into its own project, as a
  Team artifact ([project-artifacts.md](project-artifacts.md#moving)). One
  already in the project stays in its folder.
- `--to-folder` and `--to-root` send `folderId` (null for the root) and change
  only where a project artifact is
  ([project-artifacts.md](project-artifacts.md#moving-within-the-project)),
  except that a private folder also makes it private
  ([rules](project-artifacts.md#private-folders)).
- For one ID, JSON output returns `{ artifactId, taskId }`, with `taskId: null` after a
  move to the project, plus `folderId` for `--to-folder` and `--to-root`.
- Text output names the place: `Task: <id>`, `Folder: <id>`,
  `Location: project root` for `--to-root`, or `Location: project` for
  `--to-project`. It claims no visibility: a project artifact sent there stays
  as it is.

### `artifacts pin` / `artifacts unpin`

- Call `artifacts.artifacts.pinArtifact` / `unpinArtifact`.
- Pin a project's Team artifact to the project sidebar, for everyone in the
  project ([project-artifacts.md](project-artifacts.md#pins)). Both need
  edit access and are idempotent. `pin` fails with the server's message on a
  task artifact, a private one, or a 21st pin; `unpin` on an artifact that
  isn't pinned changes nothing.
- JSON output returns `{ artifactId, pinned }`.

### `artifacts versions` / `artifacts restore`

- `versions` reads every page of `artifacts.artifacts.listArtifactVersions`,
  newest first; the first is the current content
  ([project-artifacts.md](project-artifacts.md#versions)). Text output prints
  each version's ID, time, reason and author, and marks the current one. JSON
  output is the array. No versions fails as not found: the artifact is
  missing, not readable, or hasn't been written since versions shipped.
- `restore --version <versionId>` calls `artifacts.artifacts.restoreArtifactVersion`
  with the thread context, retrying a write conflict like `update`. It needs
  edit access. Restoring a version that holds the current content (the
  current one, or an older match) changes nothing and says so ("Content
  already matches; nothing changed"). JSON output returns
  `{ artifactId, versionId, restored }`; `restored` is false for that no-op.
- MCP has no restore tool ([project-artifacts.md](project-artifacts.md#mcp)).

### `artifacts delete`

- Calls `artifacts.artifacts.deleteTaskArtifact` for one ID, and
  `artifacts.batch.remove` for several, with the same output and exit code as
  `artifacts move`; JSON output is `{ removed, failed }`.

### `artifacts folders`

- `list`, `create`, `update`, `move` and `delete` call `artifacts.artifactFolders.list`,
  `create`, `update`, `move` and `remove` ([project-artifacts.md](project-artifacts.md#folders)).
- `list` and `create` use the project (`--project`, else the configured one);
  `--parent <folderId>` is the folder to look or create in, else the root.
- `list --search <text>` calls `artifacts.artifactFolders.search` instead and prints
  where each folder is. It fails together with `--parent`.
  A missing folder fails with "Folder not found", here and in `artifacts list --folder`.
- `create --private` makes a private folder. `list` text output marks a private
  folder with `private` and ends a colored one's line with its color; `--json`
  has each folder's `visibility` and `color`.
- `update` needs at least one of `--name`, `--color` and `--clear-color`. The
  last two exclude each other; `--clear-color` sends `null`.
- `move` needs exactly one of `--to-folder` and `--to-root`, so a forgotten
  target never means the root.
- JSON output: `list` the folders, `create` and `update` `{ folderId }`,
  `move` `{ folderId, parentId }` (null for the root),
  `delete` `{ folderId, deleted }`.
- `move` and `delete` with several IDs use `artifacts.batch`, like
  `artifacts move`. They take the folders in the order given, so to delete a
  folder and the one it is in, name the inner one first.

### `artifacts threads`

- Calls `cli.threads.lists.listByAttachedArtifact`: your threads about the
  artifact and teammates' shared ones, newest activity first
  ([project-artifacts.md](project-artifacts.md#artifact-sidebar)). Text output
  prints each thread's ID, status, the owner's name on a teammate's thread,
  and title. JSON output is the array. An artifact you can't read lists
  nothing.

### `tasks create`

- Calls `tasks.create` and uses the returned task reference metadata for output.
- Does not refetch the created task only to print its ref.
- JSON output returns a created-task summary, not a full task document. The
  nested `task` object includes `_id`, `projectId`, `organizationId`,
  `projectAlias`, `refNumber`, `refId`, and `name`.
- Defaults:
  - `priority = None`
  - `status = To Do`
  - `tags = []`
- Supports `--task-type-key <key>`.
- Supports `--list <list>` where `<list>` is a raw List ID or bare List ref.
- Scoped List refs containing `/` fail fast in the CLI.
- If creating a subtask with `--parent-id` and no `--list`, backend task creation inherits the parent task's List membership.
- If creating a subtask with both `--parent-id` and `--list`, backend task creation enforces that the requested List matches the parent's List.
- Accepts due date as unix seconds/ms or ISO-8601.
- Status and task type values are validated by the backend/project configuration.
- Supports `--section <section>` (ID or exact name in the task's List), not
  with `--parent-id`; one `tasks.sections.list` call resolves it
  ([task-sections.md](task-sections.md#assigning-a-section)).

### `tasks update`

- Calls `tasks.update`.
- Supports `--task-type-key <key>`.
- `--cover <attachmentId>` sets the [cover](task-covers.md) and `--clear-cover`
  removes it.
- Supports set and clear semantics for nullable fields.
- Conflicting options fail fast (for example set + clear for same field).
- Status and task type values are validated by the backend/project configuration.

### `tasks move`

- Usage: `convoy tasks move <taskId|ref...>` with 1-25 tasks.
- Group options (at most one):
  - `--parent <taskId|REF>`
  - `--top-level`
- Position options (at most one):
  - `--after <taskId|REF>`
  - `--before <taskId|REF>`
  - `--first`
- Section option: `--section <section|none>`. Alone it puts the tasks at the
  section's end; with `--first`, at its top. It rejects every other option
  ([task-sections.md](task-sections.md#assigning-a-section)).
- At least one option is required. `--after` and `--before` reject `--parent`
  and `--top-level`, because the anchor task sets the group.
- Resolves every identifier, then calls `tasks.core.move.toPosition` once.
  Placement rules: [Placing tasks](task-lists.md#placing-tasks-os-3050).
- JSON output is `{ taskIds, parentId }`. Text output adds a `Section:` line
  for `--section`.
- Bare refs resolve in one `getByRefs` call per 25 refs, in the order given.
- Accepts:
  - raw task document IDs
  - bare task refs like `ABC-5`
  - scoped refs like `acme/ABC-5`
- Bare refs resolve through the same project/profile resolution flow as `tasks refs`.
- Scoped refs resolve directly from the accessible project catalog and do not require `--project`.
- External callers do not provide rank. With only `--parent` or `--top-level`,
  the backend appends the tasks to the end of that sibling group.

### `tasks move-to-list`

- Usage: `convoy tasks move-to-list <taskId|ref...> --list <list>`.
- Resolves one project, then resolves 1-25 raw task IDs, bare refs, or scoped
  refs before making one `api.tasks.core.move.toList` mutation call.
- The target accepts a persisted List ID, bare List ref, or `BACKLOG`.
- The server remains canonical for same-project, overlapping-root, hierarchy,
  archive, permission, and List validation.
- Text output names the target List and moved task count; JSON output preserves
  the mutation result (`{ taskIds, list }`).

### `tasks import-issue`

- Usage: `convoy tasks import-issue <owner/repo#n|issue URL> [--list <list>]`.
- One `api.integrations.github.trackedIssues.importAsTasks` action call with the
  issue as `{ owner, name, number }`; the server resolves it among the project's
  connected repositories ([GitHub issues](github-issues.md#import-as-task)).
- Text output names the new task's ref, or the ref of the task that already
  tracks the issue. JSON output is the action result (`{ imported, tracked }`).

### `tasks link-issue`

- Usage: `convoy tasks link-issue <task> <owner/repo#n|issue URL>`.
- Resolves a task ref as the other task commands do, then makes one
  `api.integrations.github.trackedIssues.link` action call with the issue as
  `{ owner, name, number }` ([GitHub issues](github-issues.md#link-existing-task)).
- Text output names the task it linked, or the task that already tracks the
  issue. JSON output is the action result (`{ status, repositoryId, number, taskId, refId }`).
- Exits 1 when another task tracks the issue, since the link asked for wasn't
  made; 0 when it is already on the task named.

### `issues link-pr`

- Usage: `convoy issues link-pr <owner/repo#n|issue URL> <n|'#n'|owner/repo#n|PR URL>`.
  Quote `'#n'`: unquoted, the shell reads it as a comment.
- The PR must be in the issue's repository; the CLI refuses another one before
  any call. Resolves the project, then makes one
  `api.integrations.github.issues.linkPullRequest` action call with the issue as
  `{ owner, name, number }` and `pullRequestNumber`
  ([GitHub issues](github-issues.md#linked-pull-requests)).
- Text output names the PR it linked, or says it was linked already. JSON output
  is the action result (`{ status, pullRequest }`).

### `tasks comments add`

- Usage: `convoy tasks comments add <taskId|ref> --message <markdown>` or
  `--message-file <path>`.
- Exactly one message source is required, and empty/whitespace-only content is
  rejected before the mutation.
- Raw task IDs, bare refs, and scoped refs use the same resolution rules as
  attachment commands.
- Calls `api.tasks.comments.create` and returns `{ taskId, commentId }` in JSON
  mode.
- This command creates ordinary task comments; artifact comments remain under
  `tasks artifacts comments`.

### `tasks delete`

- Calls `tasks.remove`.
- Supports `--cascade delete_all|keep_children`.

### `threads list`

- Reads the same pair as the MCP `list_threads` tool: `api.cli.threads.summaries.listSummaries`
  for the project's threads, `api.cli.threads.summaries.listGroupSummaries` when a
  `<containerId>` positional is given. See [mcp-server.md](mcp-server.md) for the
  summary tier and why the two are separate queries.
- A bare positional, not a flag, because it changes *what* is listed — the same
  reason `tasks get <taskId>` is positional.
- The drill-down resolves **no project**: a container ID is globally unique and the
  query authorizes through the container's own project. It also ignores `--limit`
  and `--cursor` and prints the whole group (capped at 100 rows, one scan), so JSON
  output wraps it in the same `{ page, isDone: true, continueCursor: "" }` envelope
  the flat list returns.
- Supports `--include-done` (default off) and cursor pagination on the flat list.
- `--background` lists background threads (Guide, checks, Automation and Recurring task runs) instead of the
  normal list, which leaves them out (OS-2513, see
  [cli-thread-list.md](cli-thread-list.md#background-threads-view-os-2513)).
- Text output prints one row per unit of work: a thread group shows its child count
  and raw `aggregateStatus`; an ordinary thread shows status, runtime, and target
  profile with online state.

### `threads get`

- Calls `api.cli.threads.summaries.getSummary`; a null is a non-zero exit with
  "Thread not found or not accessible."
- An ordinary thread prints `Model: <model> (effort: <effort>)`, with "machine
  default" for a `null` field (OS-2556).
- A failed thread with a pending continuation prints `Continues by itself: <ISO
  time>`; JSON has `continuesAt` in Unix ms (OS-3486).
- A container prints group metadata — kind, children, group status, origin thread —
  and no runtime target, matching the summary tier's disjoint field sets. Group
  membership is `threads list <containerId>`'s answer, not this command's.

### `threads messages`

- Calls `api.cli.messages.listRecentSummaries`; prints the newest window in
  conversation order (oldest first).
- `--limit` is validated 1–20 in the CLI even though the query clamps the same
  range, so a caller asking for 50 hears the ceiling instead of reading 20 rows as
  the whole thread. Omitted, the query's default of 10 applies.
- Text output prints role, timestamp, status, a `truncated` marker when a cap cut
  rows, and a "from thread" marker for agent-sent messages. A reply's files print
  one per line with their `--reuse` reference (OS-3466).
- A thread group is an error from the query — a group has no transcript.

### `threads create`

- Usage: `convoy threads create --profile-id <id> --path-id <id> --cli-type <type>
  [--cli-model <model>] [--cli-effort <effort>]
  --content <text> [--content-file <path>] [--title <title>] [--task <taskId>]
  [--source <threadId|containerId>] [--attach <file...>]
  [--worktree-branch <branch> [--base-ref <ref>] [--from-origin]] [--subscribe [events]]`.
- Calls `api.cli.threads.core.create`, or `api.cli.threads.groups.addThreadToGroup` when
  `--source` is given. Returns `{ threadId, containerId, cliModel, cliEffort }` in JSON mode;
  `containerId` is absent for a from-scratch create.
- `--source` resolution mirrors the MCP `create_thread` tool exactly — a thread id
  spawns a sibling (which lazily creates a group), a container id resolves to a
  member via `originThreadId` and joins the existing group, and a workflow run is
  rejected. Each of `--profile-id`/`--path-id`/`--cli-type` is `explicit ??
  inherited from the source`, except that `--path-id` is required when
  `--profile-id` names a different machine, since a path id is profile-local. See
  [mcp-server.md](mcp-server.md); `resolveSpawnTarget` in
  `apps/cli/src/commands/threads/spawn-target.ts` mirrors the MCP resolver in
  `apps/web/convex/mcp/lib/threads/resolution.ts` — that one runs in a Convex
  action the CLI package cannot import, so the two must be kept in sync.
- Without `--source` the tuple is required and the project resolves the usual way.
  **With `--source` no project is resolved**: the source thread's own project is
  authoritative, because a group never spans projects. That project is also what
  `--task` resolves against, so a bare ref (`--task 1634`) neither requires a
  configured default nor silently queries a different project. A scoped
  `--task acme/WEB-12` still names its own project, as everywhere else.
- `--cli-type` is validated in the CLI against the same list as `cliTypeValidator`,
  so a typo names the valid runtimes instead of failing inside the mutation.
- `--cli-model` and `--cli-effort` map to `cliModel` / `cliEffort`, the same
  free-form strings MCP `create_thread` takes, on both the plain and `--source`
  paths (OS-2569). Neither is inherited from `--source`; omitted, the thread runs
  on the machine's default. Storage normalizes both per runtime and can drop an
  unsupported value, so after the mutation the command reads `getSummary` and
  prints the stored `Model: <model> (effort: <effort>)`, "machine default" for a
  `null` field. JSON output adds `cliModel` and `cliEffort` (null when unset).
  The thread is already queued when that read runs, so a failed read only warns
  on stderr and prints `Model: unknown` (JSON omits both fields). The thread ID
  still prints and the exit code stays 0, so a retry doesn't spawn a duplicate.
- `--content` and `--content-file` are mutually exclusive, and either may be
  omitted entirely when `--attach` is given — an attachment can carry the message.
  The requirement is that content **or** an attachment is present, matching the
  mutation's own rule; the same is true of `threads send`.
- `--worktree-branch` runs the thread in a new git worktree (OS-2488), sending
  the same `worktree` spec as MCP `create_thread`: `parentPathId` is the
  thread's resolved `pathId`, `--base-ref` maps to `baseRef`, `--from-origin` to
  `startFromOrigin`. The last two are rejected without `--worktree-branch`. The
  server validates the branch and rejects a parent that is itself a worktree, so
  spawning with `--source` from a worktree thread needs the parent repo's
  `--path-id`. To use an existing worktree, pass its `--path-id` instead.
- `--subscribe` subscribes the caller's own thread to the new thread's status
  changes (OS-3031): every event without a value, or a comma-separated list of
  `finished`, `failed`, `stopped`, `question`; an unknown name fails before any call. It is
  sent as `subscribe` on either create path. The server names the subscriber
  from `CONVOY_THREAD_CONTEXT`, not `--source`, and refuses a create without
  one. Text output adds `Subscribed: <events>`, JSON adds `subscribed`. Rules:
  [thread-subscriptions.md](thread-subscriptions.md#subscribing).

### `threads send`

- Usage: `convoy threads send <threadId> [content] [--content-file <path>]
  [--attach <file...>]`. Calls `api.cli.messages.send` and returns
  `{ threadId, messageId }` in JSON mode.
- Queues a user message for the target's next run; it does not resume a paused
  agent. A thread group is rejected by the mutation — a group has no transcript.
- Reads `api.cli.threads.summaries.getSummary` first for the thread's `projectId`, which the
  upload mutations authorize on. The resolved `--project` is deliberately not used:
  a thread outside the configured default would otherwise fail, or attach against
  the wrong project.
- `--at <time>` or `--in <duration>` schedules the message instead
  (`api.cli.scheduledMessages.schedule`, no thread lookup), and
  `threads scheduled` / `threads unschedule` list and delete scheduled messages.
  Contract: [scheduled-thread-messages.md](scheduled-thread-messages.md#cli).
- `--cli-model`, `--cli-effort` and `--cli-mode` (OS-2964) map to `cliModel`,
  `cliEffort` and `cliMode` on `send`, with the rules of MCP
  [`send_thread_message`](mcp-server.md#send_thread_message): the selection
  applies from this message on, omitted fields inherit the thread's last-used
  ones, and effort moves with the model. Values are trimmed and sent with
  `strictSelection: true`, so `send` rejects one the runtime would drop. They
  are rejected with `--at`/`--in`. Output is unchanged.
- `--source-thread <threadId>` (OS-3292) is sent as `sentBy: { kind: "thread",
  threadId }` on `send` and `schedule`, so the recipient shows the sending
  thread. The server checks it as it does MCP's `sourceThreadId`: the caller's
  own thread, in the same project, and only a scheduled message may name its
  target. Without it the message shows as the user's own.

### `threads attach`

- Usage: `convoy threads attach <threadId> <file...> --message-id <messageId>
  --session-id <sessionId>`. Attaches files to the running agent's own reply
  (OS-2091). Returns `{ threadId, messageId, storageIds, files }` in JSON mode;
  `files` has each file's `fileName` and `ref`, which the text output prints too.
- The agent does not look the IDs up: each run's prompt names the exact command
  (see [cli-thread-agents.md](cli-thread-agents.md#reply-attachment-delivery-os-2091)).
- Same thread-project lookup and upload steps as `threads send`, then one
  `api.cli.messages.attachToResponse` call for the whole batch. The mutation
  rejects a reply whose run has ended or been replaced. Contract:
  [cli-message-attachments.md](cli-message-attachments.md#agent-reply-attachments-os-2091).
- Do not rerun the whole command after an ambiguous failure: repeating the
  mutation with the same storage IDs is a no-op, but rerunning uploads new blobs.
- `--reuse <ref>` (OS-3466) attaches a file an agent reply already holds, with no
  upload. Repeat it per file, with or without local files. Reused files come after
  the local ones, also for `--caption`. More than 10 files in total fails before
  anything uploads. `--inline` checks only local files up front; the server
  rejects a reused file that isn't html. Rules:
  [Reusing a reply file](cli-message-attachments.md#reusing-a-reply-file-os-3466).
- `--inline` (OS-2220) marks every file in the call `display: "inline"`, so the
  reply shows it expanded. Any file whose inferred type isn't `text/html` fails
  the command before anything uploads (`--inline works only on .html files: …`).
  See [Inline HTML](cli-message-attachments.md#inline-html-os-2220).
- `--caption <text>` (OS-2587) captions a file in the lightbox; repeat it once
  per file, in file order. Rules:
  [Captions](cli-message-attachments.md#captions-os-2587).
- `--check <key>` (OS-2291) with exactly one of `--passed`, `--warning`,
  `--failed`, `--not-performed` also reports a Check result; `--note` and
  `--label` go with it. Files become optional. These fail before anything
  uploads: a status, `--note` or `--label` without `--check`; `--check` with
  zero or several statuses; any status but `--passed` without `--note`; no files,
  no `--reuse` and no `--check`. Rules: [task-checks.md](task-checks.md#reporting-agent-side).

### `threads checks`

`convoy threads checks <threadId> [--json]` (OS-2291) checks the thread with
`getSummary`, then reads `api.checks.checklists.getForThread`, and prints each
derived row's key, label, instruction, current status, and note. A thread with
no task lists its own Checks (OS-2293). JSON is `{ taskId, checks: [{ key,
label, instruction, added, status, note? }] }`, with `taskId: null` for a thread
with no task.

### `--attach` on the write commands

- Applies to `threads create`, `threads send`, and the files of `threads attach`.
- Up to 10 files per message, matching `MAX_MESSAGE_ATTACHMENTS`. Content type is
  inferred from the file extension by `apps/cli/src/lib/content-type.ts`, shared
  with `tasks attach`.
- Each file is capped at 50 MB, mirroring the server's `MAX_ATTACHMENT_SIZE`.
  Checked against `stat` **before** the file is read, so an oversized file is
  rejected rather than buffered into memory. `tasks attach` runs the same check.
  The server enforces the cap at registration
  ([task-attachments.md](task-attachments.md#size-limit-os-1676)), so this check
  only avoids wasted work.
- Three steps per file, in order: `generateMessageAttachmentUploadUrl`, a direct
  `POST` of the bytes to the signed URL, then `registerPendingUploadedAttachment`.
  The metadata is passed inline to `create`/`send` — thread attachments have no
  `saveTaskAttachment` equivalent, which is why `uploadTaskAttachmentFile` is not
  reused.
- **Registration is never skipped on the reasoning that a send follows
  immediately, and `deletePendingUploadedAttachment` runs in a `finally`.** There
  is no cron sweep for pending uploads — cleanup is explicit-only — so a command
  that uploads and then fails at the send would leak the blob with nothing to
  reclaim it. Discarding after a *successful* send is a no-op on storage: the
  mutation deletes bytes only when no message references them. See
  [cli-message-attachments.md](cli-message-attachments.md).
- **Cleanup never changes the command's outcome.** Every blob is attempted even
  when one discard fails, and a discard failure prints a warning instead of
  throwing. Rethrowing from the `finally` would convert a committed send into a
  reported failure, dropping the message ID and inviting a retry that queues a
  duplicate message.
- A failed upload aborts the command; unlike `tasks attach`, there is no
  partial-success payload, because the attachments are one message's.

### `profiles list`

- Calls `api.cli.profiles.listByProject` and is its own top-level namespace, not a
  `paths` or `config` subcommand: those are local-config readers, while this
  returns what only the server knows (`isOnline`, `availableClis`, `appVersion`).
  It parallels the MCP `list_cli_profiles` tool.
- Text output prints each profile's online state, hostname, CLI version, available
  runtimes, and its working paths with path IDs — the two halves of a spawn target.
- `availableClis` entries are objects (`availableCliValidator`), printed as
  `type version`, the same pair the web hover card shows. `hostname` is optional
  and falls back to `Unknown`, as it does in the web UI.

### `profiles rename <profileId> <name>`

Calls `api.cli.profiles.rename`, the mutation behind Rename on the web. The
caller must own the profile and the key's scope must cover its project. An empty
name is refused; only the web resets a name to the hostname. There is no MCP
tool: an agent has no reason to rename its user's machine. OS-3158, CLI 0.264.0.

### `environment list`

- Calls `api.cli.environmentLoad.listByProject`: the caller's user environments
  and the team environments connected to the project, with level, running and
  queued threads, CPU and memory. See [environment load](cli-environment-load.md).
- The only `convoy environment` subcommand that reads the server instead of a
  managed container, so it takes no `--env` and runs on Windows too.
- JSON adds the raw totals and `sampledAt`.

## Error Semantics

- Missing credentials/configuration: non-zero exit with setup hint.
- Invalid option values: non-zero exit with valid value guidance.
- Inaccessible/missing resources: non-zero exit with concise message.
- A backend rejection prints the error's own wording, never Convex's transport
  frame (`[CONVEX Q(path)] ... Called by client`). `toUserFacingError`
  (`apps/cli/src/lib/convex-error.ts`) reads a `ConvexError`'s clean `data`
  payload, mirroring `getErrorMessage` in `apps/web/lib/errors.ts`.
- When a paginated command was given `--cursor` and the backend rejects the
  query, the message names the cursor as the likely cause. Convex's `.paginate()`
  raises an undeserializable cursor as a plain `Error` whose text production
  redacts to "Server Error", so the hint keys off `--cursor` being present rather
  than on the message or on Convex's cursor encoding.
- A closed stdout pipe (`| head`, `| jq`) exits quietly instead of raising an
  unhandled `EPIPE` — guarded once in `apps/cli/bin/convoy.ts`.

## Compatibility

- Existing long-running commands (`connect`, `setup`, etc.) are unchanged.
- Existing `projects list` remains available; filtering is expanded to support org slug in addition to org ID.

### `threads done`

`convoy threads done <threadId> [--json]` calls `api.cli.threads.core.markDone`.
JSON output is `{ threadId }`; text output confirms success. It requires no
project lookup. Running targets or containers with running children are rejected
before any writes. Errors return a nonzero exit without a success message.
See `cli-thread-read-state.md` for ownership, scope, cascade and activity rules.

### `threads rename`

`convoy threads rename <threadId> <title> [--json]` calls
`api.cli.threads.core.updateTitle`, the mutation behind renaming on the web
(OS-3414, CLI 0.287.0). The rules are the same: only the owner can rename, they
need `CLI_THREAD` in the project, the key's scope must cover the project, and
`normalizeChatTitle` trims the title and refuses an empty one or one over 120
characters. A thread can be renamed while it runs, so an agent can rename its
own. A rename doesn't count as thread activity. A container's thread ID renames
the group or workflow run, not its members. For a workflow run that is
`containerThreadId`, which `workflows start` prints as `Thread`; the run ID is
refused. The command requires no project lookup.
JSON output is `{ threadId }`; text output prints `✓ Thread renamed`. Errors
exit nonzero without a success message.

Agents rename a thread only when the user asks; the Convoy skill says so. There
is no MCP tool: an agent running in a thread has a shell, and an MCP client
without one has no thread of its own to rename. A team environment's agent
can't rename: `updateTitle` doesn't opt in to
[its credential](cli-team-environments.md#agent-access-to-convoy). The skill
says so.

### `threads create-pr`

`convoy threads create-pr <threadId> --title <text> [--body <text> |
--body-file <path>] [--base <branch>] [--draft] [--json]` reads the current
branch and `origin` in the working directory, then calls `api.integrations.github.pullRequestCreation.create`.
It refuses before any call on a detached HEAD, an `origin` off github.com
(naming only its host, since a remote URL can hold a token), a push URL for
another repository than the fetch URL, or both body options, and warns on stderr when `origin/<branch>` lacks local commits.
Prints `✓ Opened owner/repo#N: <head> into <base>` and the PR's Convoy link.
Rules: [github-integration.md → Creating a PR from
Convoy](github-integration.md#creating-a-pr-from-convoy).

### `threads subscribe`

`convoy threads subscribe <threadId> [--events <list>] [--json]` calls
`api.cli.threads.subscriptions.subscribe` with `CONVOY_THREAD_CONTEXT`, which
names the subscriber. `<threadId>` is a thread the caller started. `--events`
takes `finished`, `failed`, `stopped` and `question`, comma-separated, and
defaults to all. Prints `✓ Subscribed: <events>`; JSON output is
`{ threadId, subscribed }`. Rules:
[thread-subscriptions.md](thread-subscriptions.md#subscribing-later).

### `threads answer`

`convoy threads answer <threadId> --request <requestId> --answer <text> ...
[--json]` calls `api.cli.interactionRequests.answer` with
`CONVOY_THREAD_CONTEXT`, which names the answering thread. `--answer` repeats
once per question, in order. Prints `✓ Answered`; JSON output is
`{ threadId, requestId, answered: true }`. Rules:
[thread-subscriptions.md](thread-subscriptions.md#answering).

### `threads unsubscribe`

`convoy threads unsubscribe <threadId> [--json]` calls
`api.cli.threads.subscriptions.unsubscribe`. `<threadId>` is the thread
subscribed to. Prints `✓ Unsubscribed`, or `No subscription to stop`; JSON
output is `{ threadId, unsubscribed }`. Rules:
[thread-subscriptions.md](thread-subscriptions.md).

### `threads stop`

`convoy threads stop <threadId> [--source-thread <threadId>] [--json]` calls
`api.cli.threads.runControl.cancelProcessing` with no `expectedRunId`, the
Stop button's whole-thread stop (OS-2875). `--source-thread` is sent as
`stoppedBy: { kind: "thread", threadId }`. JSON output is `{ threadId }`; text
output prints `✓ Stop requested` (an idle thread is a no-op, so it does not claim a stop). It requires no project lookup. Errors
(container, not the owner, outside the key's scope) exit nonzero without a
success message. Rules: `cli-thread-cancel-processing.md` → Stopping from the
CLI and MCP.

### `threads attach-task`

`convoy threads attach-task <threadId> <task> [--json]` attaches a task to a
thread started without one (OS-1713), via `api.cli.threads.core.attachTask`.
`<task>` is an ID or ref, resolved in the thread's own project (read through
`getSummary`), never the configured default. An org-scoped ref (`acme/OS-5`) is
rejected before any request. JSON output is
`{ threadId, taskId }`. Errors (already attached to another task, container,
task outside the project) exit nonzero without a success message. Rules:
`cli-thread-task-attachments.md` → Persistence rules.

### `threads attach-pr`

`convoy threads attach-pr <threadId> <pullRequest> [--json]` attaches a GitHub
PR to a thread that has none, via `api.cli.threads.core.attachPullRequest`.
`<pullRequest>` is a github.com PR URL or `owner/repo#number`, passed through;
the server parses it. It prints the PR reader link that the mutation returns,
in the message link format (`cli-thread-message-links.md`). JSON output is
`{ threadId, pullRequest, url }`. Errors
(another PR attached, container, not a PR) exit nonzero without a success
message. Rules: `github-integration.md` → Pull requests in threads.

### `threads watch-pr` and `threads unwatch-pr`

`convoy threads watch-pr <threadId> [<pullRequest>] [--json]` calls the
`api.integrations.github.pullRequestWatches.watch` action, which attaches the
PR when the thread has none and starts the watch. It prints the head, the
failing and running checks, and conflicts; JSON output is the action's result.
`convoy threads unwatch-pr <threadId> [--json]` calls
`api.integrations.github.pullRequestWatches.unwatch`; JSON output is
`{ threadId }`. Rules: `pull-request-watch.md`.

### `threads submit-guide`

`convoy threads submit-guide <threadId> <file|-> [--json]` hands a Guide run's
Guide back, via the action `api.integrations.github.guides.submit`. The file
(or stdin for `-`) is `{ "headSha", "steps" }`; the command checks only that
shape and sends it. Convoy validates the steps against the revision's changed
files and returns every error, which the command prints as a list and exits
nonzero, so the agent can fix and resubmit. JSON output is
`{ status: "accepted", guideId }`. `convoy threads submit-guide <threadId>
--failed --note <why>` takes no file: it sends `failure` and the Guide shows
as Failed with the note. `--failed` without a note, or neither a file nor
`--failed`, fails before calling Convoy. Rules: `github-integration.md` → Guides.

### `threads move-worktree`

`convoy threads move-worktree <threadId> <path> [--json]` points the thread's
next run at a worktree the agent moved its work into. It reads the thread's
checkout with `getSummary`, checks on this machine that `<path>` is a linked
worktree of that checkout's repository on a branch, then calls
`api.cli.worktrees.moveThread`. JSON output is `{ threadId, path, branch }`,
where `path` is the worktree root as Git lists it. Rules: `cli-worktrees.md` →
Agent-driven worktree move.

### `threads read-guide`

`convoy threads read-guide <threadId> [--base]` prints a Guide run's Guide, or
with `--base` its Follow-up base, as JSON `{ guideId, status, headSha, steps }`,
via `api.integrations.github.guides.readForRun`. Steps carry `number` (from 1,
as `unchangedFrom` and `updatedFrom` count) and drop file blob SHAs. When
`--base` finds no base (a plain Guide, or the base was deleted), it prints a
sentence telling the agent to write a plain Guide and exits zero. Rules:
`github-integration.md` → Follow-up guides.

## Project creation onboarding

`setup --create` and `project add --create` support complete non-interactive
creation inputs. See cli-setup-non-interactive.md and cli-project-isolation.md.
`projects list` remains the remote discovery command for recovery; `project list`
reports local registrations and service state.
