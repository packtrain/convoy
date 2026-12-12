# Task page

OS-2887. A task has its own page, the way a pull request has the PR reader. It
shows one task, its parent and its subtasks. It never loads the task's List.
Clicking a row inside a List or Board still opens the side panel
([task-deep-links.md](task-deep-links.md)).

## URL

- `/o/:org/:alias/tasks/:ref`, built with `appRoute.task(org, ref)` or
  `appRoute.projectTaskPage(org, alias, ref)`.
- `?artifact=<id>` opens one of the task's artifacts beside it, as in the panel.
- The ref is matched case-insensitively. An unknown ref, a ref from another
  project, or a project the viewer cannot see shows "Task <REF> not found"
  with a link back to the project.
- The tab title is `<REF> <task name> · Convoy` once a loaded page shows the
  task. Moving between task pages inside the app keeps the route's
  `<REF> · Convoy`, since Next applies route metadata after the page renders.
- The app sidebar highlights the task's project, as on the artifact page. It
  does not highlight a List: the URL carries no List ref, and finding it would
  need a read.

## Entry points

Direct links open the page:

- "Copy link" and "Open in new tab" in the task menus.
- Notifications, in the inbox and in toasts.
- Task URLs the MCP server teaches agents to write, and `create_task`'s
  `taskUrl` and `taskPath`.
- Every other `appRoute.task` link: task chips in the PR reader, the Issues
  page and the issue reader's Task row, task refs in GitHub markdown, the
  "Tracked in Convoy" back-link on GitHub, Recurrence links to tasks that are
  not loaded, and task links in the thread composer.
- The panel header's "Open full page" button, in the List, the Board, and the
  thread task pane.

In-place opens keep the panel: rows in the List and Board, `?task=<REF>` URLs,
and task links in thread messages, which open in the thread's task pane
([cli-thread-message-links.md](cli-thread-message-links.md)). Old `?task=`
links keep working.

No `convoy` CLI command is added: this is a view. The CLI prints no task URLs
of its own; the MCP `taskUrl` above covers agents.

## Layout

Modeled on the PR reader, without its PR list on the left:

- **Header**: a breadcrumb (the task's List, or Archived, then the parent's
  ref, then this ref), then Mark complete (Unarchive on an archived task),
  "Open threads page", and the task menu. There is no close button.
- **Main column**: the title (an sr-only `h1` carries the name, since the
  title is an editor; the ref is only in the breadcrumb), then the description
  without the panel's “Description” heading (also omitted while loading),
  then artifacts, attachments and Checks (Resources), then Subtasks
  (Occurrences on a Recurring task), as in the panel, then the activity timeline with its composer.
- **Subtasks** show cards below a 448px section and the table from 448px
  (the panel keeps its 768px rule and none of the page-only changes below).
  Below the 896px container query the table is compact: its fixed
  columns take about 230px and names keep at least 150px, so it fits from
  about 380px. The page's main column is 464px or wider in both layouts once
  the container is 480px, so desktop shows rows that reorder and nest by drag. The subtask table is
  its own `@container`, so its compact columns follow the section, not the page.
  Subtask rows hide the due date column. The table spans the section's width,
  matching the Activity divider, and the add row has no bottom border since
  that divider follows.
  Phones get cards: direct subtasks with their progress (`1/3`). A card opens
  that subtask's page, which lists its own subtasks.
- **Right column** (20rem, from a 56rem-wide container): the task's
  properties, the same rows as the panel. Narrower, they follow the subtasks
  under a "Properties" heading, so a direct link opens on the description. On mobile the page leaves room
  for the floating nav at the bottom.
- Artifacts open in a panel on the left half of the page. On mobile they open
  in the drawer, as from the panel.
- Subtask cards and the Parent row are links to the task page, so Mod-click
  and "Copy link address" work; a Mod-click anywhere on a card opens a new
  tab. A plain click opens that task's page. Subtask table rows (a section of
  448px or more) still open in place, as in the List.
  It renders at once from the subtree already loaded, which holds that row,
  and fills in when its own subtree arrives. Each page starts scrolled to the
  top. There are no J/K next and previous keys: the page has no row order.
- The page mounts `AgentAutomationProvider`, so delegating to an
  automation-enabled agent from here starts the flow, as in the List
  ([agent-automation.md](agent-automation.md)).
- Deleting or archiving the page's own task replaces the page with its List
  (Back skips the gone task) and shows the skeleton until the List commits;
  the undo toast stays. Deleting several subtasks at once deletes their subtasks too, with
  the same undo toast (the panel asks first).
- While loading, the skeleton keeps the header, title, Description, Resources, Subtasks
  rows and properties column in place.

## Data

`tasks.core.getSubtree({ projectId, ref })` returns the rows in
`listByProject`'s shape:

- The parent if there is one, the task, then its descendants level by level.
  Deleted rows are skipped.
- Descendants match the task's archive state: an active task skips archived
  subtasks, as the active List does, and an archived task brings its archived
  subtree.
- Same auth and `TASK_VIEW` check as `listByProject`; any failure returns `[]`.
- Cost: one index read for the ref (two for an archived task: active, then
  archived), one for the parent, and one
  `by_parent_and_isDeleted_and_rank` read per task in the subtree. A change to
  any of those rows re-runs it. Edits elsewhere in the List do not.

`useTasks(projectId, "active", "all", null, ref)` reads the subtree instead of
the List, so the page has the same mutations, tree and input state as the
panel, with no List subscription. Every optimistic update in
`lib/tasks/hooks/tasks/internals/*-mutations.ts` patches whichever rows the
hook reads (`TaskRowsCache` in `query-state.ts`). On the subtree, a new task
is added only under one of its rows. A duplicate of the page's own task is
not added: the copy is its sibling, outside the subtree, and shows in the
List. A List move changes nothing optimistically. The page passes `"active"` for the optimistic semantics:
archiving drops rows, unarchiving keeps them.

## Acceptance

- `/o/acme/WEB/tasks/WEB-12` shows the task, its parent in the breadcrumb, and
  its subtasks with their progress, with properties on the right.
- Editing a subtask's status in the page's subtask table updates at once.
- Clicking a subtask opens `/o/acme/WEB/tasks/<subtask ref>`.
- "Open full page" in the List's panel opens the page for that task.
- Copy link copies the page URL.
- Deleting the page's task goes to its List with the undo toast.
- `/o/acme/WEB/tasks/WEB-999999` shows "Task WEB-999999 not found".
