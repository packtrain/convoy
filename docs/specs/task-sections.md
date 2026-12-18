# Task sections

OS-2137. A section is a named, ordered, optionally colored part of one List.
Sections are separate entities, not tasks: they have no ref, status or
assignee. The prototype it replaces is
[playground-task-sections.md](playground-task-sections.md); shared grouping
rules are in [task-list-grouping.md](task-list-grouping.md).

## Data

- `taskSections` rows store `projectId`, `listKey`, `name`, optional `color`
  and a LexoRank `rank`. `listKey` matches `tasks.listKey`, so the Backlog
  system List can have sections too.
- A project has at most 100 sections across all its Lists, archived Lists
  included. The cap is checked on create and also bounds every section read.
  Names are trimmed, 1–100 characters, and need not be unique. Colors come
  from the extended palette.
- Root tasks have an optional `sectionId`. Subtasks never have one; they
  follow their root. A section must belong to the task's project and List.
- Identical names in different Lists never mean the same section.

## Lifecycle

- Members and admins (`list:manage`) create, rename, recolor, reorder and
  delete sections. Viewers can see them.
- Deleting a section hard-deletes it and clears `sectionId` on every task that
  referenced it, including archived and deleted tasks, in the same mutation.
  Those tasks show under "No section".
- Removing a List deletes its sections.
- Nesting a task under a parent clears its section. Promoting a subtask to a
  root (outdent, archiving it without its parent, or deleting its parent with
  "keep subtasks") gives it the section of its former root.
- Duplicating a root task keeps its section.

## Moving between Lists

- A move to another List clears the section of every moved task: moved tasks
  land in No section.
- Every move ("Move to", "Move to backlog", "Move active to", sidebar drops,
  the task detail List field, CLI, MCP) moves at once, with no section step.
  The move mutation takes no destination section; the menu's section step was
  removed on 2026-12-01, and users regroup tasks in the destination List.

## Grouping

`section` is a grouping value for the list (`listGroupBy`) and board columns
(`groupBy`), including project and List default views. It follows every rule
in [task-list-grouping.md](task-list-grouping.md): group-local creation, header
and row drops, collapse, keyboard navigation and mobile layout.

- Groups are "No section" first, then sections by rank. "No section" always
  shows, even when empty, so tasks can be dropped back into it. Tasks whose
  `sectionId` is unknown to the current List show under "No section".
- Section headers show no task count. Members see an editable name (Enter or
  blur saves, Escape reverts, empty reverts), then on hover an actions menu
  (Move up, Move down, Delete) and a color swatch. Viewers and
  archived pages see a plain name.
- On desktop, members drag a section header by the grip left of its chevron.
  A blue line at the top of a section header means "drop above this
  section"; on "Add section..." it means "drop last". The line shows only
  where the drop changes the order: never on "No section", the dragged
  section, the section right after it, or task rows. Mobile has no grip.
- The list ends with an "Add section..." input for members, and the board has
  the same input after the last column. Enter or blur creates; Escape
  discards. The new section shows at the end right away (optimistic), as
  do renames, recolors, reorders and deletes. A leading "# " is dropped from the name. The list input lines
  up with the section chevrons.
- Typing `# Name` (hash, space, name) in the list's top-level "Add task..."
  row creates a section named "Name" in the current List instead of a task,
  and switches the list to Section grouping. Trailing `#tag` tokens keep
  their task meaning.
- Board section columns use the same name field, menu and swatch, with the
  task count. Dragging a column header reorders sections; "No section" stays
  first and does not drag.
- A List with sections opens in Section grouping when the URL has no
  `listGroupBy`, including when its default view groups by None. A default
  view with another grouping puts it in the URL, so it still wins. Picking No
  grouping writes `listGroupBy=none` and holds for that visit. Archived pages
  and the board never derive it. The page shows its loading skeleton until the
  List's sections load, even over cached tasks, so it never renders ungrouped
  first.
- Switching views or grouping never changes `sectionId`.

## Appearance

