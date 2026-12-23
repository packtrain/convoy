# Task auto-archive

OS-922. A project can archive its closed tasks (Done or Canceled) on its own,
a set number of days after they close. It is off until a project admin turns it
on.

## The setting

- `projects.autoArchiveDays` is a whole number of days, 1 or more. Absent means
  never. A day is 24 hours.
- `projects.core.update` sets it, with the same rights as any project edit
  (`requireProjectAdministration`, `PROJECT_UPDATE`). `null` clears it and a
  missing argument keeps it. Fractions, zero, negative numbers and numbers past
  2^53 throw.
- The setting covers every List in the project.
- A changed setting applies from the next daily run, also to tasks that were
  already closed. If a task closed 45 days ago and the admin changes 90 days to
  30, the next run archives it.
- Raising the number or choosing Never brings no task back.

## The timer

`tasks.autoArchiveFrom` (optional Unix ms) is when the wait began. It is
separate from `closedAt`, which stays the date reports use
([task-closed-at.md](task-closed-at.md)). `insertTask` and `patchTask` own both
fields, also while the setting is off, so turning it on needs no rewrite.

| Change | `closedAt` | `autoArchiveFrom` |
|---|---|---|
| Created as, or moved to, Done or Canceled | now | now |
| Done to Canceled, or back | now | now |
| Reopened | cleared | cleared |
| Unarchived or Undo, while closed | kept | now |
| Restored from the trash, while closed | kept | now |
| Closed subtask that becomes top-level: moved out, archived alone, or its parent deleted without it | kept | now |
| Unarchived or restored while open | none | none |
| Any other edit, or archive | kept | kept |

It does not matter who archived the task. Someone who brings a closed task back,
or moves a closed subtask to the top level, wants to see it, so it waits the full
interval again. A move to another parent keeps the timer.

A task closed before `closedAt` existed has no known date. The daily run does not
pick it until it gets a timer from one of the changes above. An archived parent
still takes it along.
The (i) popover on the settings row and the public docs say so.

The field is internal. `enrichTasksWithUserDetails` drops it from task payloads.

### Backfill

`migrations.backfillAutoArchiveFrom` copies `closedAt` to closed tasks that have
no timer. It keeps a timer that a restore already set, leaves unknown dates
unset, and does not touch `updatedAt`. It is part of `runAll`
([automatic-migrations.md](automatic-migrations.md)). The setting is off
everywhere at first, so the daily run finds nothing before the backfill ends
unless an admin turns it on within those minutes. Batches hold 7 tasks, because
a task can be close to 1 MiB. A task the backfill has not
reached yet waits for the next run.

## Which tasks

The daily run picks tasks that are not deleted, not archived, top-level, and
whose wait is over: `autoArchiveFrom <= now - days`. It never picks a subtask,
so a closed subtask under an open parent stays where it is.

Each picked task goes to the Archived List with its whole subtree, open
subtasks included, and every parent link stays. Manual archive does the same
([task-archive-undo.md](task-archive-undo.md)).

An archived or deleted project is skipped. After a restore the next run picks up
again with the original dates, so the time the project was archived counts.

## The daily run

A cron calls `tasks.autoArchive.core.sweep` at 05:07 UTC.

1. `sweep` pages through live projects that have the setting, 8 at a time so
   that very long project descriptions still fit in the transaction, through `by_isDeleted_and_isArchived_and_autoArchiveDays`. It schedules one
   `archiveDue` per project. A project without the setting costs no read.
2. `archiveDue` reads the project again, so a setting changed or an archive made
   during the run applies to the rest of it. It then reads due tasks, longest
   waiting first, through `by_project_deleted_archived_parent_autoArchiveFrom`,
   and archives them in the same transaction.
3. It stops at 50 trees, or earlier when the next tree might not fit in the
   transaction, and schedules itself again. Archived tasks have left the index
   range, so the next batch starts from the beginning, and a doubled or
   overlapping run archives nothing twice.

### Trees too large for one transaction

A tree is archived whole or not at all. Before it writes, `archiveDue` walks the
tree and gives up once the walk has used a quarter of what the transaction may
still read, because patching every row reads the tree twice more. With today's
Convex limits (4,096 queries, 16 MiB) that is about 1,000 tasks or 4 MiB of
task text. On a cloud preview deployment a tree of 700 tasks was archived in one
transaction, and a tree of 1,500 was skipped whole.

If the tree was the first in its batch, no batch can hold it. The run logs its
project and task IDs with `console.error` and goes on behind it: the next batch
starts at the index position after the skipped root (`autoArchiveFrom`, then
`_creationTime` for equal timers), so skipped trees cost later batches nothing.
The next daily run tries it again. Someone can still archive it by hand while it
fits a manual archive, or in parts.

The walk measures itself with `ctx.meta.getTransactionMetrics`, which Convex
added in 1.36. A self-hosted install with an older backend image needs
`docker compose pull` before auto-archive works.

## Who archives

The Project service account, created when a project first has a task to
archive. The member who turned the setting on can leave without stopping it. The
account gains no membership or permission from this. The run is an internal
mutation that picks its own tasks, so it checks none.

`archivedBy` and one activity entry per archived tree carry the account. Task
activity shows it as "Convoy": "Convoy archived this task". The account itself
keeps the name "Project", which Automations and team environments show. The run
emits no `task.archived` event, so it
notifies nobody: turning the setting on would otherwise send one notification
per old closed task at once. Archiving by hand still notifies.

## Web

Project Settings → General has "Auto-archive closed tasks after": Never, 30, 90,
180, 365 days, or Custom with a field for the number of days. It saves with the
page's one Save button, which sends the interval only when it changed. A saved number that is not a preset opens as Custom.
Picking Custom starts from the preset it replaces and moves focus to the number.
The row names open subtasks, because nobody watches the run that archives them.

## CLI

```bash
convoy projects auto-archive <project> [--after <days|never>] [--org <org>] [--json]
```

Without `--after` it prints the setting. `--json` prints
`{ projectId, autoArchiveDays }`, with `null` for never. `<project>` resolves as
in [project-archive.md](project-archive.md#cli). An org admin who is not a
project member can set the interval, but reading it needs membership.

There is no MCP tool. MCP has no tool for any other project setting, and an
agent rarely needs this one.

## Cost

- Per day: one indexed read of the projects with the setting on, then one
  mutation per such project that reads the project and its due tasks.
- Per archived task: about three reads and one write of its row.
- `tasks` has one more index and `projects` has one more. No new subscription.
- Each batch is one transaction, so an open task list re-runs once per batch.
