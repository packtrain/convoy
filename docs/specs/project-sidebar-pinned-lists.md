# Project Sidebar Pinned Lists Specification (OS-978)

Admins can pin project Lists to the sidebar so any member can jump straight to
a List without going through the project's default view.

## Scope

- Backend: `apps/web/convex/tasks/lists.ts` (`api.tasks.lists.{pin, unpin,
  pinSystemList, unpinSystemList, listSystemLists,
  listPinnedForOrganization}`).
- Sidebar: `apps/web/components/blocks/sidebar/nav-lists.tsx`
- Pin actions UI: `apps/web/components/blocks/project/task-lists/task-list-row.tsx`
  via `task-list-management.tsx`
- Related specs: [task-lists.md](task-lists.md),
  [permissions-system.md](permissions-system.md),
  [app-sidebar.md](app-sidebar.md)

## Storage Model

- Persisted Lists: pin state lives on the `taskLists` row: `isPinned`,
  `pinnedAt`, `pinnedBy` (all optional; absent means not pinned).
- System Lists (Backlog): system Lists are virtual and have no `taskLists` row,
  so their pin state lives embedded on the owning project document in
  `projects.pinnedSystemLists` — an array of `{ key, pinnedAt, pinnedBy }`
  (`key` is the stable system-List key, e.g. `"backlog"`). The array is tiny and
  bounded by the system-List catalog, so storing it on the project doc is safe.
- Pins are per project, not per user: pinned Lists render the same for every
  project member.
- Pin order from the server: system Lists (Backlog) first, in their own
  chronological pin order, followed by persisted pins in
  shared List order (`taskLists.rank` ascending, pre-sorted by the
  `by_project_and_isPinned_and_rank` index). Pinning records `pinnedAt` for
  audit/history, but persisted pin display order follows the List rank set in
  Project Settings -> Lists.

## Permissions

- Pinning and unpinning require `list:pin` (`ProjectPermission.LIST_PIN`),
  granted only to `project-admin`. An org owner/admin needs that project role;
  org role alone does not grant it (OS-1536).
- `list:pin` is intentionally separate from `list:manage`, which plain members
  also hold.
- Viewing pinned Lists requires only `project:view`.

## Rules

1. Pinning an archived List is rejected ("Archived Lists cannot be pinned").
2. A project can have at most 20 pinned Lists (`MAX_PINNED_TASK_LISTS`).
3. `pin` and `unpin` are idempotent no-ops when the List is already in the
   requested state.
4. Archiving a List removes its pin in the same patch. Unarchiving does NOT
   restore the pin.
5. Deleting a List needs no extra cleanup (pin state lives on the deleted row).
6. A default List may be pinned like any other active List.
7. The Backlog system List is pinnable via `pinSystemList`/`unpinSystemList`
   (keyed by `projectId` + system key, not a List id). It shares the same 20-pin
   budget as persisted Lists (`assertPinnedTaskListLimit` counts both), and
   pin/unpin are idempotent no-ops when already in the requested state. Other
   system Lists (e.g. Archived) are not pinnable today.
8. A new project starts with Backlog and Inbox pinned (OS-2191), pinned by its
   creator, so the sidebar shows them without opening the project. Admins unpin
   them like any other pin. The OS-842 Inbox backfill also creates its Inbox
   pinned.

## Sidebar Behavior

