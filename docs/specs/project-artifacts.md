# Project Artifacts

Artifacts that belong to a project rather than a task: plans, PRDs, runbooks,
release checklists. People and agents create, read, comment on, pin, link, and
version them. This spec extends [Task Artifacts](task-artifacts.md); rules it
doesn't restate carry over unchanged. Mockup: `/playground/project-artifacts`.

## Vocabulary

Terms to add to `CONTEXT.md`:

- **Project artifact**: an Artifact owned by a project, not a task. A task
  artifact moves to the project and back without changing identity.
- **Artifact link**: a reference from a task to a project artifact. The task
  lists it under Resources, and the artifact stays in the project.
- **Private artifact**: a project artifact only its owner and the owner's
  agents can see. The other visibility is **Team** (every project member).
- **Artifact version**: a saved copy of an artifact's name and content that
  can be viewed and restored.
- **Artifact pin**: one user's shortcut to an artifact in their sidebar.

## Data model

### `taskArtifacts` (extended)

The table keeps its name. Renaming it would touch every reader, and the
CONTEXT term is already "Artifact".

- `projectId: Id<"projects">`. New, backfilled from the owning task. It becomes
  required once the backfill has run on every deployment (narrowing, hard rule 21).
- `taskId?: Id<"tasks">`. Now optional; absent means a project artifact.
- `visibility?: "private" | "team"`. Absent means `team`. Only project
  artifacts may be `private`.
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

Access patterns, each served by an index:

- a project's team artifacts, newest first (`projectId`, `taskId` absent,
  `visibility`, `updatedAt`);
- a user's private artifacts in a project (`projectId`, `createdBy`,
  `visibility`, `updatedAt`);
- a task's artifacts (unchanged, `by_task_and_updatedAt`).

### `artifactTaskLinks` (new)

`{ projectId, artifactId, taskId, createdBy, createdAt }`, unique per
(`artifactId`, `taskId`). Indexed by task (Resources) and by artifact (link
chips, cleanup).

### `artifactPins` (new)

`{ userId, projectId, artifactId, pinnedAt }`, unique per (`userId`,
`artifactId`). Indexed by user and project for the sidebar.

### `artifactVersions` (new)

`{ artifactId, name, content, createdBy, attribution?, reason, createdAt }`,
where `reason` is `"edit" | "agent" | "restore" | "move"`. Indexed by artifact
and `createdAt`.

### `artifactComments` (changed)

`taskId` was only a permission anchor. It is replaced by `projectId`, plus the
artifact's visibility check. Comment rows keep everything else.

## Permissions

- **Team artifacts** use the existing project permissions: `TASK_VIEW` to read
  and comment, `TASK_UPDATE` to create, edit, move, link, and delete. There are
  no new permission keys.
- **A private artifact** is visible only to its owner, who must also hold
  `TASK_VIEW`. Project and org admins cannot read it. Agents acting as the
  owner have the owner's access. Every other caller gets "not found", never
  "forbidden", so its existence doesn't leak.
- Only the owner changes visibility.
- **Pins** are per user. Anyone who can see an artifact can pin it.

## Visibility

- New documents from the UI are Team unless the creator picks **Private
  document** from the New button's menu.
- **Task artifacts are always Team**, since the task is shared:
  - moving a task artifact to the project keeps it Team;
  - moving a private artifact into a task makes it Team, and the Move option in
    the dialog says so.
- **Team → Private** keeps comments and links. Other members lose access,
  their comments stay stored, and their tasks show the link as a locked
  "Private artifact" pill with no name.
- **Private → Team** makes the artifact and its comments visible to members.
- **Linking a private artifact** to a task is allowed. Members who can't see it
  get the locked pill.
- **Other members' private artifacts never appear** in lists, search, the
  sidebar, `@` mentions, MCP, or the CLI.

## Moving and linking

Drag a task artifact pill onto the Artifacts page, or onto the sidebar's
Artifacts item, and a dialog asks:

| Direction | Move | Second option |
|---|---|---|
| Task → project | Clears `taskId`. The task no longer lists it. | **Move & link**: clears `taskId` and adds a link from that task. |
| Project → task | Sets `taskId` and removes that task's link if one exists. | **Link**: adds a link; the artifact stays in the project. |

Rules:

- Links only point at project artifacts. Moving a linked artifact into a task
  removes all its links, and the dialog lists the tasks it will leave.