Each user picks two settings under Settings → Appearance → Task sections.
They are stored in `userPreferences` and follow the user across devices.
Each setting is a row of cards, one per option. Each card shows a fixed
miniature section in that option; header cards use Tint and color cards use
Compact, whatever the user has picked.

- **Header**: Compact (default) is a 44px row like a task row. Spacious is a
  68px row with a `text-base` title in its bottom 48px. Board columns keep
  their normal header.
- **Color**: Tint (default), Stripe or Dot. Uncolored sections show none.
  - Tint: 8% header background and 4% on every row of the section, subtasks
    and add rows included. Board columns get the 4% tint behind the cards.
  - Stripe: colored name and a 3px left stripe on the header and every row.
    Board columns get a 3px colored top edge.
  - Dot: a colored dot before the name. Uncolored sections keep the dot slot
    so names line up.

Row colors reach rows through `TaskTable`'s `getRowStyle`, applied to the
positioned row wrapper, so hovered and selected rows keep their own
backgrounds on top.

## CLI and MCP

OS-3052. Agents read sections (OS-3101) and assign tasks to them (OS-3102);
managing sections comes in OS-3103.

- `convoy tasks list` / `get` and MCP `list_tasks` / `get_task` / `get_tasks`
  give each root task `section: { id, name } | null`. Subtasks get `null`.
  `null` also covers a `sectionId` the task's List doesn't know. MCP drops the
  raw `sectionId` from task detail; the CLI's JSON keeps it.
- Names come from `tasks.sections.list`, read by the CLI or the MCP handler.
  `listByProject` and `getById`, which the web subscribes to, are unchanged.
  JSON and MCP read once per List that holds a sectioned root task, so
  without one there is no extra call.
- `convoy tasks list` text output reads the listed List's sections once and,
  when it has any, groups the tasks under section headings: "No section"
  first, then sections by rank, a subtask under its root's section. Empty
  groups are left out. When `--status` filters out a subtask's root, one more
  unfiltered `listByProject` call finds it; the root stays hidden. If a
  listed task is missing from that second read, the reads disagree and the
  output prints flat.
  `--archived` and `--recurring` span Lists and print flat, with no sections
  read.
- `convoy sections list [--list <list>]` and MCP `list_task_sections`
  (`listId`) list the List's sections in rank order, empty ones included:
  ID, name and color. Both default to the project's default List.
- A backend that predates the `apiKey` arg on `tasks.sections.list` rejects
  the call. The CLI then prints flat and leaves `section` out, rather than
  reporting No section; other errors still fail the command.

### Assigning a section

- `convoy tasks move <tasks...> --section <section> [--first]` and MCP
  `move_task` with `section` make 1–25 tasks top-level at the end of the
  section, or its top with `--first` (MCP `afterTaskId: null`), in the order
  given. `none` (MCP `null`) means No section.
- `--section` rejects `--after`, `--before`, `--parent` and `--top-level`
  (MCP: `parentId` and a task in `afterTaskId` / `beforeTaskId`): the section
  sets the parent and the place.
- An empty section, and No section, put the tasks at the end of the List's
  top-level tasks, or the top with `--first`. In section grouping that is the
  end or top of the group.
- `convoy tasks create --section <section>` and MCP `create_task` with
  `section` create a root task at the end of the section. Not with a parent.
- `<section>` is a section ID or exact name, matched case-insensitively after
  trimming, in the tasks' List. A name two sections share fails with both
  IDs. A name only another List has fails as "not in this List".
- The CLI and the MCP handler resolve the name with one `tasks.sections.list`
  call; `move` reads the first task first (`getById`) to find its List.
  `none` reads neither.
- `tasks.core.move.toPosition` takes `sectionId` (`Id | null`). It reads the
  section with one `db.get`, then walks index `tasks.by_sectionId_and_rank`
  from the chosen end to the first active root that is not being moved.
  Archived and deleted rows keep their `sectionId`, so the walk skips them.

## Not covered

A per-row "Move to section" menu item, section activity history,
`tasks update --section` (use `move --section`), and managing sections from
the CLI or MCP (OS-3103).