- The sidebar shows the pinned Lists of the
  [current project](app-sidebar.md#current-project) in a **Lists** group. The
  [default view list](task-lists.md#default-lists) comes first, then the
  server's order.
- When the default view list isn't pinned, it still leads the group under its own
  name and color, so every project has a way to its tasks. Projects created
  before OS-2191 have no pins. The row has no `+` or `...`. A project without
  a default view list shows a **Tasks** row instead.
- The sidebar subscribes once per organization via
  `api.tasks.lists.listPinnedForOrganization`, which returns pinned Lists grouped by
  project, only for projects the caller can view, and only for projects with at
  least one pinned List. Switching projects therefore reads nothing. Each entry
  is a discriminated union (`type`): persisted Lists carry the full public List
  shape (`type: "list"`); system Lists carry a thin
  shape (`systemTaskListPublicValidator`). Both say which defaults they hold.
- Each row links to the project's task view with `?list={ref}`, resolving
  that List's own default view when it has one and falling back to the project
  default (built with `projectEntryTarget`). A pinned List whose default is
  Board links to the kanban route with its grouping. Backlog has no List row
  and always inherits the project default.
- The unpinned default row has no `list` param and resolves that List's own view,
  carried on the project row as `defaultListView` by
  `api.projects.core.listByOrganization`. The same row's `defaultViewList`
  carries that List's `type`, `ref`, `name` and `color`.
- A row is current when a task view (Table or Board) of the project is on
  screen and the `list` param matches its ref. The default view list's row, pinned or
  not, is also current without a `list` param.
- The group's `+` (`list:manage`) opens the create List dialog. The new List
  opens right away in the view it was given, because a member who can't pin would not see it in the
  sidebar.
- Hovering or focusing a row shows its actions:
  - `+` adds a task to that List (`task:create`).
    The mobile menu leaves it out, since the bottom nav bar has a create button.
  - `...` has the same items and rules as List management rows (Edit, the two
    default shortcuts, Pin/Unpin, Archive, Delete), from the shared `TaskListActionsMenu`
    and `useTaskListActions` under `components/blocks/project/task-lists/`. On a
    phone it is always visible.
  - Backlog's `...` has the two default shortcuts and Unpin. A member who can't
    pin gets it without Unpin.
- While the pinned query loads, a placeholder label and two placeholder rows
  hold the group's place.

## Drag & Drop Tasks onto Sidebar Lists (OS-979)

- Tasks dragged from the task table (single or multi-selection) can be dropped
  onto sidebar targets:
  - a pinned List: moves the dragged tasks to that List;
  - the unpinned default row: moves them to the default view list (skipped when
    the project has none).
- Targets accept only drags carrying tasks of their own project (gated via the
  project-scoped drag MIME type, see
  [task-table-drag-and-drop.md](task-table-drag-and-drop.md)). Cross-project
  drops are therefore impossible; the backend additionally rejects target
  Lists outside the tasks' project.
- The currently viewed List is not a drop target (dragged tasks always come
  from it): the highlighted row rejects drops. Moving a task into its own List
  would still clear its section and parent.
- The hovered target highlights (`bg-sidebar-accent` + ring) while a matching
  drag is over it; non-matching drags produce no highlight and no drop.
- Drops call the existing `tasks.moveToList` mutation with the dragged root
  task ids and the row's `listRef`.
  Success shows a toast with the count and target List name; failures surface
  the server error as a toast.
- Drops are optimistic: moved tasks are removed from cached task-list views
  immediately (except views of the target List), so the drag-source table
  updates without waiting for the server.
- Multi-select drags move the selected root tasks; descendants follow their
  parent server-side. Dragging an unselected row moves only that task.
- Desktop-only: mobile long-press drag does not reach sidebar targets.
- Implementation: `components/blocks/sidebar/use-sidebar-task-drop.ts` and
  `lib/tasks/task-drag.ts`.

## Pin/Unpin UI

- Entry points: a hover-revealed direct button immediately to the left of the
  List row `...` menu in List management (settings dialog and the header List
  picker), the explicit-save checkbox in the persisted List create/edit dialog,
  and the `...` menu item after the default shortcuts, in the sidebar too.
- Labels/icons: `Pin to sidebar` (`Pin`) when unpinned, `Unpin from sidebar`
  (`PinOff`) when pinned. The direct button uses row-specific accessible names
  such as `Pin Sprint 1 to sidebar` and `Unpin Sprint 1 from sidebar`.
- The buttons and menu items are shown only to users with `list:pin` (via
  `useProjectPermissions().canPinLists`) and only for non-archived Lists.
- The create/edit dialog checkbox is also shown only to users with `list:pin`
  and only for non-archived persisted Lists. It starts checked when creating,
  and a checked create pins the new List in the same mutation; editing a List pins or unpins it when
  the saved checkbox value changes.
- Backlog's row in the header List picker has the same pin button and `...` as a
  List row, from the same `rowActions`. Its pin and default state comes from
  `api.tasks.lists.listSystemLists`. Pickers with `showRowActions={false}`, such as
  task-detail List assignment, show neither.

## Acceptance Checklist

- Project-admin can pin/unpin; member, viewer, and an org owner/admin with no
  project row never see the menu items, and direct mutation calls are rejected
  for them.
- Pinned List appears in the sidebar for every member of the project.
- Clicking a pinned List navigates to the project list view with `?list=REF`
  and the row highlights.
- Archiving or deleting a pinned List removes it from the sidebar; unarchiving
  leaves it unpinned.
- The 11th pin attempt is rejected with a clear error.