- Both ends must be in the same project.
- The existing task-to-task move ([task-artifacts.md](task-artifacts.md#moving-artifacts-between-tasks))
  is unchanged.
- `tasks.artifactCount` counts owned artifacts only. Links get their own count
  if the resource indicator needs one.
- Activity log:
  - `artifact_removed` / `artifact_added` on the task, as today;
  - `artifact_linked` / `artifact_unlinked` on the task for links.
- Anyone with `TASK_UPDATE` on the task can unlink, including links to an
  artifact they can't see.

## Lifecycle

- Permanently deleting a task deletes the artifacts it owns and removes its
  links. Linked project artifacts stay.
- Deleting an artifact deletes its links, pins, versions, and comments.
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
- At most 20 pins per user per project.
- A pin to an artifact the user can no longer see is hidden, not deleted, and
  reappears if access returns.

## Artifacts page

Route: `/o/<org>/<alias>/artifacts`, built with `appRoute` (hard rule 17). The
sidebar's **Artifacts** sub-item sits under Threads.

- **Toolbar** sits under the page header, aligned with the grid, and uses the
  app's standard controls:
  - search on name, on the left;
  - grid/list toggle, first in the right-hand group: the same ghost icon pair
    as the project header's List/Board switch, remembered in browser-local
    preferences;
  - **Type** dropdown (outline, `settings` size): All types, Markdown, HTML,
    plus an "Include task artifacts" checkbox;
  - **owner** dropdown, same style: Owned by anyone, Owned by you, Shared with
    you, Shared by you, Private;
  - **sort** dropdown, same style: Last updated, Date created, Name;
  - **New document** (Team) as an outline button group whose chevron offers
    Private document and Upload .md or .html.
- **Grid cards** (~11rem wide, 11rem tall) show:
  - type icon, plus a lock if private;
  - name, up to two lines;
  - "Updated …";
  - the `preview`, fading out;
  - linked-task and comment counts.

  Pin and `...` appear on hover.
- **List rows** show icon, name, lock, pin, task chips, and the relative time.
- **Task chips:** a row or header shows at most two. Past that they collapse
  into one link icon with a count, opening a dropdown of the tasks plus "Link
  to task…". Below the `lg` breakpoint the header always uses the collapsed
  form.
- **The `...` menu:** Send to thread, Link to task…, Pin/Unpin, Copy ID,
  Delete….
- **Opening an artifact** uses the existing full-page route. Its "Back to task"
  button reads "Back to artifacts" for project artifacts.
- **The header** shows linked tasks, the Private/Team menu (owner only), pin,
  version history, comments, Download, and Send to thread.

## Threads

- **`@` in the thread composer** offers artifacts alongside files, in this order:
  1. artifacts the attached task owns or links;
  2. the sender's pins;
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

- `list [--task <ref>] [--private|--team] [--include-tasks]`
- `get <id> [--version <versionId>]`
- `create [--task <ref> | --project] [--private|--team] --name … (--content … | --content-file …) [--content-type markdown|html] [--preview …]`
- `update <id> [--name …] [--content … | --content-file …] [--preview …] [--private|--team]`
- `--preview` is rejected for Markdown artifacts, whose preview is derived.
- `replace <id> …` (unchanged rules)
- `move <id> (--to-task <ref> | --to-project) [--link]`
- `link <id> --task <ref>`, `unlink <id> --task <ref>`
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
- `move_task_artifact`: `taskId: null` moves to the project, and `link: true`
  gives Move & link.
- New tools:
  - `link_task_artifact { artifactId, taskId, unlink? }`;
  - `list_task_artifact_versions { artifactId }`.
- **No MCP tools for pins or restore.** Pinning is a personal sidebar
  preference, and restore is a human decision after reading history. Both stay
  CLI and UI only (hard rule 19 reason).

## Notifications

Comments on project artifacts notify the artifact owner and everyone who
commented in that comment thread, minus the actor. The type is new,
`artifact.commented`, using the same preferences, coalescing, and snapshot
rules as task events ([notifications.md](notifications.md#task-events)). A
recipient who has lost access sees a "No access" row.

## Out of scope (v1)

- Public links, and sharing with a chosen set of users (v2).
- Search over artifact content, and artifacts in the command palette (OS-2858).
- Live co-editing; descriptions come first in OS-2849.
- Folders or nesting.
