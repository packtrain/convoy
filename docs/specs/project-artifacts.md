# Project Artifacts

Artifacts that belong to a project rather than a task: plans, PRDs, runbooks,
release checklists. People and agents create, read, comment on, pin, and version
them. This spec extends [Task Artifacts](task-artifacts.md); rules it
doesn't restate carry over unchanged. Mockup: `/playground/project-artifacts`.

## Vocabulary

Terms to add to `CONTEXT.md`:

- **Project artifact**: an Artifact owned by a project, not a task. A task
  artifact moves to the project and back without changing identity.
- **Private artifact**: a project artifact only its owner and the owner's
  agents can see. The other visibility is **Team** (every project member).
- **Artifact version**: a saved copy of an artifact's name and content that
  can be viewed and restored.
- **Artifact pin**: a team-wide shortcut to an artifact in the project's
  sidebar.

## Data model

### `artifacts`

Artifacts now belong to a project, so OS-2991 replaced `taskArtifacts` with a
new `artifacts` table, and put the body in `artifactContents`. Code names the
table directly: `Doc<"artifacts">`, `Id<"artifacts">`, `v.id("artifacts")`.
Use this only as a one-off:
[Don't rename tables](../guidelines/convex/backend-development.md#dont-rename-tables)
still holds.

The switch takes two commits:

1. The app reads and writes only `artifacts`. `migrations:moveTaskArtifacts`
   copies each `taskArtifacts` row into `artifacts` and `artifactContents`,
   under a new ID, and records it in the old row's `migratedTo`. The body
   comes from the live doc when there is one, since the read copy can trail
   it; the old live doc is deleted and the new artifact starts a fresh one.
   The artifact's comments move to the new ID.
   `migrations:repointCheckResultArtifacts` then points check results at the
   copy. Until then, `artifactComments.artifactId` and
   `checkResults.artifactId` accept either table's ID.
2. The next commit drops `taskArtifacts`, `migratedTo` and the either-table
   IDs, behind an upgrade stop tagged at the first commit.

Each task keeps its artifacts and `artifactCount`. Other references to an old
ID don't move: `?artifact=` links, IDs in thread messages, CLI state. Between
the deploy and the end of the migration, old artifacts don't show.

The Convex modules move from `convex/tasks/` to `convex/artifacts/`, so
function paths change from `tasks/artifacts:*` to `artifacts/artifacts:*`
(likewise `artifactComments` and `artifactSync`), with no aliases. CLI 0.238.2
and older call the old paths, so their artifact commands and `convoy tasks get`
fail until upgraded. MCP tool names stay.

Fields that change from `taskArtifacts`:

- `projectId: Id<"projects">`. Required; set from the task on create.
- `taskId?: Id<"tasks">`. Now optional; absent means a project artifact.
- `visibility?: "private" | "team"`. Only project artifacts carry it, and
  they always store it; task artifacts leave it absent, which means `team`.
  Move to project sets `team`, move to task clears it. List indexes rely on
  this, so they need no `taskId`.
- `content` moves to `artifactContents` (below), so list reads stay small.
- `preview?: string`. Plain text, at most 500 characters, so cards and lists
  render without loading content.
  - **Markdown:** the server derives it from the content on every content save.
    Callers can't set it.
  - **HTML and later types:** the writer supplies it. Agents pass `preview` with
    the content on create and update, and tool descriptions ask them to always
    do so. An update that changes content without a new preview keeps the old
    one.
  - **No UI for editing it.** An HTML upload from the UI has no preview, and
    its card shows only the name and time.
- **Owner** is `createdBy`. An agent's artifact belongs to the person whose CLI
  profile or API key ran the agent, the same as agent attribution
  ([agent-attribution.md](agent-attribution.md)). Ownership does not transfer
  in v1.

Indexes. Each list index exists once per sort key `S`: `updatedAt`,
`createdAt`, `name`.

- `[projectId, visibility, S]`: the team list. "Shared with you" filters it to
  other owners.
- `[projectId, createdBy, visibility, S]`: Private and Shared by you.
- "Owned by anyone" (team plus your private) and "Owned by you" (your team plus
  your private) merge two ranges with `mergedStream`, then paginate.
- `[projectId, taskId, fileName]`: fileName uniqueness. `by_task_and_fileName`
  with `taskId` absent would span every project; it stays until `projectId` is
  required.
- `search_name` on `name`, filter fields `projectId`, `visibility`,
  `createdBy`: name search, one team search plus one private search.
- a task's artifacts: unchanged, `by_task_and_updatedAt`.

The Type filter is a stream filter, not an index field.

### `artifactContents` (new)

`{ artifactId, content }`, one row per artifact, indexed by artifact. Convex
reads whole documents, so content on the artifact row made every list read
pull every body. Only get, download, the editor and its snapshot write touch
this table.

### Pins (fields on `artifacts`)

`pinnedAt?: number` and `pinnedBy?: Id<"users">`, indexed
`[projectId, pinnedAt]` for the sidebar, the same shape as
`taskLists.by_project_and_isPinned_and_rank`. Pins are team-wide in v1.
Per-user pins would add an `artifactPins` table later.

### `artifactVersions` (new)

`{ artifactId, name, content, createdBy, attribution?, reason, createdAt }`,
where `reason` is `"edit" | "agent" | "restore" | "move"`. Indexed by artifact
and `createdAt`.

### `artifactComments` (changed)

`taskId` was only a permission anchor. It is replaced by `projectId`, plus the
artifact's visibility check. Comment rows keep everything else.

## Permissions

- **Team artifacts** use the existing project permissions: `TASK_VIEW` to read
  and comment, `TASK_UPDATE` to create, edit, move, and delete. There are
  no new permission keys.
- **A private artifact** is visible only to its owner, who must also hold
  `TASK_VIEW`. Project and org admins cannot read it. Agents acting as the
  owner have the owner's access. Every other caller gets "not found", never
  "forbidden", so its existence doesn't leak.
- Only the owner changes visibility.
- **Pins** are team-wide. Anyone who can see a Team artifact can pin or
  unpin it. Private artifacts can't be pinned, and Team → Private clears the
  pin.

## Visibility

- New documents from the UI are Team unless the creator picks **Private
  document** from the New button's menu.
- **Task artifacts are always Team**, since the task is shared:
  - moving a task artifact to the project keeps it Team;
  - moving a private artifact into a task makes it Team, and the Move option in
    the dialog says so.
- **Team → Private** keeps comments. Other members lose access, and their
  comments stay stored.
- **Private → Team** makes the artifact and its comments visible to members.
- **Other members' private artifacts never appear** in lists, search, the
  sidebar, `@` mentions, MCP, or the CLI.

## Moving

Drag a task artifact pill onto the Artifacts page, or onto the sidebar's
Artifacts item, to move it to the project: `taskId` is cleared and the task no
longer lists it. Drag a project artifact onto a task's Resources to move it
into the task. A confirm dialog names the direction.

Rules:

- Both ends must be in the same project.
- The existing task-to-task move ([task-artifacts.md](task-artifacts.md#moving-artifacts-between-tasks))
  is unchanged.
- Activity log: `artifact_removed` / `artifact_added` on the task, as today.

## Lifecycle

- Permanently deleting a task deletes the artifacts it owns.
- Deleting an artifact deletes its content, versions, and comments.
- The archived-task read-only rule applies only to task artifacts.
- Deleting a project deletes all of its artifacts.

## Versions

- A save writes a version when the last version is older than 10 minutes or
  had another author. Debounced autosaves inside one editing session collapse
  into one version.
- Every agent write (rewrite or replace edit) first saves the current content
  as a version, then writes, even inside the 10-minute window.
- **Restore** writes the chosen version's content as the new current content
  and records a `restore` version. History is never rewritten.
- The version rail lists author (agent avatar for agent writes), time, and
  reason. Selecting a version shows it read-only, with **Restore this version**
  and **Back to current**.
- v1 keeps every version. Trimming is a follow-up if storage grows.

## Pins

- Pinned artifacts render under the project in the left sidebar, below the
  fixed **Artifacts** item, in pin order. Unpin from the sidebar row or the
  artifact.
- At most 20 pins per project.
- Everyone in the project sees the same pins.

## Artifacts page

Route: `/o/<org>/<alias>/artifacts`, built with `appRoute` (hard rule 17). The
sidebar's **Artifacts** sub-item sits under Threads.

- **Pagination:** the grid and the list load pages as you scroll
  (`usePaginatedQuery`). Sort, owner, type and search run on the server.
- **Toolbar** sits under the page header, aligned with the grid, and uses the
  app's standard controls:
  - search on name, on the left;
  - grid/list toggle, first in the right-hand group: the same ghost icon pair
    as the project header's List/Board switch, remembered in browser-local
    preferences;
  - **Type** dropdown (outline, `settings` size): All types, Markdown, HTML;
  - **owner** dropdown, same style: Owned by anyone, Owned by you, Shared with
    you, Shared by you, Private;
  - **sort** dropdown, same style: Last updated, Date created, Name;
  - **New document** (Team) as an outline button group whose chevron offers
    Private document and Upload .md or .html.
- **Grid cards** (~11rem wide, 11rem tall) show:
  - type icon, plus a lock if private;
  - name, up to two lines;
  - "Updated …";
  - the `preview`, fading out.

  Pin and `...` appear on hover.
- **List rows** show icon, name, lock, pin, and the relative time.
- **The `...` menu:** Send to thread, Pin/Unpin, Copy ID,
  Delete….
- **Opening an artifact** uses the existing full-page route. Its "Back to task"
  button reads "Back to artifacts" for project artifacts.
- **The header** shows the Private/Team menu (owner only), pin,
  version history, comments, Download, and Send to thread.

## Threads

- **`@` in the thread composer** offers artifacts alongside files, in this order:
  1. artifacts the attached task owns;
  2. pinned artifacts;
  3. project artifacts.

  Private artifacts appear only when the sender owns them and the thread runs
  on the sender's CLI profile, since the agent must be able to read them.
- **A mention** is stored as `cliMessages.artifactIds`. Like attached task refs
  ([cli-thread-task-attachments.md](cli-thread-task-attachments.md#cli-prompt-injection)),
  the runtime prompt gets each artifact's name and ID, never its content. The
  agent reads it with `convoy artifacts get <id>`.
- **Send to thread** (artifact menu and header) offers:
  - recent threads that mention the artifact;
  - New thread, seeded with the mention;
  - Search threads….

  It reuses the comments handoff's thread picker
  ([artifact-comments.md](artifact-comments.md#send-open-comments-to-a-thread)),
  minus the task-threads section when there's no task.

## Agent defaults

When `create` gets no explicit target:

1. If the thread has an attached task, the artifact goes on that task.
2. Otherwise it becomes a **Private** project artifact owned by the agent's
   user.

Tool descriptions tell the agent to pass the task when the user mentions one,
and to pass `project` to create a project artifact in a thread that has a task.

## CLI

`convoy artifacts` is the full surface. `convoy tasks artifacts` stays as an
alias for existing scripts.

- `list [--task <ref>] [--private|--team]`
- `get <id> [--version <versionId>]`
- `create [--task <ref> | --project] [--private|--team] --name … (--content … | --content-file …) [--content-type markdown|html] [--preview …]`
- `update <id> [--name …] [--content … | --content-file …] [--preview …] [--private|--team]`
- `--preview` is rejected for Markdown artifacts, whose preview is derived.
- `replace <id> …` (unchanged rules)
- `move <id> (--to-task <ref> | --to-project)`
- `pin <id>`, `unpin <id>`
- `versions <id>`, `restore <id> --version <versionId>`
- `delete <id>`

## MCP

Extend the existing tools instead of adding a parallel set. Each tool costs
agent context, and agents already know these names.

- `create_task_artifact`:
  - `taskId` becomes optional;
  - adds `project: boolean`, `visibility`, and `preview` (non-Markdown only);
  - follows the agent defaults above.
- `list_task_artifacts`: without `taskId` it lists the project artifacts the
  caller can see.
- `get_task_artifact` adds `versionId`.
- `update_task_artifact` adds `visibility` and `preview`.
- `list_task_artifacts` returns `preview` in each summary, so agents can scan
  artifacts without fetching content.
- `move_task_artifact`: `taskId: null` moves to the project.
- New tool: `list_task_artifact_versions { artifactId }`.
- **No MCP tools for pins or restore.** Pinning arranges the sidebar for
  people, and restore is a human decision after reading history. Both stay
  CLI and UI only (hard rule 19 reason).

## Notifications

Comments on project artifacts notify the artifact owner and everyone who
commented in that comment thread, minus the actor. The type is new,
`artifact.commented`, using the same preferences, coalescing, and snapshot
rules as task events ([notifications.md](notifications.md#task-events)). A
recipient who has lost access sees a "No access" row.

## Out of scope (v1)

- Public links, and sharing with a chosen set of users (v2).
- Artifact links: a task listing a project artifact without owning it. An
  optional follow-up; it adds a join table and link chips.
- Per-user pins (a later `artifactPins` table).
- Search over artifact content, and artifacts in the command palette (OS-2858).
- Live co-editing; descriptions come first in OS-2849.
- Folders or nesting.
