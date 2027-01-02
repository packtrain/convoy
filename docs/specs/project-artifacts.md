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
- **Artifact preview**: an artifact's plain-text card summary (see `preview`
  below).
- **Artifact folder**: a named place for project artifacts and other folders
  ([Folders](#folders)). Task artifacts are never in one.
- **Private folder**: an artifact folder only its owner and the owner's agents
  can see, with everything in it ([Private folders](#private-folders)). The
  other visibility is **Team**.

OS-2860 added Project artifact, Private artifact, and Artifact preview,
OS-2863 Artifact pin, and OS-2864 Artifact version.

## Data model

### `artifacts`

Artifacts now belong to a project, so OS-2991 replaced `taskArtifacts` with a
new `artifacts` table, and put the body in `artifactContents`. Code names the
table directly: `Doc<"artifacts">`, `Id<"artifacts">`, `v.id("artifacts")`.
Use this only as a one-off:
[Don't rename tables](../guidelines/convex/backend-development.md#dont-rename-tables)
still holds.

The switch took two steps:

1. `migrations:moveTaskArtifacts` copied each `taskArtifacts` row into
   `artifacts` and `artifactContents`, under a new ID. The body came from the
   live doc when there was one, since the read copy can trail it; the old
   live doc was deleted and the new artifact starts a fresh one. The
   artifact's comments moved to the new ID, and
   `migrations:repointCheckResultArtifacts` pointed check results at the copy.
2. After `upgrade-stop-2026-12-15`, whose `runAll` lists both migrations, a
   follow-up dropped `taskArtifacts` and narrowed `artifactComments.artifactId`
   and `checkResults.artifactId` to `Id<"artifacts">`. Installs that skip
   versions deploy the stop first, so their rows are migrated before the
   narrowed schema arrives.

Each task keeps its artifacts and `artifactCount`. Other references to an old
ID don't move: `?artifact=` links, IDs in thread messages, CLI state.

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
  Move to project sets `team`, or `private` in a private folder; move to task
  clears it. List indexes rely on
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
  - **Derivation:** the first 4,000 characters go through the editor's
    Markdown parser, and the preview is the text the editor shows, one line per
    block (a table row is one line). A leading H1 is dropped (cards show the
    name already), as are images and blank lines. Code keeps its text and
    spacing, entities decode, and raw HTML stays text as in the editor. The
    result is cut at 500 characters. A writer's preview is trimmed and cut at
    500.
  - `migrations:backfillArtifactPreviews` derives it for Markdown saved before
    previews existed.
- **Owner** is `createdBy`. An agent's artifact belongs to the person whose CLI
  profile or API key ran the agent, the same as agent attribution
  ([agent-attribution.md](agent-attribution.md)). Ownership does not transfer
  in v1.

- `nameSortKey?: string`: the lowercased name, written on create and rename,
  so the Name sort ignores case. Every project artifact has it; task artifacts
  created before OS-2860 don't, and no list sorts them by name.

- `folderId?: Id<"artifactFolders">`: the folder that holds a project
  artifact. Absent means the root, so artifacts from before folders need no
  migration. Task artifacts never have one.

Indexes. The Artifacts page lists one folder, or the root; agents, `@` mentions,
and the CLI can list the whole project.

- `[projectId, folderId, visibility, S]` and
  `[projectId, folderId, createdBy, visibility, S]` (OS-3495): one folder's
  lists, once per sort key `S`: `updatedAt`, `createdAt`, `nameSortKey`. The
  first is the team list, which "Team, by others" filters to other owners. The
  second is Private and "Team, by you".
- `[projectId, visibility, updatedAt]` and
  `[projectId, createdBy, visibility, updatedAt]`: the same two for the whole
  project, by last update only. `listProjectArtifacts` uses that order
  whatever `sort` says when there is no `folderId` (null is the root), so a
  page opened before folders shipped keeps working.
- "Owned by anyone" (team plus your private) and "Owned by you" (your team plus
  your private) merge two ranges with `mergedStream`, then paginate.
- `search_name` on `name`, filter fields `projectId`, `visibility`,
  `createdBy`, `contentType`: name search, one search per range above. A
  search is a single page: each range's best 100 matches by relevance, your
  private matches first, then the team's. "Team, by others" drops your own
  rows from its 100. The sort is ignored while it runs.
  The server keeps the query's first 16 runs of letters and digits, the terms
  Convex reads and its limit. A query of only punctuation lists everything.
- a task's artifacts: unchanged, `by_task_and_updatedAt`.

The Type filter is a stream filter, not an index field.

### `artifactFolders` (new, OS-3495)

`{ projectId, parentId?, visibility, name, nameSortKey, color?, createdBy,
updatedBy, createdAt, updatedAt }`. An absent `parentId` means the root, and an
absent `color` (OS-3509) no color.

- Indexes: `[projectId, parentId, visibility, nameSortKey]` lists the team's
  folders. `[projectId, parentId, createdBy, visibility, nameSortKey]`
  (OS-3497) lists one member's private ones. Without it each page load would
  read every member's private root folders, and rerun when one of them changes.
- `search_name` on `name`, filter fields `projectId`, `visibility`, `createdBy`
  (OS-3501): [searching folders](#searching-folders).
- `createdBy` is the owner. A subfolder copies its parent's visibility, and
  only the owner can create in a private folder, so a private folder and all
  its subfolders have one owner.
- The path isn't stored. Breadcrumbs walk up the parents, one read a level.
- No attribution: a folder keeps no history.

### `artifactContents` (new)

`{ artifactId, content }`, one row per artifact, indexed by artifact. Convex
reads whole documents, so content on the artifact row made every list read
pull every body. Only get, download, the editor and its snapshot write touch
this table.

### `artifactPins` (new)

`{ projectId, artifactId, name, contentType, pinnedAt, pinnedBy }`, indexed
`[projectId, pinnedAt]` for the sidebar and by artifact. Pins are team-wide in
v1; per-user pins would add a `userId`.

- **Why a table, not fields on `artifacts`.** The sidebar subscribes to every
  readable project's pin range. With pin fields on the artifact, that range
  would cover whole artifact rows, so each content save of a pinned artifact
  (about every 3 s while someone types) would rerun the sidebar for every
  online member who can read the project. A pin row changes only on pin,
  unpin, and rename, so typing reruns nothing.
- `name` and `contentType` are copied so the sidebar reads no artifact. A
  rename updates the copy; `contentType` never changes.
- Only project Team artifacts have a pin row. Team → Private, a move into a
  task, and a delete remove it, so the sidebar never reads a task or filters
  out a private row. A pin isn't an edit: the artifact isn't written.
- `listPinnedArtifactsForOrganization` feeds the sidebar in one subscription
  per org, like `listPinnedForOrganization`: the org's unarchived projects,
  the caller's memberships, then one pin range per project the caller can
  read (`TASK_VIEW`), at most 20 rows each, with an entry for every such
  project even when it has no pins. The Artifacts page reads it once (not
  per card) and the artifact header reads it too: same args, so Convex
  shares the subscription. Summaries carry no pin fields.
- An archived project shows no pins in the sidebar, so it has no entry, and its
  artifacts show no pin controls: a pin there would show nowhere. Its pins
  stay stored and return when it's unarchived.

### `artifactVersions` and `artifactVersionContents` (new)

`artifactVersions` is `{ artifactId, name, createdBy, attribution?, reason,
createdAt }`, where `reason` is `"edit" | "agent" | "restore"`, indexed
`[artifactId, createdAt]`. The body sits apart in `artifactVersionContents`,
`{ versionId, content }` indexed by version, for the reason `artifactContents`
does: the version rail lists hundreds of rows, and Convex reads whole
documents.

- **The newest version is the current content** and has no body row. Reading
  it reads the artifact (its live doc, when there is one).
- **A later version closes it:** the write that opens the next version first
  stores the content it replaces as the newest one's body, and its name then.
  So typing inside a session writes nothing to these tables; only the first
  save of a new session, an agent write, or a restore does.
- **Typing no save covered.** The read copy is the newest version's content as
  of the last save. When an agent write or a restore finds the live doc past it
  (typing whose snapshot never came), and the newest version isn't a person's
  session still inside its 10 minutes, it closes the newest with the read copy and records the typing as
  an `edit` version of its own, credited to the writer's member. The live doc
  spells Markdown its own way (`* a` reads back as `- a`), so the two count as
  different only when the read copy, run through the editor's codec, still
  differs; otherwise the newest closes with the read copy as stored. Snapshots
  and `open`'s catch-up use the same comparison, so typing and undoing it
  records nothing. A write
  that changes nothing leaves the read copy alone, so pending typing still
  reaches it with its own save. An artifact from before versions gets its read
  copy as the first version, and pending typing a version after it. `open`
  catching up a missed snapshot records it as that member's save. Either way
  an agent's version keeps exactly what the agent wrote. The typists' own
  names would need the sync component's client IDs.
- **Deleting** an artifact removes its row and pin at once. Its comments, live
  doc, content, and versions go right after, in scheduled runs of up to 4
  comments or 4 versions each. So neither a long history or discussion nor 100
  large files in one delete exceeds a transaction's reads (a task's permanent
  delete included).
  Nothing can read them in between: every read starts from the artifact's row.
- `name` is the artifact's name while that version was current. A rename
  alone writes no version.
- A move writes none either: it changes neither name nor content.

### `artifactComments` (changed)

`taskId` was only a permission anchor. It is replaced by `projectId`, plus the
artifact's visibility check. Comment rows keep everything else.

- OS-2860 widens both: `projectId` is optional until
  `migrations:backfillArtifactCommentProjects` has run on every install, and
  `taskId` is optional (absent on project artifacts' comments). New comments
  store `projectId`, and `taskId` when the artifact has a task.
- Every comment check loads the comment's artifact and runs the artifact's
  check, so a project artifact's comments need no task and no stored anchor.
- Dropping the comment `taskId` comes later, behind an upgrade stop. Its
  readers come with later slices: comment notifications
  ([OS-2866](#notifications)) find a project's comments by `projectId`.

## Permissions

- **Team artifacts** use the existing project permissions: `TASK_VIEW` to read
  and resolve comments, `COMMENT_CREATE` to post and reply (viewers can't, as
  in [artifact comments](artifact-comments.md)), `TASK_UPDATE` to create, edit,
  move, and delete. There are no new permission keys.
- **A private artifact** is visible only to its owner, who must also hold
  `TASK_VIEW`. Project and org admins cannot read it. Agents acting as the
  owner have the owner's access. Every other caller gets "not found", never
  "forbidden", so its existence doesn't leak.
- Only the owner changes visibility.
- **A private folder** follows the same rule: its owner needs `TASK_VIEW` to
  see it and `TASK_UPDATE` to change it, and everyone else, admins included,
  gets "Folder not found" ([Private folders](#private-folders)).
- **No file name hint:** file names aren't unique
  ([task-artifacts.md](task-artifacts.md#naming-rules)). A member who creates
  "Plan" while someone has a private "Plan" gets `plan.md` too, so nothing
  tells them the private one exists.
- **Pins** are team-wide. Members who can edit a Team artifact
  (`TASK_UPDATE`) pin and unpin it; viewers see pins but get no pin controls,
  as in [read-only viewer UX](read-only-viewer-ux.md). Pinning a List needs
  `LIST_PIN` instead: a List pin rearranges task navigation, an artifact pin
  is a shortcut to a document members already edit. Private artifacts and
  task artifacts can't be pinned, and Team → Private clears the pin.

## Visibility

- New documents from the UI are Team unless the creator picks **Private
  document** from the New button's menu or creates it in a
  [private folder](#private-folders).
- **Task artifacts are always Team**, since the task is shared:
  - moving a task artifact to the project keeps it Team, except into a private
    folder;
  - moving a private artifact into a task makes it Team, and the Move option in
    the dialog says so. That includes one from a private folder.
- A switch isn't an edit: it changes who sees the artifact, not what it says,
  so `updatedAt` and `updatedBy` stay and the card keeps its place under "Last
  updated". Sending the current visibility changes nothing.
- A switch from the header confirms with a toast that says who sees it now:
  "Now Team: …", "Now Private: …", or "Now Private and unpinned: …" for a
  pinned one.
- **Team → Private** keeps comments. Other members lose access, and their
  comments stay stored. It clears the pin ([Pins](#pins)).
- **Private → Team** makes the artifact, its comments, and its whole version
  history visible to members, drafts from before the switch included. Moving a
  private artifact into a task does the same.
- **Other members' private artifacts never appear** in lists, search, the
  sidebar, `@` mentions, MCP, or the CLI.

## Folders

OS-3112. Folders organize project artifacts. OS-3495 shipped creating,
renaming, deleting, and browsing team folders, OS-3496
[moving](#moving-within-the-project), OS-3497
[private folders](#private-folders), and OS-3509 [colors](#folder-colors).

- **Any depth, any name.** Folders nest without a limit, and two folders in
  one place can share a name: IDs identify them, in links and commands too. A
  name is 1 to 120 characters after trimming.
- **Who can:** `TASK_VIEW` lists folders. `TASK_UPDATE` creates, renames,
  colors, and deletes them, as for Team artifacts. Without access, reads find nothing and
  writes fail with the missing permission, as for artifacts.
- **Only an empty folder can be deleted.** One that holds a folder or a file
  is refused. A private artifact can sit in a team folder, where only its
  owner sees it. The folder then looks empty to everyone else, so the refusal
  always says that it can hold private artifacts only their owner sees. It
  names nobody and no file. In the app the delete dialog stays open and turns
  into that message, with Close in place of Delete; closed before the answer,
  a toast says it. Moving those files out
  instead would change
  someone's private work without telling them.
- **A departed member's private files don't block a delete.** Nobody else
  could see or move them, so the folder would stay forever. When they are all
  that's left in it (up to 200), the delete moves them to the root, still
  private, where their owner finds them after coming back.
- **At most 200 folders in one folder** (or at the root). The list shows them
  all, without pages, and the 201st is refused. At the root, team folders and
  each member's private ones count separately, so a full root never hints at
  someone's private folders.
- **One level at a time.** `listArtifactFolders` returns the direct
  subfolders, and `listProjectArtifacts` with a `folderId` (null for the
  root) the direct files. Without a `folderId` it still lists the whole
  project, and a search always covers the whole project. So agent listings,
  `@` mentions, and pins find an artifact wherever it is, under the same
  privacy rules.
- **Leaving the project clears the folder.** An artifact moved into a task
  loses its `folderId`. A task artifact moved to the project lands in the
  folder the move names, or at the root.

### Searching folders

OS-3501. `artifactFolders.search` finds a project's folders by name, at any
depth. The Artifacts page, the move picker, the CLI, and MCP all use it.

- **It matches as the file search does:** whole words, and the start of the last
  one, through the `search_name` index (`name`, filtered by `projectId`,
  `visibility`, `createdBy`). "view" doesn't find "Interviews". Reading every
  folder on each search would find it, at a cost that grows with the project.
- **Two searches, like the list's two ranges:** the caller's own private folders
  and the team's, the best 25 of each, private ones first. So nobody gets a name
  or a count of someone else's private folder.
- **Each result has its `path`:** the folders above it from the root down, as
  `getPath` returns them, without the folder itself. They are all visible to the
  caller, since a folder has the visibility and owner of the one it is in. A
  folder above several results is read once.
- **Cost:** at most 50 folders and the ones above them per search, and none
  without one. On the page the search replaces the folder list's subscription,
  and in the picker the open level's, 200 ms after the last keystroke. The CLI
  and MCP read once.

### Folder colors

OS-3509. A folder can have a color from the extended palette, as Lists do. The
server rejects any other value.

- **It belongs to the folder**, so everyone who sees the folder sees the same
  color. Renaming or moving the folder keeps it. Subfolders don't take it.
- **It changes nothing else:** not sorting, search, or privacy. The lock still
  marks a private folder.
- **Only the icon is colored**, never the card or row: a full-color outline and
  a light fill. It shows wherever the folder's own icon does: on the Artifacts
  page in the grid, the list, the [way up](#artifacts-page), and the folder name of a search result, in the
  "Move to…" picker, and in the breadcrumb's "…" menu. The breadcrumb itself has
  no icon. A folder without a color keeps
  the muted outline.
- **Every color is visible in both themes.** Pale yellow on a white card has a
  contrast of 1.3:1, and dark purple on a dark one 2.5:1. So the outline keeps
  its hue while its OKLCH lightness is at most 0.63 in the light theme and at
  least 0.6 in the dark one. That gives every color at least 3:1, also on a
  hovered row. The accent background of a hovered picker row, a focused row of the
  "…" menu, or a list row under a drag is darker in the light theme, so the limit
  there is 0.59. The fill uses the color as picked, which keeps two
  shades of one hue apart.

### Private folders

OS-3497. A private folder is for work its owner hasn't shared yet.

- **Where:** at the root. Everything in it is private: a folder created in one
  is private with the same owner, and a file created in one is private. Asking
  for Team there is refused, and so is a private folder in a team folder.
- **Who sees it:** its owner and the owner's agents, as for
  [private artifacts](#permissions). To anyone else the folder, its subfolders,
  and its files don't exist: not in lists, the breadcrumb, search, `@`
  mentions, direct links, the CLI, or MCP. A write that names one fails with
  "Folder not found".
- **No sharing inside:** the server refuses to make a file in it Team, and a
  private file can't be pinned. The header's Private/Team menu shows Team
  disabled, with "Artifacts in private folders can't be shared."
- **Moving a file in** makes it private and clears its pin, so only its owner
  can do it. Otherwise any member could take a team document from the team. This
  holds for a task's artifact too. Within the project it isn't an edit, so
  `updatedAt` and `updatedBy` stay, as for a visibility switch.
- **Moving a file out**, to the root or a team folder, keeps it private until
  the owner shares it.
- **Moving a file into a task** makes it Team, as for any private artifact,
  with the same confirm. The file leaves the folder, and only its owner can do
  it. The CLI and MCP have no confirm, so their help says it.
- **A folder never changes visibility.** A private folder moves to the root or
  into another of its owner's private folders, a team folder to the root or
  into a team folder. Anything else is refused. Converting one would share, or
  hide, everything in it at once.
- **Deleting** needs an empty folder, as for team folders.

## Moving

Drag a task artifact pill onto the Artifacts page, or onto the sidebar's
Artifacts item, to move it to the project: `taskId` is cleared and the task no
longer lists it. The page puts it in the open folder, a folder on the page in
that folder, and the sidebar item at the root. Drag a project artifact onto a
task's Resources to move it into the task. A confirm dialog names the
direction.

Rules:

- Both ends must be in the same project.
- The existing task-to-task move ([task-artifacts.md](task-artifacts.md#moving-artifacts-between-tasks))
  is unchanged.
- Activity log: `artifact_removed` / `artifact_added` on the task, as today.
- The move is a no-op when the artifact is already there: on that task, or a
  project artifact sent to the project without a folder named, which keeps its
  folder and visibility.
- The file name stays unchanged, even when the target has the same one. A
  move to the project writes `nameSortKey`, which task artifacts from before
  OS-2860 lack.
- A move to or from a task counts as an edit: `updatedAt` and `updatedBy` are
  stamped, so the artifact rises in "Last updated" (unlike a visibility
  switch).
- The dialog's confirm sends the task it was dragged from
  (`expectedTaskId`, null for the project) and the folder, if the drag knew it
  (`expectedFolderId`). If the artifact moved since, the server rejects the
  move and says to check where it is now.
- A move the server refuses closes the dialog, which has nothing to change. Any
  other error, such as a lost connection, leaves it open for a retry.
- A move names a task or a folder, never both. A task with `folderId`, null
  included, is rejected.
- `artifactCount` drops on the task it leaves and rises on the task it joins.
- A move into a task clears the pin: only project artifacts are pinned. The
  confirm dialog says a pinned one leaves the sidebar; dragged from its
  sidebar pin, it says so without the "if".
- A drop target accepts only the other direction: the Artifacts page and the
  sidebar item take a task artifact, a task's Resources a project artifact.
  Task rows in a table keep taking task artifacts only, with no dialog
  (task-to-task).
- The dialog names the artifact and the task it leaves or joins. Moving a
  private artifact into a task says it becomes Team, and moving a task's
  artifact into a private folder that it becomes Private.
- The thread composer takes task and project artifacts of its own project
  ([Threads](#threads)).
- OS-2862 shipped moving, the CLI `move --to-project`, and MCP `taskId: null`.
- **Known gap:** the Artifacts page never shows a task's Resources. Dragging a
  project artifact into a task, or a task artifact onto the page, takes a
  second window or tab; in one window the sidebar's Artifacts item is the only
  target. Members can drag a pinned sidebar row ([Pins](#pins)) onto a task's
  Resources, an in-window source; the wider UX is OS-3059.

### Moving within the project

OS-3496. Files and folders move between folders and the root, by drag and drop
or with a picker.

- **Two mutations.** `moveTaskArtifact` takes `folderId` with `taskId: null`:
  an ID, or null for the root. Absent, a project artifact stays where it is,
  so older callers keep their meaning. `artifactFolders.move` takes `parentId`,
  null for the root. Both need `TASK_UPDATE`.
- **Only the place changes.** A file keeps its ID, link, versions, comments,
  pin, visibility, `updatedAt`, and `updatedBy`. A [private
  folder](#private-folders) is the exception for visibility and the pin.
  Filing a document isn't an edit, and tidying up would otherwise push every
  moved file to the top of "Last updated". A private file in a team folder
  stays private.
- **A folder takes everything along.** What is in it points at the folder, so
  one row changes, whatever it holds. That includes private files the mover
  can't see, which stay private. The moved folder's own `updatedAt` and
  `updatedBy` are stamped, as on an edit; nothing sorts by them.
- **Rejected:** a folder into itself or a folder inside it, a destination in
  another project or not there ("Folder not found"), a destination that
  already holds 200 folders, a folder into one of the other visibility, and
  someone else's file into a private folder. The server walks up from the
  destination to find a cycle, one read a level. Names can repeat, so a
  namesake at the destination is fine.
- **Stale moves:** the app sends the folder it showed the item in
  (`expectedFolderId`, `expectedParentId`, null for the root), and the server
  rejects the move if it is somewhere else by now. The CLI and MCP name the
  item by ID and send none.
- **Drag and drop:** drag a card or row onto a folder, onto the
  [way up](#artifacts-page), or onto a name in the breadcrumb. It moves at once, with a toast that says where. There is no
  confirm: a move into a private folder changes who sees a file, but so does
  the header's switch, which has none either. The toast says it: "Now Private:
  …", or "Now Private and unpinned: …". A private folder under the pointer, on
  the page or in the breadcrumb, says "Only you and your agents will see it",
  or for a pinned file "Becomes private and leaves the team's sidebar". For a
  private file that goes anywhere else the toast ends in "and stays private". A
  folder doesn't take itself, a folder of the other visibility, or, for a
  private folder, someone else's file or task artifact. The page's background
  takes only a task's artifact, which still gets the confirm. A sidebar pin can
  be dropped on a folder too. It doesn't know its folder, so that move sends no
  expected one. It doesn't know its file's owner either, so a private folder
  takes the drop and the server refuses someone else's file.
- **Picker:** **Move to…** in a card's, row's, or folder's `...` menu and in
  the artifact page's, for members. It opens where the item is and shows one
  level: open a folder to go in, the arrow to go back up, **Move here** to
  move. Its header names the folder and the one above it, with "…" for the
  ones further up. Each step moves focus: into the new
  list, or back up to the folder just left, unless it has gone to another button
  while the list loaded. Move here is disabled at the
  current location, and a folder can't open itself. Folders that could never
  take the item aren't listed, and a level with nowhere to go says so ("No
  other private folders here"). Private folders carry a lock, and in one a
  line above the buttons says what a Team file loses: "Becomes private: …",
  or for a pinned one "Becomes private and leaves the team's sidebar: …". A
  refused destination keeps the picker open, to choose another. If the
  item itself moved meanwhile, the picker closes, since it started from a
  place the item has left. The picker subscribes to the level it shows, only
  while it is open.
- **Search in the picker** (OS-3501): a field at the top, with focus when the
  picker opens, except on touch, where the keyboard would cover the list. Results
  [from every folder](#searching-folders) take the level's place, each with the
  folder it is in, and the full path in its tooltip. The ones that can't take the
  item are left out: folders of the other visibility, a moved folder, and
  everything in it. Arrow keys go through them. A result opens like any folder,
  with focus on Move here. Until one is open, Move here and New folder are
  disabled. Until the answer to what is typed is there, no folder opens, so a quick
  Enter can't pick one from an older list. Escape clears the search first, then
  closes the picker.
- **New folder in the picker** (OS-3501): a button beside Cancel puts a name field
  above the list. The folder is created in the one shown, with its visibility, and
  opens, with focus on Move here. At the root it is a team folder, or a private
  one if nothing in the move could go into a team folder. The field's label says
  which. It has no color choice; Edit… has. Escape leaves the name, not the picker.
  The folder stays if the move is then canceled. If the folder shown is deleted
  while the name is typed, creating fails with "Folder not found", so a private
  folder's name never ends up at the root.

### Undo

OS-3501. The toast after a move, of one item or several, has **Undo** for 10
seconds. It calls `artifacts.batch.undoMove` with what the move answered: each
item's old folder and visibility, and whether it lost its pin.

- **It puts back the place, the team's access, and the pin.** A file that turned
  private on its way into a private folder is a Team file again, and pinned again
  if it was. The toast then says so: "The team sees it again". Moving it back by
  hand would leave it private. The pin goes to the end of the sidebar's list,
  since its old position isn't kept.
- **Same checks as the move,** one item at a time, and what can go back goes. An
  item that was moved again stays where it is. So does one whose old folder is
  gone: the root would be a third place, where nobody put it. "2 of 3 moved back"
  lists the reasons, as for a move. A full sidebar keeps the file unpinned, and
  the toast says that.
- **Only an item's last move can be undone,** even if a later one took it back to
  the same folder. While a toast is up, the app remembers the last move of each item
  and leaves it out of an older toast's Undo. It doesn't notice a round trip made by the CLI or in another
  tab while the toast is up. That would take a counter on every row.
- **A file shared or made private since the move stays where it is.** That was a
  separate choice, and Undo must not override it. So the server makes a file Team
  only when the move itself put it into a private folder, where only its owner can
  reach it, and never inside a private folder.
- **Only moves between folders and the root have it.** A move from or to a task
  asks first and has no Undo.
- **No CLI command or MCP tool.** Undo belongs to a toast that is on screen for
  seconds. `move --json` prints each item's old place for several, and `move`,
  `update --team`, and `pin` put it back.

### Several at once

OS-3503. `artifacts.batch.move` and `artifacts.batch.remove` take 1 to 100
files and folders in one mutation. The page, the CLI, and MCP share them.

- **Same checks as for one.** Each item goes through the function that moves or
  deletes a single one (`artifacts/lib/lifecycle.ts`), in the order given. A
  call signs in once. An ID given twice counts once.
- **What can go goes.** An item that fails a check stays where it is, and the
  answer lists it under `failed` with the message a single call would give. A
  check runs before its item's first write, so a failed item changes nothing.
  An item that is already there counts as moved; if that was all, the app says
  nothing. An item in a project the caller
  can't reach, by membership or by the API key's scope, fails as not there, so the
  answer names the wrong ID and not the project.
- **Order matters for folders.** A delete refuses a folder that holds something,
  even if that is later in the same call. Put what is inside first.
- `move` answers `{ moved, failed }`. Each moved item has `from`, with the task,
  folder, and visibility it had, and `unpinned`: what [Undo](#undo) needs to
  put it back. `remove` answers `{ removed, failed }`.
- **The limit is 100**, files and folders together. Deletes and moves between
  folders read only small rows, and each folder on the way down to a destination
  once, so a full call fits one mutation. Task files cost more: a move to or from a task
  rewrites each file's comments, and both a move and a delete reread the task for
  each file. Many files with very long discussions, or a hundred on a task whose
  description has tens of thousands of characters, can be too much for one call.
  It then changes nothing. Send fewer at a time.
- The app sends the place it showed each item in, as for one. A delete sends
  none.
- **In the app** a selection moves like one item does: by drag and drop onto a
  folder or a breadcrumb name, or with **Move to…**.
  - Dragging a selected item drags the whole selection, and the pointer shows
    "3 items". An item outside the selection drags alone.
  - A folder takes the drop if at least one of the items fits, unless the folder
    itself is selected. The picker lists folders by the same rule, with a selected
    one disabled. Tasks and the composer don't take a drag of
    several.
  - Before a move into a private folder, the picker says how many files turn
    private and how many of them leave the team's sidebar, for example "2 files
    become private, and 1 leaves the team's sidebar: only you and your agents
    will see them." A second line counts what can't go in and stays. A private
    folder under the pointer shows the first part, or "No file becomes
    private", and ends in "1 stays" if it can't take one, such as a folder it is
    in itself, which a search can show beside it: a drop has no confirm.
  - One toast reports the result: "3 files and 1 folder moved to "Design"", or
    "2 of 3 moved to "Drafts"" with a line for each reason, such as "1 file left
    out: only the owner can move a file into a private folder". What went leaves the
    selection, and what stayed is still selected.
  - In search results the items can come from different folders. The picker then
    opens at the root, and what is already in the chosen folder is left out.

## Lifecycle

- Projects are only soft-deleted today, which hides their artifacts with them;
  a permanent project delete has to cascade them when it arrives.
- Permanently deleting a task deletes the artifacts it owns.
- Deleting an artifact deletes its content, versions (and their bodies), and comments.
- The archived-task read-only rule applies only to task artifacts.
- Deleting a project deletes all of its artifacts.

## Versions

- A person's save opens a new version when the newest version started 10 or
  more minutes ago, had another author, or isn't an `edit` (an agent write or
  a restore). Otherwise it joins the newest: debounced autosaves inside one
  editing session collapse into one version, timed from its start.
- Every agent write (`create`, `update` with content, or `replace`) opens a new
  version, even inside the window. Opening it first stores the content it
  replaces, so what the agent overwrote stays restorable. With a live doc that
  is the doc's Markdown, including typing no snapshot has covered. An agent
  write is one that carries an API key or a thread context. (`source: "agent"`
  looks at the API key only.) An artifact saved before versions existed has
  only its `updatedAttribution` to go by, so its first version guesses.
- A write that changes no content records no version, an agent's or a restore
  included: there is nothing new to restore.
- **Restore** writes the chosen version's content as the new current content
  and records a `restore` version. History is never rewritten. It goes
  through the live doc's edit path, so open editors take it as steps and their
  next snapshot can't undo it. It needs edit access and a live task (an
  archived task's artifacts are read-only). The `data:` image rule applies as
  on any write. Restoring the newest version, or an older one holding the
  current content, changes nothing: no version, no editor stamp, no activity,
  and the app says "Content already matches; nothing changed". A version whose
  body is missing reads as not found and doesn't restore, rather than
  restoring empty content. Versions keep no preview, so restoring an HTML
  version leaves the card's preview as the last writer set it.
- An artifact saved before versions existed has none. Its next content write
  first records its content, empty or not, as a version by its last writer, at
  its `updatedAt`. Until then the rail says there is no history yet.
- The newest version's name is the artifact's current name in every read: a
  rename alone writes no version.
- The version rail lists author (agent avatar for agent writes), time, and
  reason, newest first, a page at a time; the newest carries a **Current**
  badge. Its rows are the thread list's compact rows: a 16px avatar, author
  and reason on one line, and the time. Beside a viewed version, the rail's
  header takes the banner's background, so the two read as one strip. Selecting another version shows it read-only, with **Restore this
  version** (people who can edit) and **Back to current**. It shares the
  comments rail's slot: opening one closes the other, and a highlight or the
  Comment action closes history and goes back to current. Comments never show
  beside an old version. While history holds the slot, the comments rail stays
  mounted but hidden, so a draft keeps its text. Closing the rail keeps a
  viewed version; where the rail floats (compact and narrow panels), picking a
  version closes it so it doesn't cover the version. A viewed version's banner
  is one line at a fixed height, and a floating rail starts below it, so it
  never covers Back to current or Restore. Opening history from the `...`
  menu moves focus to the rail's selected row, or to the rail itself while
  rows load and then on to the row: left on the menu, its tooltip would
  cover Compare. The rail stays mounted while you
  step through versions, so keyboard focus stays on the row. Escape goes back
  to current, ahead of closing the panel or the mobile drawer; focus on the
  banner moves to the rail's rows, or to the header's `...` menu, which
  opens the rail, when the rail is closed. On the rail it lands on the
  selected row, so Exit compare returns focus to the viewed version's row.
  Picking a version from a floating rail closes it and moves focus to
  the banner's Back to current. The banner leads with the version's time and
  author; on phones its buttons read "Back" and "Restore". While a version
  is viewed, Download, print, and the source and width toggles are off: they
  would act on the hidden current doc. HTML artifacts have history too.
- An agent write without a thread context (an API key alone) records no
  attribution; its row still shows an agent avatar.
- A viewed version's content is read once, not subscribed: a closed version
  never changes.
- **Known limit:** two people typing at once alternate as authors, so each
  snapshot from the other one opens a new version. Grouping co-editors into
  one version would need the version to list several authors.
- v1 keeps every version. Trimming is a follow-up if storage grows.

## Comparing versions

The rail's header has **Compare**, for task and project artifacts alike. It
is disabled until the artifact has two versions, and the rail says why
("Compare needs two versions."): a disabled button shows no tooltip.

- Compare starts with the viewed version against Current, or, on Current,
  the version before it against Current. While comparing, rows pick the pair:
  the row picked last stays, and the next pick replaces the other side. The
  pair always reads older → newer, by time, even when its versions sit on a
  page the rail hasn't loaded. A write that keeps missed typing records two
  versions at one time. The history's order breaks that tie, and a version
  the rail hasn't loaded counts as the older. The pair's rows carry **Older**
  and **Newer** badges and are pressed (`aria-pressed`). A row has one badge,
  so Current in the pair reads **Newer · Current**. The rail's hint names the
  side the next pick replaces ("Pick a version to replace Older.").
- The comparison is read-only, in the version banner's place: one line at
  h-10 with **Exit compare** ("Exit" on phones). The banner shows each side's
  clock time ("Dec 18, 7:02 PM", with the year outside this one) and author,
  each truncated on its own. Today's times have no date, and a date both
  sides share shows once, on the older side. When both sides fall in one
  minute the times show seconds: agent writes come in bursts, and relative
  times ("16m ago") read the same on both sides. A narrow pane leaves the
  authors to screen readers, so the times keep the room. Escape exits too. Exit returns to what was on
  screen before, a viewed version or Current. Restore stays in the
  single-version view. Comments, Download, print, and the source and width
  toggles stay off, as for a viewed version. Where the rail floats, or on
  mobile, pressing Compare keeps it open to pick the pair, and any row pick
  closes it, including a tap on the row that stays. A docked rail that would
  leave the comparison under 480 px floats while comparing, since a table
  in a 300 px pane wraps letter by letter. A floating rail has a close
  button on desktops too, which hands focus to the banner, or to the `...`
  menu on Current. When a comparison floated the rail and it closed (a pick
  or its ×), Exit compare docks it again, as it was when Compare started;
  hiding history from the menu keeps it hidden. Focus goes to its selected
  row, or to the rail while its rows load.
- Both sides come from `getTaskArtifact` with a `versionId`, read once each.
  The newest version reads as the live doc's Markdown at that moment. Every
  pair change reads both sides again, and a result for an earlier pair is
  dropped, so switching pairs, or coming back to one, never shows a stale
  comparison. A side that can't be loaded says so and points back to the rail
  ("The older version can't be loaded. Pick another one in Version
  history."), and the rail's next pick replaces that side, for as long as
  it stays unreadable, also after its row is picked again. Equal content says "No differences. These versions have the
  same content." Rendered, when only the Markdown spelling differs, it says
  "No differences in the rendered text. Source shows the Markdown changes."
- **Markdown** renders as one document: the newer version, parsed once, in
  the read-only editor, with no live doc, no sync, and no steps written. The
  editor adds no trailing paragraph after a final code block (it sets
  `skipTrailingNode` on every transaction). Deleted text shows on red right
  before inserted text on green, without strikethrough, and long
  replacements wrap with the text. The colors are the `destructive` and
  `success` tokens. Inline changes are `<del>` and `<ins>`. Every change is
  led by a screen-reader label ("Deleted:", "Inserted:"), positioned out of
  flow, inside the change's first line of text, or before a block with none
  or whose text is hidden (a Mermaid diagram). Deleted text keeps its own
  marks, never a neighbor's link. A changed link shows its target on hover
  (`title`), followed by its own title in parentheses when it has one, on
  both sides, also inside a block that changed whole. A deleted block renders as itself where it stood,
  so a deleted list item sits in its list and a deleted row in its table. In
  an ordered list, a deleted item keeps its old number (`value`), and the
  item after it its new one, so the numbers on both sides stay true. It
  is serialized without the editor's node views, so its checkboxes are
  disabled. A deleted block with no text (an image, a rule) gets a box to
  hold its label. A changed text block (a heading, paragraph, list,
  table, quote, or code block) gets the fill only, at any depth. An opaque
  block, an image or a rendered Mermaid diagram, covers its fill, so it also
  gets an outline in the same token, outside the block. The fill is important
  (`!`), because a code block has a fill of its own. Every change highlight
  has square corners, also on a code block, image, or diagram that is rounded
  elsewhere, and in the Source diff. A changed block's fill reaches 0.5rem
  past its text on each side, and a list item's also covers its number or
  bullet, so the text never touches the fill's edge. The bleed is drawn in
  box-shadows, so the text sits and wraps exactly as its unchanged
  neighbors do. Two blocks don't bleed:
  a code block, whose padded box is already its fill, and a table row or
  cell, which would break the grid. An image or diagram gets a 0.5rem band
  of fill all round, with the outline outside it. The active change's ring
  goes around the bleed. A row's tint goes on each of its cells, because header cells have
  their own fill. In a code block, deleted lines sit on lines of their own
  above the new ones, and each added or removed blank line shows a `↵` mark
  ("blank line" to screen readers), also inside a longer run, since it has
  no text to tint. Deleted text and blocks keep the editor's white space:
  ProseMirror's stylesheet would otherwise join a deleted code block's lines. The
  highlights are recomputed whenever the shown doc changes.
- The diff runs in the browser on the two parsed docs
  (`components/blocks/artifacts/artifact-versions/version-diff.ts`):
  - **Blocks.** Equal top-level blocks anchor. Between anchors, blocks pair
    by the most total likeness: a pair must have the same type and attributes
    and be alike (bigram Dice ≥ 0.5), within 8 blocks of its place beyond the
    count added or removed. With the same count on each side, a block in
    place also pairs, unless an alike match exists, so a table cell still
    pairs with its old self. An equal pair is never a change. So a new
    paragraph in front of an edited one isn't compared with it, even when the
    two are alike.
  - **Text.** A paired paragraph, heading, or table cell is compared by
    grapheme, so an emoji or an accented letter changes whole. Marks count,
    so a bold-only edit or a new link target shows: the same words twice, old
    styling on red, new on green. Edits fewer than 5 unchanged characters
    apart show as one replacement, so a rewrite doesn't read as letter soup.
  - **Code.** A code block is compared by line. A run of changed lines shows
    its old lines, then its new ones, as in a unified diff. Runs with an
    unchanged line between them stay apart.
  - **Nested blocks.** Lists, list items, tables, rows, cells, and quotes are
    compared child by child, the same way as top-level blocks. An added or
    removed item or row shows alone. Of two equal rows, one removed, the
    other shows unmarked. A checked or unchecked task shows as its old and
    new item, since the attributes differ. When nothing in a nested block was
    kept or paired, its old and new versions show whole instead.
  - **Tables.** A row's cells compare by column, so each value stays under
    its header. A row whose cell can't be compared in place (another type or
    alignment, or a structural change inside it) shows as its old and new
    row. A table whose column count changed shows as its old and new table,
    since no cell mapping is reliable.
  - **Whole blocks.** A block added or removed shows whole. So does a block
    whose type or attributes changed (a heading's level, a code block's
    language), and a changed Mermaid fence, whose source the code block
    hides behind its diagram.
  - **Cost.** Matching has a budget of 10 million compared pairs for the
    whole comparison and 4 million for one block. Likeness scans count per
    bigram, and a gap with over a million block pairs isn't paired by
    likeness. Past the budget, blocks still anchor on equal ends and on
    blocks found once on each side (patience diff). Unpaired blocks show
    whole, and text between equal ends shows as one replacement. On a
    developer machine, a 1,000-paragraph artifact rewritten end to end takes
    about 160 ms, and a few edits take tens of milliseconds.
- `prosemirror-changeset` was tried first and dropped. It merges edits fewer
  than 15 tokens apart, across cell and paragraph boundaries, so a two-digit
  edit in a table cell marked the whole table as replaced.
- **HTML** compares its source in a unified diff (`@pierre/diffs`). It never
  runs. It has no rendered mode.
- **Source** in the banner (pressed, `aria-pressed`) shows a Markdown pair
  as source: the two versions' Markdown as read, in the same unified diff as
  HTML. Between two stored versions, syntax that renders the same (`*a*` and
  `_a_`) shows here, while the rendered mode says so. Current has no stored
  text: it is the live doc serialized again, with padded tables and escaped
  `+`. So against Current the older side is serialized again too, and only
  real changes show. Both sides end in one newline, so a missing final
  newline is no change. Switching modes keeps the pair, and a
  new pair keeps the mode. The line diff gives up after 200 ms, about the
  rendered comparison's budget. Then every line shows as replaced, in one
  change: a 6,000-line rewrite otherwise froze the page for 3 s.
- **Changes.** The banner counts the changes in the shown mode: "7 changes"
  until one is picked, then "2 of 7", and "No changes" when there are none.
  Previous and Next scroll the change to the middle of the view and ring it
  (the `ring` token). Previous is disabled up to the first change, Next on
  the last, both with no changes. Disabled is `aria-disabled`, so the button
  keeps focus and a keyboard user stepping onto the last change isn't
  dropped to the page. A new pair or mode counts again from "7 changes". The banner fits the pane, not the viewport (a container query),
  since a narrow panel or a docked rail leaves it little room on a desktop.
  As the pane narrows, "· Read-only", Source's caption, and "compare" drop,
  the count shows numbers only ("–/7" before a pick, then "2/7"), and the
  gaps tighten. Previous, Next, and Source have tooltips. Both version
  labels keep visible text down to a 292 px pane.
  - Rendered, a change is one changed range: deleted and inserted letters,
    code lines, or blocks, at one place. Each piece of it carries
    `data-diff-change` with its index. The plugin reports the count to the
    banner whenever it redraws. The ring is a style rule on that index, so
    the editor's DOM is never changed by hand.
  - Source, a change is one block of deleted and added lines, which the
    diff selects (`selectedLines`).
- Nothing is stored and there is no CLI command: agents already read both
  sides with `get_artifact` (`versionId`) or `convoy artifacts get --version`,
  and diff them in their own shell.
- Two Markdown spellings of the same doc (`*a*` and `_a_`, `*` and `-`
  bullets, a setext heading) parse to equal docs and show no differences.

## Pins

- The current project's pinned artifacts render in the left sidebar, below the
  fixed **Artifacts** item, oldest pin first. Unpin from the sidebar row (on
  hover) or the artifact. The collapsed sidebar hides them.
- A pinned row is current on its artifact's page, and the Artifacts item
  isn't then.
- Members pin and unpin from a card's or row's pin button and `...` menu, the
  artifact header's pin button, and the sidebar row. Pinning a pinned
  artifact, or unpinning one that isn't, changes nothing.
- A pin or unpin confirms with a toast that names the scope ("for everyone in
  the workspace"). A private artifact's header shows the pin disabled
  (`aria-disabled`, still focusable), with "Only Team artifacts can be pinned".
  Card and row pin buttons read "Pin <name> to sidebar" / "Unpin <name> from
  sidebar", as the sidebar row does; the header's, beside the name, reads
  "Pin to sidebar".
- Pinned rows sit one step in from the Artifacts item, as its children.
- Hover-only controls (the card pin, `...`, the sidebar Unpin) hide only where
  the input can hover; on touch they stay in view.
- At most 20 pins per project; the 21st fails with a message to unpin one.
- Everyone in the project sees the same pins.
- CLI: `convoy artifacts pin|unpin <id>`. No MCP tool ([MCP](#mcp)).

## Artifacts page

Route: `/o/<org>/<alias>/artifacts`, built with `appRoute` (hard rule 17). The
sidebar's **Artifacts** row sits under Threads.

- **Folders.** The page shows one folder: the root, or `?folder=<id>`
  (`appRoute.projectArtifacts(org, alias, folderId)`). Opening a folder pushes
  a history entry, so back and forward walk through folders.
  - Folders come first, by name, as short cards in the grid and rows in the
    list. Files follow, and wait for the folders, so nothing shifts. Phones
    show two folder cards across. Every folder card is one line at one height:
    icon, name, lock. A long name is cut with an ellipsis. In cards and rows it
    has the full width, and gives way to the folder's `...` only while that
    shows.
  - Folders that share a name in one place are told apart by the day they were
    made, with the time if the days match, or the end of their IDs if the
    minutes do too. The cards and rows don't show it: it is in the folder's
    tooltip and accessible name, and, since touch opens no tooltip, at the top of
    its `...` menu and in that button's name. The move picker shows it, also once
    the folder is open, and so does the toast after a move.
  - Every folder has a tooltip, on hover and keyboard focus but never on touch, and
    gone once the mouse moves elsewhere, so it can't take the next folder's click or
    tap: its full name, then
    "Created by Ann Lee on Dec 20, 2026". The name comes from
    `projects.members.listAssignable`, read only while a tooltip is open. It
    opens after 300 ms, so neither the page load nor a pointer passing over
    folders adds a subscription. While it loads, or if the creator has
    left the project, the line says "Created on Dec 20, 2026". A private folder's
    tooltip ends with "Private: only you and your agents", so its lock has no
    tooltip of its own.
  - Type, Owner, and Sort apply to files only; folders stay in view so you can
    keep browsing. With no matching file they show above "No artifacts match".
  - A search replaces both with matches from the whole project,
    [folders](#searching-folders) first. Type and Owner still apply to files
    only. Folders and files show together once both are there, so nothing shifts.
    Opening another
    folder ends the search and closes an open dialog. Each result names its
    folder ("Artifacts" at the root). In a list row the folder is muted text
    right after the name and badge, and on phones under them. A folder's card
    has it on its one line, so the cards are wider, one across on phones, and the
    tooltip has the full path. Found folders with one name in different places get
    no date, since where they are tells them apart. The checkbox and the `...`
    button name the place too. Opening the folder the page already shows ends the
    search.
    A folder and what is in it can both be results. Deleting both deletes what is
    inside first. Inside a folder a
    line above them says "Results from all folders". `listProjectArtifacts`
    adds `folderName` and `folderColor` for a search with `withFolderNames`, one
    read per distinct folder. Only this page asks: a search can match 200 files, and the
    composer and MCP show no folder.
  - Inside a folder the header is a breadcrumb: `Artifacts > Design > Q3`. The
    folder and the two above it always show, and deeper paths fold the rest
    into a "…". It opens a menu of those folders, from the outermost in, each a
    link with its icon in the folder's color (OS-3501). It is no drop target of its own:
    like the rest of the header, it takes a task's artifact into the open folder. Phones show
    the root, "…", the parent, and the folder.
  - **The way up** (OS-3527): inside a folder, the grid and the list start with
    "Artifacts", the root, and then the parent folder by its own name. One level deep the
    parent is the root, so only "Artifacts" shows. At the root nothing does.
    - They have the size and grid of folder cards and rows, with an up arrow in the
      icon, muted text, and no card background. The parent keeps its color and its lock.
      The tooltip and accessible name say "Up to Design", and for the root "Up to
      Artifacts, the top level", since a folder can be named "Artifacts" too. The root is
      always first.
    - A click opens the folder. A drop moves there as a drop on its name in the
      breadcrumb does, with the same rules, notes, and Undo. Of the two, only the one
      under the pointer lights up.
    - They are no items of the folder: no checkbox, no `...` menu, no drag, and
      [selecting](#selecting-several) leaves them out. A modifier click stays the browser's.
    - They stay while a Type or Owner filter is on, and above "This folder is empty".
      Search results come from every folder, so there they don't show. Viewers see them too.
    - They come from the path the breadcrumb already reads, so they add no query. Folders
      wait for that path, and until then the grid shows a row of folder card skeletons.
    - No CLI command or MCP tool: it is a visual change, and both can already move to a
      parent or the root.
  - New document, Private document, and Upload create in the open folder.
    **New folder** is in the same menu, and at the root **Private folder**. In a
    private folder everything new is private, so Private document is left out.
  - A private folder carries the lock of a private file, in the list and beside
    its name in the breadcrumb, and its accessible name says "private folder".
    It sorts by name among the team's.
  - A folder's `...` menu: Select, Edit…, Move to…, Copy link, Copy ID, Delete… .
    Select, Edit, Move, and Delete are for members. Edit, New folder, and Private folder
    open one dialog, with the [color](#folder-colors) beside the name as in the
    List dialog. Editing sends only what changed, so it doesn't undo a
    teammate's change to the other one.
  - Files and folders [move](#moving-within-the-project) by drag and drop or
    from their `...` menu.
  - Members can [select several](#selecting-several) files and folders.
  - An empty folder says "This folder is empty" and offers New document and
    New folder. In a private one it says who sees what is added.
  - When a focused file or folder leaves the page (moved or deleted), focus
    goes to the next item, else the one before, else the search field. After
    New folder in an empty folder, whose button goes away, it goes to the new
    folder. Focus that had moved on to the toolbar or header stays there.
  - A folder that is gone, in another project, or not yours to see shows
    "Folder not found" with a "Back to artifacts" link. Deleting the open folder
    from a search's results leads to the nearest folder left above it instead.
- **Pagination:** the grid and the list load pages as you scroll
  (`convex-helpers/react`'s `usePaginatedQuery`, which pins each loaded page's
  end, so a rerun can't skip or repeat rows across pages; stream pages don't
  record their end the way native ones do). A filtered page reread up to its
  pinned end that runs out of read budget splits, and both halves together
  still reach that end. Sort, owner, type and search run on the server. A
  type filter reads at most 500 rows a page, so a page can come back empty
  with more to read: the page keeps loading and says "No artifacts match"
  only once the list ends.
- **Toolbar** sits under the page header, aligned with the grid, and uses the
  app's standard controls:
  - search on name, on the left, then the menu and New document on one
    row; short of room, search narrows;
  - **Filter and sort** menu: an outline `settings`-size icon button
    (`ListFilter`) with a dot while Type or owner is filtered. Each row
    carries an icon. Its sections:
    - **Layout**: Grid, List, remembered in browser-local preferences;
    - **Type**: All types, Markdown, HTML;
    - **Owner**: Owned by anyone, Owned by you, Team, by others, Team, by
      you, Private. v1 shares with the whole team only, so the labels don't
      say "shared";
    - **Sort by**: Last updated, Date created, Name. While a search runs, the
      section reads "Search results sort by relevance" instead.

    A pick keeps the menu open, so several can change in one go. On mobile
    the menu opens as a bottom sheet (`SheetMenu`), which also stays open.
  - **New document** (Team) as an outline button group whose chevron offers
    Private document and Upload .md or .html.
- **Grid cards** (~11rem wide, 11rem tall) show:
  - type icon and the Resources pill's `md`/`html` badge, plus a lock if
    private;
  - name, up to two lines;
  - "Updated …";
  - the `preview` in muted text, fading out over its last lines.

  Pin and `...` appear on hover, the pin in the card's right corner and `...`
  to its left. A pinned artifact keeps its pin in view, and it doesn't move.
- **List rows** show icon, name, type badge, and lock, and end in the
  relative time. On hover, keyboard focus within the row, or an open menu, the
  time gives way to the row's `...`; the pin sits just before it, in view when
  pinned and on hover otherwise. Touch screens show `...` in the
  time's place.
- **Empty states.** The "No artifacts yet" panel sits 80px below the toolbar,
  centered horizontally. It offers members
  **Write the first document**. A filter or search with no match shows
  an unframed message with **Clear filters** (**Clear search** if only the search
  is set), which resets search, Type, and owner, keeps the sort, and moves
  focus to the search box.
- **The `...` menu:** Select, Pin/Unpin, Move to…, Copy link, Copy ID,
  Delete…. Select, Move and Delete are for members. Delete asks first, since there is no undo, and
  says the artifact's version history and comments go with it.
- **Opening an artifact** uses the existing full-page route. A project
  artifact has no "Back to task" button: the name is followed by an
  "Artifacts" breadcrumb, where a task artifact shows its task ref, and that is
  the way back. On phones, where the name needs the room, a back arrow in the
  type icon's place does it. For an
  artifact in a folder the breadcrumb is the folder's name and opens it. A Markdown
  project artifact also shows its name as a large title above the document,
  below the toolbar: a plain text field (placeholder "Untitled", no
  formatting) bound to the header's name, so typing in either updates both
  and saves once. Enter moves to the document. A new, empty Untitled document
  opens with focus in that title. An artifact that isn't found, or isn't yours to see,
  shows "Artifact not found" with a "Back to artifacts" link.
- **Upload** names the artifact after the file, cut to the 120-character name
  limit without splitting an emoji.
- A card's accessible name is its name, type, and "private" if it is.
- **Images** pasted into any artifact upload against its project
  (`projects/files` takes `projectId` or `taskId`), so project artifacts take
  images too.
- **HTML artifacts** open on the full page read-only, as on a task: they are
  renamed there, their content changes through the CLI or MCP, and they take
  no comments ([task artifacts](task-artifacts.md)).
- OS-2860 shipped search, the layout toggle, Type, Sort, New document, and
  Upload; OS-2861 the owner filter, Private document, the lock, and the
  header's Private/Team menu. Viewers see no create actions. OS-2863 added
  pins and the `...` menu with Pin/Unpin and Copy ID. Delete… followed the
  epic's first PR.
- **The header** shows the Private/Team menu (owner only) as the first
  control of its right-hand group, then pin, comments, and the `...` menu
  ([task artifacts](task-artifacts.md#task-sidebar-behavior)). Members
  get Move to… in that menu and Delete… at its bottom; everyone gets Copy link.
  Deleting from the full page goes to the Artifacts page (the artifact's
  folder, if it has one) before the delete is sent, so the page never shows "Artifact not found".

### Selecting several

OS-3503. Members select files and folders in the grid and the list, and move or
delete them together. Viewers can't select. With nothing selected the page looks
as it did before.

- **With a mouse**, as on the task table: Cmd or Ctrl click adds or removes an
  item, and Shift click selects the range from the first one. An item's checkbox
  does the same, and drags the item like the icon under it. It takes the icon's place on hover and keyboard focus, and on
  what is selected. Every other item keeps its icon while something is selected:
  it tells a folder from a file, and its color finds the folder to drop on. A
  plain click still opens the item. So for members Cmd click no longer opens a new tab. Middle click and the
  browser's own menu still do.
- **With the keyboard:** Shift + an arrow moves focus to the next or previous
  item, in reading order in the grid too, and selects from where the selection
  started to there. With nothing selected, it starts at the focused item. On the
  toolbar, an item's own buttons or another control the keys do nothing. Space on a focused
  checkbox toggles it. Escape clears the selection, and Cmd/Ctrl + Backspace
  opens the delete confirm. None of them work in a text field or while a dialog
  or menu is open.
- **On touch** there is no hover, so **Select** in an item's `...` menu starts.
  While something is selected, a tap selects instead of opening, and what is
  selected shows its checkbox. So does one that a tablet's keyboard focuses.
- **Toolbar.** The task table's floating toolbar (`SelectionToolbar`) shows from
  the first selected item, with "3 selected", **Move to…**, **Delete**, and
  **Clear selection**. On phones it sits above the bottom navigation. Above 100
  items Move and Delete look off, but the keyboard still reaches them: their
  tooltip says why, and a click does nothing but say it in a toast. So do
  Cmd/Ctrl + Backspace and a drag of more than 100, in the same words. The bar is a `toolbar` and its count a live region, so a screen
  reader hears it. On screens narrower than 1088 px toasts rise above the bar
  (`globals.css`), for the task table too: what a move left out is still selected.
- **The `...` menu of a selected item acts on all of them**, as a drag of one
  does: it says "Move 3 selected to…" and "Delete 3 selected…". From the keyboard
  the toolbar is at the end of the page; this is two Tabs away. The menu's other
  actions, and the menu of an item outside the selection, act on that item alone.
- **What ends it.** Opening another folder clears the selection. An item that
  leaves the page, by a filter, a search, or a teammate's move, leaves the
  selection too, and is not selected again when it comes back. While a filter or
  search still loads, nothing is dropped.
- **Delete** asks once and counts: "Delete 3 files and 1 folder?" It says what
  goes with the files, that only empty folders are deleted, and that it can't be
  undone. The dialog waits for the answer. What couldn't be deleted stays
  selected, and one toast says how many and why, as for a
  [move](#several-at-once).
- After Clear selection, focus goes back to the item the selection started from.

## Threads

A message references artifacts by ID (`cliMessages.artifacts`, OS-3036): the
runtime prompt gets one `artifact(convoy): <id> <name>` line per artifact,
never its content, and the agent reads it with `convoy artifacts get <id>`.
Storage, the prompt line, pills, and the drop are in
[task artifacts](task-artifacts.md#task-sidebar-behavior).

- **`@` in the thread composer** lists an Artifacts section right after
  Attachments (OS-2865), and `@art:` lists it alone
  ([filters](cli-composer-file-mentions.md#filters-os-3439)), in this order:
  1. artifacts of the task attached to the draft, then of the thread's task
     (`associatedTaskId`), so a reply finds them without re-attaching it
     (OS-3439). An artifact on more than one list shows once, at its first
     place;
  2. the project's pinned artifacts;
  3. the other project artifacts: the most recently updated with no query,
     the server's name search with one.

  A row shows only if its name contains every word of the query. That holds
  for project rows too: the last search's page stays up until the next one
  arrives, and its rows must not answer the new query. The arrow keys pick a
  row, not a position: when rows arrive late or a search reorders them, the
  row you moved to stays highlighted for that query and Enter still picks it.
  Until you move, the first row is highlighted. The section shows at most 8 rows. Picking one
  replaces the query with an inline `@name` pill and a space, like a file.
  The message text keeps `@name`. The composer also attaches the artifact by
  ID above the draft. You can mention it again without attaching it twice.
  Editing the text and removing the attachment are independent. An eleventh
  distinct artifact leaves the query in place and shows the limit toast.
  Older CLIs get the existing warning. This editor change needs no CLI command. A row already attached says
  "Attached" with a check instead of its source hint, and sorts to the end
  of the section before the 8-row cap, so the highlight starts on a row
  Enter can attach and attached rows never crowd one out.

  Like Files, the section holds its place while its lists load: with no rows
  yet it shows "Searching artifacts…", then "No artifacts found" (or the menu's
  one "No results found" when nothing else matches), and it keeps
  the menu open with the agent offline. Enter waits instead of sending
  the raw `@query` while the open menu has nothing to pick; Tab waits only
  until the searches end
  ([keyboard rules](cli-composer-file-mentions.md)). Both wait instead of committing a
  lower row while a section above the highlighted row (Artifacts or Files)
  has no rows yet and is still searching. A row the user moved to with the
  arrow keys still wins while it shows, Shift+Enter (Enter on touch) still
  adds a line, and Escape closes the menu so Enter sends. A query with
  nothing to search (`@./`) shows no section, even when an artifact's name
  contains it. The section is absent wherever
  the composer takes no artifact drops (edit-resend, disabled attach
  controls).
- **Private artifacts** appear only to their owner: the queries hide other
  members' private artifacts, and `requireMessageArtifacts` rejects them on
  send. Shared threads are read-only
  ([cli-thread-sharing.md](cli-thread-sharing.md)), so the sender is always the
  thread owner and the agent can read what they attach.
- **Reads:** the queries subscribe only while an `@` query searches artifacts,
  with one task query per distinct task. The
  pinned list is the sidebar's own subscription, so it costs nothing extra.
  The project search waits 200 ms after the last keystroke. It is skipped
  when task and pinned matches already fill the 8 rows, since a search reads
  up to 100 matches per visibility, and for a query with no letter or digit
  (`@./`), which has nothing to search.
- Picking from `@` has no CLI command: an agent names an artifact by its ID
  in the message text.
- Dropped from this slice: Send to thread from the artifact menu, and sending
  a project artifact's open comments to a thread. The artifact sidebar with
  its own thread composer and past threads is described
  [below](#artifact-sidebar).

### Artifact sidebar

OS-3074. The artifact full page gets a details sidebar like the task page's
Properties: the artifact's details, a composer that starts a thread with the
artifact attached, and the threads about it. Mockup:
`/playground/artifact-sidebar`.

**A thread's artifact.** `cliThreads.attachedArtifactId` (optional) names the
artifact a thread is about. The first message that carries artifacts fills
it with its first artifact, and nothing replaces it later. Other artifacts in
that message or later ones stay only in `cliMessages.artifacts`. The send
mutation that checks `artifactIds` (`requireMessageArtifacts`) sets it, so a
new thread's first message and a reply in an older thread work the same way.
A fork copies it, as it copies `attachedPullRequest` and `attachedIssue`. The
field is optional and nothing is backfilled: threads from before it simply
don't list. Widening change, no upgrade stop.

The index is `by_project_attachedArtifactId_deleted_inline_lastActivity`
(`[projectId, attachedArtifactId, isDeleted, inlineForkOf, lastActivityAt]`), project-led
like the PR and Issue ones, so it finds every member's threads. A message
can only reference an artifact of the thread's own project, so `projectId`
is always the artifact's project.

**Which threads list.** `listByAttachedArtifact` reads the index and filters
like `listByAttachedPullRequest` (`listVisibleAttachedThreads`): your own
threads, and teammates' threads shared with you, with the owner's name. A
shared thread opens read-only. A teammate's thread that isn't shared with you
doesn't appear, so its title never reaches you. Newest activity first, at
most 100 rows. The query returns nothing when the caller can't read the
artifact (`getReadableArtifact`), so a private artifact's threads list only
for its owner. Unlike the PR and Issue queries it takes `apiKey`, for the CLI.
A deleted artifact lists nothing; its threads keep the ID.

**Layout.** On a wide page the sidebar is a docked rail beside the
document with its own scroll. A Properties header row tops it, its bottom
border level with the editor toolbar's, like the Comments rail. Its left edge
drags to resize it, 320 to 720px (28rem by default), always leaving the
document 360px. The page remembers the width (`artifact-details-width` in
local storage). A Details button in the artifact header hides
and shows it, and the page remembers the choice (`artifact-details-open` in
local storage). On a narrow page (mobile) the document fills the page and
Details opens the same content in a drawer
([narrow layouts](../guidelines/frontend-development.md#narrow-layouts)).
This slice is the full page only. The task sidebar's artifact panel, which is
already narrow, gets the Details button and the drawer later.

**Details.** Label and value rows, like the task's Properties:

- Type: Markdown or HTML.
- Owner: the creator (`createdBy`).
- Visibility: project artifacts only. A task artifact is always the team's.
- Task: task artifacts only, from the task the page already loads.
- Updated: "2h ago by Pavlo". The name is `updatedBy`, the person, also for
  an agent's write; which agent wrote it is recorded, not shown
  ([agent-attribution.md](agent-attribution.md)). An agent write shows the
  agent avatar, as elsewhere. Clicking the row opens version history.

There is no version count. Nothing stores it, and counting means reading
every `artifactVersions` row of the artifact, a number that grows with every
edit. The History button already opens the list.

**Composer.** `TaskThreadComposer` with the artifact's pill locked, as it
locks a task, PR, or Issue pill. Its draft is keyed `artifact:<id>`. It
offers no workflows, because a run would drop the artifact. Sending starts
the thread with the artifact in its first message, which fills
`attachedArtifactId`, and the new thread tops the list.

**Thread list.** Below the composer, each thread is a card like the threads
in a task's activity log (`TimelineThreadRowCard`). It shows the status,
the agent, and the age, plus the owner's name on a teammate's shared thread.

**Reads.** One subscription, `listByAttachedArtifact`. Like the PR list it
reruns when one of the listed threads changes. Owner, Updated, and the task
come from the artifact and task the page already subscribes to: the web's
artifact read (`getTaskArtifactSafe`) adds `createdByUser` and
`updatedByUser`, one user read each, and the last write's attribution for
the agent avatar.

**CLI.** `convoy artifacts threads <id>` lists the same threads: ID, status,
owner name on a teammate's thread, and title, newest first. Starting a thread
about an artifact needs no new command, because a message names the artifact
by ID. No MCP tool: an agent with the ID can already read the artifact, and
nothing so far needs the list without a shell.

## Agent defaults

When `create` gets no explicit target:

1. If the thread has an attached task, the artifact goes on that task.
2. Otherwise it becomes a **Private** project artifact owned by the agent's
   user.

The server decides from the signed thread context the agent's `convoy` command
or MCP call carries ([agent-attribution.md](agent-attribution.md)): the
thread's `associatedTaskId`, if that task is live, else the thread's project.
The default needs that context, so it needs `THREAD_CONTEXT_SECRET` on the
backend (self-hosted `start.sh` sets one). Without a thread context, as for a
person at a terminal or an MCP client outside Convoy, `create` needs a task or
a project; the CLI says so before calling the server. A visibility with neither
also needs one; the CLI and MCP treat `--private`/`--team` and `visibility` as
naming the configured project.

Tool descriptions tell the agent to pass the task when the user mentions one,
and to pass `project` to create a project artifact in a thread that has a task.

## CLI

`convoy artifacts` is the full surface. `convoy tasks artifacts` stays as an
alias for existing scripts.

- `list [--task <ref>] [--folder <folderId>] [--private|--team]`
- `get <id> [--version <versionId>]`
- `create [--task <ref> | --project] [--folder <folderId>] [--private|--team] --name … (--content … | --content-file …) [--content-type markdown|html] [--preview …]`
- `update <id> [--name …] [--content … | --content-file …] [--preview …] [--private|--team]`
- `--preview` is rejected for Markdown artifacts, whose preview is derived.
- On `create`, `--project` takes an optional value (`--project [id]`), so a
  bare `--project` parses before the next option. Every other command still
  needs the value. A bare `--project` keeps a project named earlier, before
  the subcommand or on it (`--project OTHER … --project`). An empty value
  (`--project ""`, `--project=`) fails instead of meaning the configured
  project. With a task (`<taskId>` or
  `--task`), `--project` only scopes the ref as before. Without one, it names
  the project the artifact goes to: the configured project when bare.
- `create` with neither a task nor `--project` follows the
  [agent defaults](#agent-defaults). `--private` or `--team` without a task
  means `--project`; on a task, `--private` fails.
- `list` without a task reads every page of the "Owned by anyone" list.
  `--private` lists only your private artifacts and `--team` only the team's;
  neither combines with a task.
- Text output marks a private artifact with `private` in `list`, and `get`,
  `create` and `update` print where it lives: its task, or a Team or Private
  project artifact.
- `upload-image` still takes a task: project files belong to the project, so
  any task of it works for a project artifact's images.
- `replace <id> …` (unchanged rules)
- `move <id...> (--to-task <ref> | --to-project | --to-folder <folderId> | --to-root)`.
  `--to-project` leaves a project artifact in its folder; `--to-root` takes it out.
- `pin <id>`, `unpin <id>`
- `versions <id>`, `restore <id> --version <versionId>` (OS-2864). `get
  --version` prints that version's name and content.
- `delete <id...>`
- `move`, `delete`, `folders move`, and `folders delete` take up to 100 IDs
  (OS-3503). One ID calls the same mutation and prints the same output as
  before. [Several](#several-at-once) print what went and what stayed, as
  `{ moved, failed }` or `{ removed, failed }` with `--json`, and the command
  exits 1 if anything stayed. Files and folders have their own commands, so one
  call can't mix them.
- `threads <id>`: the threads about the artifact ([artifact sidebar](#artifact-sidebar)).
- `folders list [--parent <folderId> | --search <text>]`, `folders create --name <name>
  [--parent <folderId>] [--color <hex>] [--private]`, `folders update <folderId>
  [--name <name>] [--color <hex> | --clear-color]`, `folders delete <folderId...>`
  (OS-3495), and `folders move <folderId...> (--to-folder <folderId> | --to-root)`
  (OS-3496). `update` replaced `rename` before either shipped and, as for Lists,
  needs at least one change (OS-3509). `list` shows one level; without
  `--parent`, the root's folders. It marks a private folder with `private` and
  ends a colored one's line with the color. `--private` (OS-3497) is for a folder at the root; with
  `--parent` a folder has its parent's visibility anyway, and `--private` in a
  team folder fails. `list --search` (OS-3501) finds [folders by
  name](#searching-folders) in the whole project, so it doesn't combine with
  `--parent`. Each line ends in where the folder is, `in Design / Q3` or `at the
  root`, and `--json` has the `path`.
- `create --folder` means a project artifact in that folder, Team unless
  `--private` or the folder is private, and takes the folder's project when no `--project` names one.
  `list --folder` lists the files directly in it. Neither combines with a
  task. Without `--folder`, `list` still covers the whole project, and a
  nested artifact's line ends in `folder=<id>`.
- `list --folder` and `folders list --parent` fail with "Folder not found" for
  a folder that isn't there; an empty list means an empty folder.

## MCP

Task and project artifacts share one set of tools. Each is listed under its
new name and, for existing configs, its old `*_task_artifact*` name
([mcp-server.md](mcp-server.md#artifact-tool-names)).

- `create_artifact`:
  - `taskId` becomes optional;
  - adds `project: boolean`, `visibility`, and `preview` (non-Markdown only);
  - follows the agent defaults above.
- `list_artifacts`: without `taskId` it lists the project artifacts the
  caller can see.
- `get_artifact` adds `versionId`.
- `update_artifact` adds `visibility` and `preview`.
- `list_artifacts` returns `preview` in each summary that has one, so
  agents can scan artifacts without fetching content.
- `move_artifact`: `taskId: null` moves to the project. `folderId` moves to a
  folder, or to the root with null, and needs no `taskId` (OS-3496).
- `move_artifact`, `delete_artifact`, `move_artifact_folder`, and
  `delete_artifact_folder` take one ID, or up to 100 as `artifactIds` or
  `folderIds` (OS-3503). Passing both, or neither, is invalid. One ID answers as
  before. [Several](#several-at-once) answer `{ moved, failed }` or
  `{ removed, failed }`, and the call succeeds even if some items stayed. No new
  tools: each one would add to every agent's context.
- OS-2860 shipped `create_artifact`'s `project` and `preview`, `preview` on
  `update_artifact`, and the project list, which returns its first 100
  artifacts. OS-2861 added `visibility` to both, which on create implies
  `project`, and the agent default when neither `taskId` nor `project` is
  passed.
- New tool: `list_artifact_versions { artifactId }`, the first 100
  versions without content (OS-2864, with `versionId` on `get_artifact`).
- Folders (OS-3495): `list_artifact_folders { parentId?, search? }`,
  `create_artifact_folder { name, parentId?, visibility?, color? }`,
  `update_artifact_folder { folderId, name?, color? }`, `delete_artifact_folder { folderId }`. `create_artifact`
  and `list_artifacts` take `folderId`, and summaries carry it. Listing a
  missing folder fails, as on the CLI. OS-3497 added `visibility` to
  `create_artifact_folder` and to each listed folder. OS-3509 added `color` there
  and to `update_artifact_folder`, where null clears it. OS-3501 added `search`, which
  [finds folders by name](#searching-folders) in the whole project and gives each a
  `path` of the folder names above it. It doesn't combine with `parentId`. OS-3496 added `move_artifact_folder
  { folderId, parentId }`, with null for the root. It is its own tool, like
  `move_artifact`, so a rename and a move can't half succeed. `create_artifact` with a `folderId` and
  no `projectId` uses the folder's project. A team
  Space's agent gets no folder tools and no `folderId` argument: its key can't
  list project artifacts either.
- **No MCP tools for pins or restore.** Pinning arranges the sidebar for
  people, and restore is a human decision after reading history. Both stay
  CLI and UI only (hard rule 19 reason).

## Notifications

Comments on project artifacts notify the artifact owner and everyone who
commented in that comment thread, minus the actor. The type is new,
`artifact.commented`, using the same preferences, coalescing, and snapshot
rules as task events ([notifications.md](notifications.md#artifact-comments)).
A comment on a private artifact notifies nobody: only its owner comments
there. A recipient who has lost project access sees a "No access" row. The row opens the artifact on the comment.

No CLI command: notifications are read in the app, and `convoy` comment
commands already emit the event through the same mutations.

## Out of scope (v1)

- Public links, and sharing with a chosen set of users (v2).
- Artifact links: a task listing a project artifact without owning it. An
  optional follow-up; it adds a join table and link chips.
- Per-user pins (a `userId` on `artifactPins`).
- Search over artifact content, and artifacts in the command palette (OS-2858).
- Live co-editing; descriptions come first in OS-2849.
