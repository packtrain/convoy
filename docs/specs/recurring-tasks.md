# Recurring tasks

OS-2506. A Recurring task creates an Occurrence on a schedule and can start a
thread on it. Vocabulary is in [CONTEXT.md](../../CONTEXT.md): Recurring task,
Recurrence, Occurrence, Skipped slot. The model and its rejected alternatives
are in
[ADR 0011](../adr/0011-a-recurring-task-is-a-task-with-a-recurrence.md).

Built in slices OS-2631 to OS-2642. Slice 1 (OS-2631) stores a Recurrence:
the Repeat popup, the sidebar rows Repeat and Next, the table chip, Pause,
Resume, Remove repeat, and `convoy tasks recurrence set | pause | resume |
remove`. Slice 2 (OS-2632) adds the lifecycle rules in Stopping,
Duplicating and Archived project. Slice 3 (OS-2633) adds Run now, the
Occurrences section, the "Last occurrence" row, archiving beyond 10, the
missing Acting user warning, and `convoy tasks recurrence run` and `convoy
tasks occurrences`. Slice 4 (OS-2634) adds the schedule: the cron, Skipped
slots, the Last run row, and the `slot_skipped` activity entry. Slice 5
(OS-2635) puts Occurrences on the board and gives them the chip and the
"Recurring task" row. Slice 6 (OS-2636) adds Create in: the picker, the List
placement and its fallback, the sidebar row, and `--list` / `--under-task`.
Slice 7 (OS-2637) adds the thread: the switch, the composer with prompt, CLI
profile, path and runtime pills, the Runs on row, the `unavailable` skip for a
gone CLI profile, the thread status on Occurrences, the Remove repeat
confirmation, and the thread flags of `recurrence set`. Slice 8 (OS-2638) adds
the agent (the task's delegated agent, seeding, the `unavailable` skip for a
deleted one) and the workspace choice with New worktree. Slice 9 (OS-2639)
adds the Workflow: the picker in the composer, a Workflow run per Occurrence,
the `unavailable` skip for a deleted one, and `--workflow` / `--no-workflow`.
The prototype at
`/playground/recurring-tasks` shows the rest of the UI.

## Recurring task

A Recurring task is a normal task that carries a Recurrence. It is an ordinary
task in its List. Nobody works on it: the work happens on its Occurrences,
which are copies of it.

- Any top-level task can become recurring by setting Repeat on it. It keeps
  its history, comments, and artifacts. Its first Occurrence appears at the
  first slot.
- A subtask cannot carry a Recurrence, and neither can an Occurrence: `set`
  rejects one moved to the top level with "An Occurrence cannot repeat".
- A Recurring task cannot become a subtask. Dragging it offers no nested drop
  position and no drop among subtasks or on a subtask's add row, Tab does not
  indent it, and `patchTask` rejects a parent for it with "Remove repeat
  first". The table has no other parent picker.
- It moves between Lists like any task, Backlog included, and keeps running.
  Its subtask Occurrences move with it, as subtasks do.
- It uses the normal task editor, subtasks, attachments, and artifacts.
- Permissions are the task permissions: `TASK_CREATE` to create,
  `TASK_UPDATE` to edit. No recurrence-specific permission.
- No agent guards. An agent can create, edit, pause, run, and remove a
  Recurrence through the CLI and MCP (see below). "Update this checklist for
  next week" is normal agent work.
- A Recurring task is an open task in its List and is hidden nowhere. The UI
  marks it with the repeat chip. CLI and MCP task output marks it as recurring,
  so an agent picking work can tell it from an Occurrence.

### Stopping

| Action | Effect |
|---|---|
| Pause | Keeps the rule, creates nothing. Resume continues at the next future slot. |
| Mark Done or Canceled | Creates nothing while closed. Reopening continues at the next future slot. |
| Delete | Creates nothing while deleted. Restore continues at the next future slot. |
| Archive the task | Creates nothing while archived. Restoring it from the Archived List continues at the next future slot. |
| Remove repeat | Deletes the Recurrence and its stored composer, after a confirmation. The task becomes a normal task again. |
| Archive the project | Pauses every Recurring task in the project. Unarchiving resumes none of them. |
| Nobody opens the project for 60 days | Pauses the Recurring task at its next slot. Nothing resumes it automatically. |

`patchTask` applies the close, delete and archive rows. When a change
stops a Recurring task it clears the next fire time. When a change starts it
again it sets the first slot after now, unless the Recurrence is paused. A
status change between two open statuses leaves a due next fire time alone, so
the spawner still reaches that slot.

Pause, closing, and Remove repeat do not touch existing Occurrences. Delete
and Archive take the Occurrences that are subtasks of the Recurring task with
it, as they do for any parent, and leave the ones created in a List. There is
no end date or run count in v1.

After Remove repeat the Occurrences keep their link and their chip, which
opens the now ordinary task. Setting Repeat on that task again creates a new
Recurrence that starts fresh: the old Occurrences do not hold back a slot and
the archive rule does not count them.

### Duplicating

- A copy of a Recurring task carries its Recurrence, paused, with its Create
  in choice, so one schedule never silently becomes two. The copy's Acting user is the user who made it.
  It keeps the rule, the timezone and the first slot, so Resume lands on the
  same slots as the original.
- It keeps the stored composer. The switch stays on only when the duplicator
  is the original's Acting user, since the profile is theirs; anyone else
  turns it on with their own profile. The copy keeps the precheck and skip
  reason but no approval or history. Review the script again before it runs.
- The copy does not include the Recurring task's Occurrences. Copied as plain
  subtasks they would become part of the copy's own subtasks, and so part of
  every Occurrence it creates. The spawn skips them for the same reason.
- A copy of an Occurrence is an Occurrence of the same Recurring task. It
  keeps the link, the slot time, and the chip, so it is never taken for one
  of the Recurring task's own subtasks. It becomes the latest Occurrence for
  rule 3, and the archive rule counts it.

### Archived project

An archived project is hidden, not frozen (OS-2528), so Recurring tasks are
paused explicitly rather than skipped by the spawner.

- Archiving pauses every unpaused Recurring task in the project, in the
  archive transaction. That includes closed, archived and deleted ones, so
  reopening or restoring one later does not resume it. It is the same Pause a
  user sets by hand. The task copy changes without bumping `updatedAt`.
- Only the move from active to archived pauses. Archiving an archived project
  again keeps a task a user resumed inside it.
- One transaction holds every Recurring task of the project. Convex's
  transaction limits put the ceiling in the thousands per project; past that,
  the pause moves to a scheduled batch.
- The Archive confirmation says "Any Recurring tasks in it are paused and stay
  paused after you unarchive it."
- Unarchiving resumes nothing. The Unarchive confirmation, in the web UI and
  in `convoy projects unarchive`, adds "Its Recurring tasks stay paused.
  Resume them one by one." The CLI line names `convoy tasks recurrence
  resume`. The line shows only when the project has a paused Recurring task.
- `projects.core.hasPausedRecurringTasks({ apiKey?, id })` answers that. It
  reads the project's rows through `taskRecurrences.by_projectId` and returns
  false to a caller who cannot archive the project. The web dialog subscribes
  only while the Unarchive confirmation is open, and its confirm button waits
  for the answer. The CLI calls it once after the unarchive. When the call
  fails, for example on an older server that lacks it, the CLI prints no line
  and leaves `hasPausedRecurringTasks` out of `--json`.
- The answer counts a paused Recurrence whose task is closed, archived or
  deleted, so the line can show when no paused task is visible in the List.
  Reading each task to rule that out costs more than the extra line.
- A user can resume a Recurring task inside an archived project. The spawner
  honors it like any resume.

### Inactive project

A Recurring task whose agent closes every Occurrence would otherwise run
forever in a project nobody looks at. GitHub disables scheduled workflows the
same way after 60 days without repository activity.

- The project stores when a member last opened it in the web app
  (`projects.lastOpenedAt`), written at most once a day by
  `projects.core.markOpened`. The project layout calls it on mount, so every
  project page counts. The browser keeps its last stamp per project in
  localStorage and skips the call for 24 hours after it. The mutation takes no API key, so CLI, MCP, and
  agent activity do not count: agent actions are recorded as the acting user.
  The write leaves the project's `updatedAt` alone, since a visit is not a
  settings edit.
- The Recurrence's last save is `savedAt`, set by every `set` (create, edit,
  Pause, Resume). Slot writes (a spawn or a skip) and Run now do not move it,
  which is why it is not `updatedAt`. A row without one uses `_creationTime`.
- At a slot, before the skip rules, the spawner pauses the Recurring task
  instead of spawning when both `lastOpenedAt` and `savedAt` are more than 60
  days old. A project never opened counts as not visited. No Occurrence is
  created and `lastRun` is not touched.
- It is the normal Pause with a stored reason (`pauseReason: "inactive"`). The
  Recurring task shows "Paused after 60 days without a visit", and so do
  `tasks get` and `get_task`. A member resumes it by hand; Resume clears the
  reason.
- No notification in v1. 60 days is a constant.
- One write to the project document per project per day, only on a day
  someone opens it. It re-runs that project's open subscriptions once. If that
  shows up, the stamp moves to its own small table.

## Recurrence

A Recurrence has a rule, a timezone, the place its Occurrences are created,
an Acting user, and, when it starts a thread, a CLI profile and working path.

### Rule

| Unit | Extra fields |
|---|---|
| Every N hours | none |
| Every N days | time of day |
| Every N weeks | weekday set, time of day |
| Every N months | day of month, time of day |
| Every N years | month and day, time of day |

- Day of month clamps to the last day of a short month. A yearly rule on
  Feb 29 runs on Feb 28 in a year without one.
- The interval counts from the Recurrence's first slot.
- Time of day is wall-clock time in the Recurrence's timezone. Hourly rules
  count fixed hours from the first slot, so daylight saving does not shift
  them.
- No cron expressions.
- The first slot is the next matching time after the Recurrence is saved; an
  hourly rule starts at the next full hour. Saving a different rule or
  timezone resets the first slot, so the interval counts from the new one.
  Pause, Resume and other edits keep it.
- A rule stores every field (`weekdays`, `dayOfMonth`, `month`, `time`) for
  every unit, so switching the unit in the popup keeps what the user picked.
- Weekdays are stored in ascending order, and their order never counts as a
  change. Switching a rule without weekdays to weekly picks Monday.

### Timezone

An IANA zone, taken from the browser when the Recurrence is set. The UI shows
it next to the rule and lets the user change it. There is no project timezone.

`set` stores the zone with its proper casing (`europe/berlin` becomes
`Europe/Berlin`) and keeps an alias as given, since runtimes disagree on names
such as `Europe/Kyiv` and `Europe/Kiev`. Fixed offsets such as `+05:30` are
rejected. A wall-clock time that falls in a daylight-saving gap moves forward
past it; one that happens twice takes the first.

The default Convex runtime resolves IANA zones through `Intl` (checked on the
dev deployment on 2026-12-03), so the next-slot function runs in a normal
mutation. It lives in `lib/tasks/recurrence/`, which Convex and the UI share.

### Where Occurrences are created

The repeat control has a "Create in" picker. It is the existing List selector
(`TaskListPicker`, as the task sidebar's List field uses it) with one row
added on top, "Under this task". It offers two kinds of choice:

| Choice | The Occurrence is |
|---|---|
| Under this task (default) | A subtask of the Recurring task, in its List. |
| A List of the project | A top-level task at the top of that List. |

So a Recurring task can live in one List and create its work in another, and
the two never sit side by side. Picking the Recurring task's own List is
allowed.

- The selector behaves as in the task sidebar: search, Backlog as a target,
  Archived disabled, no row actions, and no "Create list" row. The current
  choice is highlighted. An Occurrence lands in no section.
- The choice is `taskRecurrences.targetListKey`, the List's `listKey`; unset
  means under the task. `set` takes `targetList`: a List ID, a bare ref or
  `BACKLOG`, `null` for under the task, or nothing to keep it. An unknown or
  archived List fails with "List not found". `get` returns `targetList`
  (`ref`, `name`, `gone`) with one read of the List. `set` also writes
  `createsInList: true` on the task's `recurrence` copy while a List is
  chosen; the board reads it (below).
- Every Occurrence stores a link to its Recurring task and its slot time, in
  both cases. Rule 3, the Occurrences listing, and archiving read that link,
  never `parentId`. It also stores the Recurring task's ref number
  (`occurrenceOf.refNumber`), so a view that has not loaded the Recurring task
  can still show its ref. A task's ref number never changes.
- An Occurrence in a List shows the link as "Recurring task" where a subtask
  shows "Parent". In tables it carries a chip with the Recurring task's ref;
  on a board card it is a repeat icon inline before the title's first word,
  so a wrapped title flows under it, with the ref in its tooltip. Clicking either opens the Recurring task.
- In a List, the whole tree takes that List's key, and the Occurrence lands in
  no section, even when the Recurring task sits in one.
- Changing the choice affects new Occurrences only. Existing ones stay where
  they are.
- If the chosen List is archived or deleted at spawn time, the Occurrence
  lands in the project default List and the Recurring task shows a warning.
  The sidebar's Create in row and the popup read "Sprint is archived.
  Occurrences go to the default List.", or "The List was deleted. ..." The
  sidebar's `get` reads the List live, so its warning shows as soon as the
  List goes, before any slot; the table chip's popup reads `get` once when it
  opens. The choice is kept, so unarchiving the List sends Occurrences there
  again; the user can also pick another. Run now's toast names the fallback:
  "Created OS-12 in the default List: Sprint is archived" (or "its List was
  deleted"). `runNow` returns `fallback: { name }` from the List the spawn
  already read, so it costs no read; naming the default List would cost one.
- The popup's picker follows the `targetList` it was given until the user
  picks. In the sidebar that is live: a List archived or deleted while the
  popup is open shows the warning there, and Save leaves `targetList` out
  unless the user changed it.
- The board shows root tasks only. An Occurrence in a List is a root task and
  needs no rule. An Occurrence that is a subtask gets its own card with the
  same repeat icon, and the Recurring task has none: the icon is the way from
  the board to it. A Recurring task whose Create in is a List keeps its card
  (`recurrence.createsInList`), since its own List's board would otherwise
  show nothing of it. Only the board shows the icon; the mobile list and the
  Subtasks section render the same card without it.
- A new subtask Occurrence is ranked first among the Recurring task's
  subtasks, so the newest is on top.

### Acting user

The Acting user is the user a Recurrence acts as when it creates Occurrences
and starts threads. Every Recurrence has one, with or without a thread.

- It is the user who made the task recurring.
- A user can only pick their own CLI profiles, so whoever picks the profile
  becomes the Acting user. The Recurring task shows "alice-macbook ·
  ~/code/convoy, as Alice".
- Another member editing the description, rule, or delegated agent keeps the
  Acting user.
- When the Acting user is removed from the project or loses access to it,
  nothing is deleted. Every slot is skipped and the Recurring task shows a
  warning, "Alice is no longer in this workspace", on its chip and in its
  sidebar. Run now by the Acting user, or by anyone while the switch is off,
  fails with the same message. Another member's Run now with the switch on
  still works, on their own profile (see Run now).
- "Still a member" means the Acting user still has `TASK_CREATE` in the
  project, the right an Occurrence needs.
- The sidebar and the popup read the warning live: `get` checks the Acting
  user's access on every run, so it shows without a reload. The table chip
  reads `tasks.recurrence.needsAttention`. Every Run now that runs as the
  Acting user and every slot that reaches the skip rules sets it when the Acting user is gone and clears it
  when they are back, writing the task only when it flips. The chip can lag
  until then. Nothing hooks member removal, because a user
  loses access in too many ways.
- Any member who can edit the task fixes it by opening Repeat and saving.
  Save is enabled without a change while the warning shows. Any `set` from
  another member while the Acting user is gone makes the caller the Acting
  user, and needs `TASK_CREATE`. Every `set` recomputes `needsAttention` from
  the saved state with the same check Run now uses, so it stays set while a
  Pause leaves the switch on with a gone CLI profile or agent (see Thread). If the Recurrence
  starts a thread, the save asks them to pick their own CLI profile and path
  first.
- Open Occurrences and threads that already started are not touched.
- The agent's comments, status changes, and PRs on an Occurrence are recorded
  as the Acting user. Those made with `convoy` commands also show the thread's
  agent for the Acting user ([agent-attribution.md](agent-attribution.md)).

### Thread

A "Start a thread for every occurrence" switch decides whether the Recurrence
starts anything.

- Off: nothing is started, and the Occurrence is a plain task for a person,
  even when the task has a delegated agent.
- On: the CLI profile and path are required. Any `set` that leaves the switch
  on and the Recurrence running fails with "Pick your CLI profile and path to
  start a thread for every occurrence" while the Acting user cannot use the
  stored profile, and so does turning the switch on. A Pause still saves and
  keeps `needsAttention` set.
- The stored profile is the Acting user's machine. So only the Acting user
  turns the switch on without passing a composer; anyone else passes their
  own profile and becomes the Acting user. Any member can still Pause and
  Resume, as before, and Run now on their own profile (see Run now).
- A new Recurrence starts with the switch on when the task has a delegated
  agent, and off otherwise.
- The stored composer is kept while the switch is off.

With the switch on, the Recurrence stores a thread composer, edited with the
real `ThreadComposer` in config mode (no send button, no attachments), as
agent automation and Workflow Prompt steps do. It holds:

- the prompt, which may be empty;
- the CLI profile and working path;
- the workspace: Work locally (the path as is) or New worktree, the choice
  agent automation offers (`WorkspacePreferenceSelector`). It sits in the
  composer's context bar after the working path, where the new-thread
  composer has its live picker, and replaces the read-only workspace chip that
  would otherwise say how the path itself is checked out. New worktree creates
  a fresh worktree for every Occurrence off the repository's default branch,
  on a branch named after the Occurrence. A named new branch is not offered,
  because the same name cannot be created twice, and no base branch is stored,
  so the picker sends nothing to the CLI. An existing worktree is not offered:
  the second Occurrence would run in the first one's checkout. The choice shows
  only when the path is a repository a worktree can branch off, and `set`
  rejects New worktree on any other path ("That directory cannot hold a
  worktree. Pick a repository or Work locally"). A path of the saver's own
  that cannot hold one saves as Work locally, also when a stored New worktree's
  path stopped holding one and the popup is reopened without an edit: Save is
  then on and sends the corrected composer;
- an optional Workflow, picked with the new-thread composer's
  `WorkflowSelector`. Selecting one behaves as in the new-thread composer
  (`useWorkflowRunComposer`): the workflow's first prompt fills an empty
  composer or the previous workflow's unedited prompt, its first lane's
  defaults fill the CLI, model, effort, and mode pills, and a workflow that
  runs in a new worktree picks New worktree. Both composers take these from
  `workflowDraftSeed` (`lib/threads/draft-flow.ts`). Picking "No workflow"
  clears an unedited prompt it wrote and gives back the workspace its New
  worktree replaced. The popup reads the workflow once on pick
  (`workflows.core.get`), with no subscription. Edits made while it loads are
  kept, a pick that a later one overtook is dropped, and a failed read says
  "Could not load the workflow". Nothing is hidden;
- CLI type, model, effort, and mode overrides. They apply to a single thread.
  A Workflow run takes them from the workflow.

Under the composer, a "Run in a background thread" switch, off by default
(OS-3060), keeps every Occurrence's thread out of the project's thread list.
The thread still shows in the Background threads view
([Thread list → Background threads view](cli-thread-list.md#background-threads-view-os-2513)),
in Watch Tower, and on the Occurrence, as an Automation's does
([Automations → Background thread](automations.md#background-thread)).

- `taskRecurrences.backgroundThread`, where unset means off, so a Recurrence
  saved before the switch keeps its threads in the list. It sits beside
  `startThread` and `datePrefix`, outside the composer, so it is set
  without picking a profile and does not change the Acting user. A copy of
  the Recurring task keeps it.
- A Workflow run ignores it: the run's container and lane threads are not one
  thread. The switch hides while a Workflow is picked, and its stored value
  is kept.

An Automation stores the same composer ([Automations → Stored composer](automations.md#stored-composer)),
so the two share one validator, `storedComposerValidator` in
`convex/lib/contracts/storedComposer.ts`: the prompt as composer content, the
CLI profile, the path, the workspace, and the runtime overrides. The agent and
the Workflow stay outside it. `taskRecurrences` stores it as `thread`, next to
`startThread`, through `recurrenceThreadValidator` in
`convex/lib/contracts/recurrences.ts`: the shared fields plus an optional
`workflowId`. So the Workflow is replaced with the rest of the composer, and
kept while the switch is off.

- `set({ startThread?, thread? })` replaces the stored composer when `thread`
  is given. Its profile must be the caller's own, in this project, with that
  path, and the caller needs `CLI_THREAD`. The caller becomes the Acting user.
  A `workflowId` that is deleted or in another project fails with "Workflow
  not found". A stored one that is deleted later does not block a Pause or a
  rule edit; it is flagged like a gone agent.
- `get` returns `thread.workflow` (`name`, `color`, `gone`), one read of the
  workflow, only while one is stored. Runs on then ends with " · workflow
  <name>", and the sidebar and the popup warn "The workflow is gone. Pick
  another in Repeat" once it is deleted.
- The popup sends `thread` only when the composer changed, and `startThread`
  only when the switch changed, so another member's rule edit keeps the
  Acting user. A change to the composer, turning the switch on, a takeover, or
  a gone profile needs the saver's own profile and path: Save stays off with
  "Pick your CLI profile and path" until they pick one.
- The composer stores the runtime it displays, so a thread never runs on a
  default that changed after the save. `set` fills in `claude-code` when a
  composer comes without one, as the CLI's can.
- Edits made before turning the switch off are saved with it when the
  composer holds the saver's own profile, and dropped otherwise, since the
  hidden composer cannot ask for one.
- Runs on and the stored prompt are shown to everyone who can see the task,
  like its description: the sidebar names the machine and path the
  Recurrence runs on.

The composer's agent is the task's delegated agent. Changing one changes the
other. Picking an agent seeds the composer as the new-thread composer does
(`buildProjectAgentDraftPatch`): its automation prompt fills an empty
composer, and its runtime settings fill the pills. A new Recurrence on a task
that has a delegated agent starts seeded the same way. After that the composer
holds what the user sees, and nothing is substituted at spawn time.

- The agent is not stored on the Recurrence, so there is nothing to sync. The
  popup's agent follows the task's until the user picks one. Save then sends
  `set({ delegatedToAgentId })`, which first runs `tasks.core.update` with it
  through `ctx.runMutation`: the Assignee field's own write, with its
  validation, activity entry and events, in the same transaction. A rejected
  agent rolls back the whole save. It does not go through the task list's
  client-side update, so it starts no assignment automation thread.
- The agent's "automation enabled" flag decides only whether picking it seeds
  the composer, as in the new-thread composer.
- A delegated agent that was deleted makes the Recurrence unavailable while the
  switch is on (see Skipped slots). `get` returns `agentGone`, one read of the
  agent, only while the switch is on, and the sidebar and the popup warn "The
  agent is gone. Pick another in Repeat". `set` does not reject a gone agent,
  so a Pause or a rule edit still saves, and the flag stays.
- A delegation change from anywhere (the Assignee field, `tasks update
  --delegate-to-agent`) on a Recurring task whose chip is flagged re-runs the
  check and clears the flag when nothing is missing. Only a flagged task pays
  that read.

### Bash precheck

With Start a thread on, the profile owner can save a Bash script and an
optional reason for exit 1. Approval binds `checkScript` to the selected
profile and `authorizedPath`, the absolute directory shown to the owner.
Save rejects a changed mapping. MCP OAuth keys cannot approve a script.
Omitting `checkScript` keeps the script, `null`
clears it and its reason. Changing owner, profile or path invalidates the
approval. Picking the old target again does not restore approval. Save the
script explicitly to approve it again. A task-only schedule ignores a stored
check. MCP edits preserve the script and cannot approve it.

After ordinary slot checks, reserve the slot, move the clock forward and
queue one check before creating anything, including a Workflow container or
worktree. Bash runs as the local user in the existing directory with
`CONVOY_TASK_REF` and `CONVOY_SLOT_AT` (UTC ISO timestamp). Only a capable
CLI can claim it. Allow 15 minutes offline. Bash has 60 seconds by default.
Set **Timeout (seconds)** to a whole number from 1 to 600 (`checkTimeoutSeconds`).
Changing it requires approval with the script and checkout. The CLI closes stdin
and stops the process group on timeout. Allow another minute for cleanup and reporting. Never
replay a lost claim. Check ownership, access, directory, schedule and task
eligibility at claim and completion. Editing the Recurrence cancels pending
checks. An intervening open Occurrence blocks a scheduled pass.

Exit 0 creates the Occurrence for the original time and starts its usual
thread or Workflow once. Exit 1 skips it with the configured reason or
“Precheck returned exit 1”. Other exits, expiry, timeout and runner errors
record a failure. Neither skips nor failures create tasks. Store no output.
Recent runs keeps ten completed attempts plus outstanding checks in request order.
Run now refuses a new check while ten are pending. A launch refusal after
exit 0 rolls back the Occurrence and records the reason. History is independent
of Occurrence retention. Include ordinary skips, manual attempts, time,
exit code, reason and Occurrence link when available. Replace a pending
entry in place. Last run always follows the newest request.

## Spawning

### When an Occurrence is created

At each slot the spawner creates the Occurrence only if all of these hold:

1. The Recurring task is open, not paused, not deleted, and not archived.
2. The spawner reached the slot within 15 minutes of its time.
3. The previous Occurrence is closed, or there is none.
4. The Acting user is still a project member. If the Recurrence starts a
   thread, its CLI profile still exists, and so does the delegated agent when
   one is set.

Otherwise the slot is a Skipped slot. A Skipped slot is never created later.
The next Occurrence comes at the next slot.

Example, daily at 09:00. Nov 1 runs. The spawner is broken on Nov 2 and fixed
at 10:00, so Nov 2 is skipped. Nov 3 09:00 runs, if the Nov 1 Occurrence is
closed by then.

"Closed" for rule 3 means status Done or Canceled. An archived, deleted, or
hard-deleted Occurrence also frees the next slot. Only the latest Occurrence
counts; reopening an older one changes nothing. Closing the latest Occurrence
creates nothing by itself. The next one appears at the next slot.

An offline CLI profile does not skip the slot. The thread queues as `pending`
and runs when the profile connects, as manual sends do.

### Skipped slots

| Reason | Cause | Shown as |
|---|---|---|
| `late` | The spawner reached the slot more than 15 minutes late. | "Skipped, spawner was late" with the slot time |
| `previous_open` | The previous Occurrence is not closed. | "Skipped, OS-123 is still open" |
| `unavailable` | The Acting user, the CLI profile, the agent, or the Workflow is gone. | A warning that names what is gone |

The agent counts as gone when the switch is on and the task's delegated agent
is deleted. The skip stores `missing: "agent"`, Last run reads "Skipped, the
agent is gone", Run now fails with "The agent is gone. Pick another in Repeat",
and the chip's flag is set. With New worktree, a path that can no longer hold
a worktree (a repository was found under it, so it became a folder) counts as
gone too: `missing: "worktree"`, "Skipped, the path can no longer hold a
worktree", and Run now fails with "The path can no longer hold a worktree.
Pick another in Repeat". A deleted Workflow counts as gone too: `missing:
"workflow"`, "Skipped, the workflow is gone", and Run now fails with "The
workflow is gone. Pick another in Repeat". With a Workflow the delegated agent
is not checked, because the run's lanes bring their own agents. A Workflow
whose draft has changed since its last version is checked as the version cut
would check it (`internal.workflows.core.draftProblem`, only while the draft
is dirty): a draft that cannot run stores `missing: "workflow_invalid"`, Last
run reads "Skipped, the workflow cannot run", and Run now fails with "The
workflow cannot run: <reason>". Without that check, the cut's throw would
roll back every spawn and read as "Skipped, spawner was late". The sidebar
does not run the check, so it shows only once a slot or Run now flags the
chip. The checks run in the order Acting user, CLI profile, worktree, then
Workflow or agent; the first one that fails is the one shown.

The CLI profile counts as gone when the switch is on and the stored profile is
deleted, belongs to someone other than the Acting user, or no longer has the
path. The skip then stores `missing: "cli_profile"`, and Last run reads
"Skipped, the CLI profile is gone". The sidebar and the popup warn "The CLI
profile is gone. Pick one in Repeat", Run now fails with the same words, and
the chip's `needsAttention` flag is set as for a gone Acting user.

- The Recurring task records the last run (`taskRecurrences.lastRun`): slot
  time, outcome, the reason for a skip, and the Occurrence for a spawn or a
  `previous_open` skip. Run now records one too, with its own time as the
  slot. It also counts Skipped slots since the last spawn
  (`skippedSinceSpawn`, reset by a spawn or Run now), shown in a tooltip on
  Last run.
- Last run reads "Created OS-12", "Skipped, spawner was late", "Skipped, OS-12
  is still open", or "Skipped, Alice is no longer in this workspace", followed by
  the slot time. The stored skip does not name the user: once another member
  has taken over, an `unavailable` skip reads "Skipped, the Acting user had
  left". `tasks get` prints the same words as `Last run:`, with the count of
  skips since the last spawn.
- For `previous_open`, the open Occurrence gets one `slot_skipped` activity
  entry, as the Acting user, the first time. A later skip logs again only when
  the last run is not already a `previous_open` skip of that same Occurrence, so
  an hourly Recurrence does not fill the history. A `late` skip in between
  (an outage) makes the next one log again; an `unavailable` skip cannot come
  in between, because `previous_open` outranks it.
- Any slot that finds the Acting user gone sets `tasks.recurrence.needsAttention`,
  whatever the skip reason, and one that finds them back clears it. Only a flip
  writes the task.
- No notification.

### What an Occurrence carries

Copied from the Recurring task: name, description, type, priority, label,
tags, checklist, assignee, delegated agent, and subtasks recursively. The
Recurring task's Occurrences are not its subtasks for this purpose and are
skipped.

Set by the spawner:

- The name starts with the slot time in brackets, on the Recurrence's wall clock, as
  "[2026-12-31 23:59] Weekly review" (OS-2797). It is the time the Occurrence
  was due, not the moment the spawner reached it; for Run now both are the
  moment Run now was used. Its subtasks keep their names. The popup's "Add
  the date to occurrence names" switch, on by default, turns it off:
  `taskRecurrences.datePrefix`, where unset means on. The thread's branch is
  still named after the task's own name. A copy of the Recurring task keeps
  the choice.
- Status is `To Do`, for the Occurrence and every subtask.
- Due date is the slot time. For Run now it is the moment Run now was used.
- A link back to the Recurring task and the slot time.
- A normal ref from the project counter. The whole tree reserves its refs in
  one counter write. `copyTaskTree` in `tasks/lib/lifecycle.ts` copies the
  tree for both `tasks.core.duplicate` and the spawn, and skips a child that
  is an Occurrence of the task it sits under. An Occurrence a user moved under
  another task is copied with it, as a plain subtask.
- `createdBy` is the Acting user, with a `created` activity entry and a
  `task.created` event, so the copied assignee is notified as for any created
  task. A scheduled spawn has nobody watching, so the notification is how the
  assignee learns of it.
- Rank puts it at the top of the chosen List, or first among the Recurring
  task's subtasks (`getFirstRankForParent`).
- Subtasks keep their own due dates.

Not copied: attachments, artifacts, comments, external links, and
`agentThreadWork`. An attachment row owns its stored file, so a copy would
make two tasks share one file. They stay readable on the Recurring task, one
link away.

The Occurrence payload names the Recurring task and the previous Occurrence,
so an agent can read last run's artifacts and comments one hop back. Nothing
else is shared between Occurrences in v1.

### Archiving older Occurrences

A Recurring task keeps its 10 most recent closed Occurrences. When the
spawner or Run now creates an Occurrence, it archives the closed ones beyond
those 10 in the same transaction, so neither the subtask list nor the chosen
List grows without bound.

There is one rule, and it follows the link to the Recurring task. It does not
look at where an Occurrence is: a subtask, a top-level task in a List, and an
Occurrence a user moved somewhere else are all counted and archived the same
way.

- Open Occurrences are never archived.
- It uses the normal archive (`archiveTasksByIds`): the Occurrence moves to the
  Archived List with its subtasks, and a subtask Occurrence is detached from
  the Recurring task. It keeps its link and slot time, and can be restored
  like any archived task.
- A steady Recurrence archives one Occurrence per spawn. The Recurrence stores the
  ids of the Occurrences it still tracks (open ones and the 10 newest closed),
  so the read is those tasks by id and `tasks` needs no new index.
- `occurrenceIds` is in creation order, oldest first; the last one is the
  latest. A spawn appends the new id, then walks the list newest first: it
  drops ids whose task is gone, archived or deleted, keeps open ones and the
  first 10 closed ones, and archives the rest. A deleted Occurrence that is
  restored later is not tracked again.
- The archive takes a task's subtasks with it, so a closed Occurrence that
  has any Occurrence below it (one a user moved there) is not archived and
  stays tracked. Its subtree is read once, as the archive would read it.

Two sets answer "the Occurrences of this task". The tracked set is
`occurrenceIds`; the archive rule, rule 3, the Occurrences section,
`convoy tasks occurrences`, and the Subtasks section's filter read it, so a
child is hidden from Subtasks exactly when the Occurrences section lists it.
The link set is every task whose `occurrenceOf` names the task; the tree copy
and "Last occurrence" read it. The two differ after Remove repeat (no
Occurrences section, so the old Occurrences show as subtasks), after setting
Repeat again (the new Recurrence tracks none of them), and for a restored or
an untracked duplicated Occurrence. A spawn still never copies one, because
the copy reads the link.
- The Recurrence stores no count of past Occurrences.
- Deleting the Recurring task does not touch archived Occurrences, since they
  are no longer its subtasks.

The threshold is a constant in v1, not a setting.

### Starting the thread

When the switch is on (see Thread), the spawn creates the thread for the
Occurrence in the same transaction.

- The thread is created as the Acting user on the Recurrence's CLI profile and
  path (another member's Run now uses theirs, see Run now), through `internal.cli.threads.core.createForRecurrence`, which calls
  `createThreadCore`, the way a workflow run calls `createForWorkflowLane`.
  The checks in rule 4 run first. A throw after them rolls back the whole
  spawn, which retries each tick until the slot is late. Known limit: a cause
  that never clears, such as a saved prompt or Skill in the prompt that was
  deleted, shows as "Skipped, spawner was late" with no warning; Run now shows
  the real error.
- The first message is the Recurrence's prompt, and the Occurrence is the
  thread's attached task. An empty prompt stays empty: the agent's automation
  prompt is not substituted. `createThreadCore` accepts an empty message when
  a task is attached.
- The thread runs as the task's delegated agent (`projectAgentId`), which
  snapshots the agent's prompt onto the thread as any new thread does.
- CLI type, model, effort, and mode come from the stored composer, which
  stores the runtime it displays. Picking an agent seeded them from its
  automation config; nothing is read from the agent at spawn time.
- With New worktree, the spawn passes `worktree: { parentPathId: pathId, branch }`.
  The server never derives a branch name: the spawn builds it with
  `deriveTaskWorktreeBranchName` from the Occurrence's own ref, name and type,
  e.g. `feat/os-41-weekly-review`, so it is unique per Occurrence. The CLI
  creates the worktree off the default branch when it claims the thread.
  Known limits: the base is the local default branch, which is stale on a
  machine where nobody pulls, and every Occurrence leaves its worktree
  behind. Archiving older Occurrences does not remove them.
- With a Workflow selected, the spawn starts a Workflow run on the Occurrence
  and no single thread. `internal.workflows.runs.core.startForRecurrence`
  calls `startWorkflowRun` (`workflows/runs/lib/lifecycle.ts`), the body of
  `workflows.runs.start`, as the Acting user, so the run's checks are the
  same: `CLI_THREAD`, the profile is theirs, the version cut. The run's
  attached task is the Occurrence, and New worktree passes the same branch as
  a thread gets, so every lane works in that Occurrence's worktree.
- The prompt is the run's input, `firstPromptOverride`: it replaces the
  workflow's first prompt, or becomes the Kickoff step of a workflow without
  one. An empty prompt sends none, so the run uses the workflow's own first
  prompt. The prompt is sent even when it still equals the workflow's prompt
  it was seeded from, since the composer stores what it shows; a later edit
  of the workflow's first prompt does not reach a stored Recurrence.
- The runtime, model, effort, mode and agents come from the workflow. The
  stored overrides and the delegated agent are not used.
- The Occurrences section shows no thread status for a Workflow run. Its lane
  threads carry `agentThreadWork` source `workflow_run`, which a run a person
  started on the Occurrence carries too, and tying a row to the Recurrence's
  run would need an index on `workflowRuns.attachedTaskId`. The run page
  shows the lanes.
- `agentWorkSource` is the new value `recurrence`.
- The thread stores `recurrenceId`, the Recurrence that started it. With
  `backgroundThread` on, `insertCliThread` also sets `isBackground`, and the
  row's background badge reads "Recurring task" (repeat icon).
- The agent's "automation enabled" flag is not consulted. The switch is the
  opt-in.

With the switch off, the spawn creates a plain task for a human.

### Run now

With a check, Run now returns `{ ok: true, pending: true, requestId, taskRef }`.
The UI follows that request after the menu closes and links to the task.
Another member must approve the exact text (`authorizedScript`) and directory
(`authorizedPath`) on their own target for that request only.
The popup and menu offer “Skip precheck and run now” (`skipPrecheck: true`,
CLI `--skip-precheck`) beside the default action. Bypass skips only Bash.
Without a check or on bypass, Run now creates an Occurrence immediately.

- It ignores rule 3, so it works while the previous Occurrence is open.
- It does not move the schedule and belongs to no slot. Its due date is the
  moment it was used.
- It fails when rule 4 fails. `tasks.recurrences.core.runNow({ taskId,
  apiKey?, attributionToken? })` returns `{ ok: true, occurrenceId, refId }`,
  or `{ ok: false, message }` when the Acting user is gone. A throw would roll
  back the `needsAttention` write, so that case is a result; the UI and the CLI
  show its message. Other errors throw.
- It needs `TASK_CREATE`. It works while paused, and fails with "Reopen the
  task to run it" on a closed or archived Recurring task.
- The Occurrence is created by the Acting user. `createdAttribution` is stored
  only when the caller is the Acting user, since the field means that
  member's agent ([agent-attribution.md](agent-attribution.md)).
- Another member's Run now with the switch on runs this one Occurrence on
  their own machine, as them (decided 2026-12-07, OS-2791). Before, it started
  the thread on the Acting user's machine, and nothing recorded who clicked.
  - `runNow` takes optional `profileId` and `pathId`. They must be the
    caller's own, in this project, with that path, and the caller needs
    `CLI_THREAD`: the check `set` runs on a composer
    (`requireOwnThreadTarget` in `tasks/recurrences/lib/lifecycle.ts`). The
    Acting user's are ignored, and so are anyone's with the switch off.
  - Without them, the server uses the profile and path of the caller's CLI
    thread when the verified attribution token names one in this project, at
    the cost of one read. Otherwise it returns `{ ok: false, needsProfile:
    true, message: "Pick your CLI profile and path to run this occurrence" }`
    and writes nothing.
  - The prompt, agent, runtime overrides, workspace and Workflow come from the
    stored composer. New worktree branches off the caller's path, which must
    be a repository ("That directory cannot hold a worktree. Pick a
    repository").
  - The Occurrence is created by the caller, and its thread or Workflow run
    starts as the caller. `createdAttribution` is the caller's.
  - The Recurrence's `actingUserId`, stored composer and `nextFireAt` do not
    change. A gone Acting user does not block it, and the chip's
    `needsAttention` is neither set nor cleared: it stays until a save fixes
    it. A gone agent, a gone or unrunnable Workflow, and a path that cannot
    hold the worktree still fail it.
  - The web app's Run now, in the popup footer and the task action menu,
    calls `runNow` first. A `needsProfile` result opens "Run on your
    machine": the footer of the popup, or a dialog from the menu, with only
    the `WorkingDirectorySelector`. It is prefilled as the new-thread composer
    prefills ([default working directory](cli-thread-drafts.md#default-working-directory)).
    On a team machine with several repositories, Run now stays disabled until
    one is chosen. Asking the
    server first costs no read on the task copy, which does not know the
    Acting user.
- The new Occurrence becomes the latest one for rule 3, so the next slot is
  skipped while it is open.

### Mechanism

- One cron every 5 minutes calls `tasks.recurrences.core.tick`. It reads at
  most 200 due Recurring tasks through `by_nextFireAt` and schedules one
  `spawnDue({ recurrenceId })` per task with `runAfter(0)`. A full page
  schedules the tick again with its cursor and the first page's `now`, so the
  next page continues the same range.
- The next fire time is the processed marker. The spawn mutation re-reads the
  Recurring task and exits if the next fire time is in the future. Otherwise
  it spawns, queues a check, or records the Skipped slot, and sets the next
  fire time to the first slot after now. All of that is one transaction, so a
  doubled spawn is a no-op. A checked spawn and its result commit together
  in the completion transaction. Only an unchecked clone retries on the next tick.
- The next fire time is set only while the Recurring task is open, not
  paused, not archived, and not deleted. `patchTask` in `tasks/lib/tasksRepo.ts` owns it, as
  it owns `closedAt`.
- Rule 3 is one `get` of the latest Occurrence, whose id the Recurring task
  stores. Occurrences never write back to the Recurring task.
- After an outage that spans several slots, the next fire time jumps past now
  in one step, so one `late` skip stands for all of them and the counter rises
  by one.
- A clone that throws on every try rolls back and retries each tick until the
  slot is 15 minutes old, then shows as "Skipped, spawner was late". Nothing
  names the task as the cause.
- Spawns in one project contend on the ref counter. Batching spawns per
  project is the fix if that shows up. Not built.

## CLI

Every action a user has in the UI has a command, so an agent with a shell can
create, edit, and run Recurring tasks.

```bash
convoy tasks recurrence set <taskId|ref> --every <n><h|d|w|mo|y> [--at HH:mm] [--on mon,tue] [--day <1-31>] [--month <1-12>] [--tz <iana>]
                                         [--list <list> | --under-task] [--date-prefix | --no-date-prefix]
                                         [--start-thread | --no-start-thread] [--background | --no-background]
                                         [--check-script <bash> --check-path <directory> [--check-timeout <seconds>] | --no-check-script] [--skip-reason <text>]
                                         [--prompt <text>] [--profile-id <id> --path-id <id>]
                                         [--workspace local|worktree] [--workflow <id|name> | --no-workflow]
                                         [--cli-type <type>] [--cli-model <model>] [--cli-effort <effort>] [--cli-mode <mode>]
convoy tasks recurrence pause <taskId|ref>
convoy tasks recurrence resume <taskId|ref>
convoy tasks recurrence run <taskId|ref> [--profile-id <id> --path-id <id>] [--skip-precheck | --authorized-script <bash> --check-path <directory>]
convoy tasks recurrence remove <taskId|ref>
convoy tasks occurrences <taskId|ref> [--limit <n>] [--json]   # kept Occurrences, newest first
```

- `recurrence set` on a plain task makes it recurring. On a Recurring task it
  edits the Recurrence: flags that are left out keep their stored value.
- `--list` is the "Create in" List. `--under-task` switches back to subtasks,
  which is also the default for a new Recurrence.
- `--no-date-prefix` names Occurrences after the task alone; `--date-prefix`
  turns the slot-time prefix back on.
- `--background` starts each Occurrence's thread as a background thread;
  `--no-background` puts it back in the thread list. Runs on ends with
  " · background thread" while it is on and no Workflow is stored.
- `--tz` defaults to the machine's timezone.
- `--profile-id` and `--path-id` are required with `--start-thread` when none
  are stored. They must be the caller's own, so the caller becomes the Acting
  user. They are named as in `threads create`, because `--profile` is the
  global profile-key option.
- The thread flags patch the stored composer: flags that are left out keep
  their value, and a new `--cli-type` drops the model, effort and mode.
  `--prompt` wraps the text as composer content.
- `--workspace local|worktree` is the workspace. Any other value fails with
  `Invalid --workspace "<value>". Use local or worktree.`
- The agent of the composer is the task's delegated agent, set with
  `convoy tasks update --delegate-to-agent`.
- `--workflow` takes a Workflow ID or a name, matched without case against the
  Workflows of the task's project, which need not be the command's; a name
  two Workflows share fails. It patches the composer like
  the other thread flags. `--no-workflow` drops it, so every Occurrence starts
  a plain thread again.
- `tasks get` prints the Recurrence, the next slot, and the last run on a
  Recurring task, and the Recurring task and the previous Occurrence on an
  Occurrence.
- `recurrence set` on a plain task requires `--every`. The other rule flags
  default to the popup's starting rule: Monday, 09:00, day 1, January.
- `recurrence set` rejects a subtask with "Only a top-level task can repeat".
- `recurrence remove` on a plain task succeeds and changes nothing.
- `recurrence pause`, `resume` or `run`, and `occurrences`, on a plain task
  fail with "This task does not repeat".
- `recurrence set --check-script <bash> --check-path <directory>` approves a script. `--no-check-script` clears it.
- `recurrence run` passes the attribution token and prints the new ref or pending request. When
  the Acting user is gone it fails with "Alice is no longer in this workspace".
- `recurrence run --profile-id --path-id` is the caller's own profile and path
  for a member who is not the Acting user (see Run now). In a thread, the
  server falls back to that thread's, so neither flag is needed there. One
  without the other fails with "Pass --profile-id and --path-id together."
- `tasks list --recurring` lists only the Recurring tasks, from every List
  unless `--list` is given; `--status` and `--archived` still apply. It loads
  no subtasks and no Occurrences: a caller that wants them runs `tasks get`
  or `tasks occurrences`. `tasks.core.listByProject({ recurring: true })`
  reads the project's `taskRecurrences` through `by_projectId` and gets each
  task, so a project with N Recurring tasks costs one index range and N reads,
  and only when the flag is passed.
- `tasks list`, `tasks search`, and `tasks get` mark a Recurring task with its
  rule, in text and as a `recurrence` field in `--json`. An Occurrence carries
  `occurrenceOf` with the Recurring task's ref.

## MCP

MCP comes second and stays small, because every tool adds to an agent's
context. Field tables: [mcp-server.md](mcp-server.md#create_task).

- `create_task` and `update_task` take a `recurrence` argument with the same
  fields as `recurrence set`, as JSON: `every`, `at`, `on` (an array), `day`,
  `month`, `timezone` for `--tz`, `paused`, `list` (`null` for
  `--under-task`), `datePrefix`, `startThread`, `backgroundThread`, `prompt`, `profileId`, `pathId`,
  `workspace`, `workflow` (`null` for `--no-workflow`), `cliType`,
  `cliModel`, `cliEffort` and `cliMode`. The handlers call the same `set`
  and `remove` the UI and CLI use.
- On `update_task` it is a patch: fields that are left out keep their value,
  `{ paused: true }` pauses, `{ paused: false }` resumes, and `null` removes
  the Recurrence. `{ paused: true }` on a plain task fails with "This task
  does not repeat".
- A new Recurrence needs `every` and `timezone`. The server has no machine
  timezone to default to, and a wrong guess moves every slot.
- `create_task` checks the rule, the timezone and `parentId` before it writes
  the task. The task and its Recurrence are two mutations, so a later failure
  names the created task and says to retry with `update_task`.
- One new tool, `run_recurring_task`, is Run now. It passes the attribution
  token to `runNow`, and a `{ ok: false }` result comes back as an error. It
  takes `profileId` and `pathId` for a caller who is not the Acting user, with
  the same thread fallback as the CLI. It accepts `authorizedScript` for
  one reviewed run or `skipPrecheck` for a one-off bypass. A queued check
  returns `pending` and `requestId` instead of an Occurrence ref.
- Output uses the argument's own fields for the rule, so what an agent reads
  is what it writes. `get_task` returns the Recurrence, the next slot
  (`nextSlotAt`), `pauseReason` after an
  [inactive-project](#inactive-project) pause, the last run, and the kept
  Occurrences on a Recurring task,
  and `occurrenceOf` and `previousOccurrence` on an Occurrence. Each costs one
  `tasks.recurrences.core.get`.
- `list_tasks` and `search_tasks` mark a Recurring task with a `recurrence`
  summary and an Occurrence with `occurrenceOf`, which names the Recurring
  task by ref.
- `list_tasks` takes `recurring: true`, the same listing as `tasks list
  --recurring`. `search_tasks` does not: filtering a search page after the
  fact would return short pages, and a filtered search index is a schema
  change.
- The tool descriptions say that a Recurring task is a schedule and that work
  belongs on its Occurrences.

## UI

- A Repeat row on the task sidebar, and a repeat chip after the task's name in
  tables. Both open the same repeat popup. When the Name column is too narrow
  for the chip's rule, the chip shows only its repeat, paused or warning icon,
  with the rule in its tooltip, and shows the rule again once the full chip
  fits.
- The repeat popup, top to bottom: next slot and last run (on a Recurring
  task), the rule, a two-line preview in the controls' column (the rule in
  words, then the next three dates, separated by "; "), a divider, the
  "Create in" picker (half the controls' column wide; a long List name
  truncates), the "Add the date to occurrence names" switch, the "Start a
  thread for every occurrence" switch (its label
  styled like the row labels above it), the composer, the "Run in a
  background thread" switch, whose description sits in an info button's
  popover beside the label (hidden while a Workflow is picked), and a footer with Run now, Pause or Resume, Remove
  repeat, and Save or "Make recurring". Save stays disabled until the rule,
  the timezone, Create in, a switch or the composer changes, and while the
  draft cannot be stored (the reason shows in place of the preview, or below
  the composer for a missing profile; with no CLI profile at all, the
  composer's place says how to connect one, as the task sidebar's new-thread
  composer does). Remove repeat asks first in the footer,
  because it deletes the stored composer too; the task action menu asks in a
  dialog. Pause and Resume are disabled while the draft has
  unsaved changes, and say "Save your changes first" on hover. The popup holds the draft; nothing is stored
  client-side. Opening it focuses the Interval field. It stays 8 px inside the
  viewport, at most 30rem wide, and scrolls with its footer pinned to the
  bottom; its rows keep their height, so the composer is never clipped. While
  rows are hidden under the footer, the footer casts a shadow upward; it goes
  once the body is scrolled to the end or fits. Each
  warning sits under the control it is about: the deleted or archived List
  under Create in, in the controls' column; the gone-profile, gone-agent and
  gone-workflow warnings and the no-profile hint under the composer, ending
  "in the composer" instead of "in Repeat". A gone profile shows only that
  warning. The table chip's accessible name says
  "Repeat paused: …" or "Repeat needs attention: …" when it is.
- The timezone defaults to the browser's and is picked from a searchable list
  of `Intl.supportedValuesOf("timeZone")`, with `UTC` on top and the viewer's
  own zone second, then a stored zone the browser does not list. Next, Last run and the preview dates show in the viewer's
  local time. When the rule's zone shows another wall time at that slot, the
  viewer's zone name follows the time ("Today, 00:00 PST"; the preview reads
  "Next (PST): …", or a zone after each date when a daylight-saving change
  falls between them). On a paused Recurrence the preview reads "Once resumed".
- The sidebar reads the Recurrence live (`tasks.recurrences.core.get`) while
  the task is recurring. The table chip reads it once when its popup opens; the
  chip itself shows the rule from the task's `recurrence` copy.
- The Recurring task's sidebar has a repeat icon at the end of the title and
  the rows Repeat (rule, then timezone), Create in (only when a List is
  chosen), Next, Last run, and Runs on (only when a thread starts): "alice-macbook ·
  ~/code/convoy, as Alice" (with " · new worktree" after the path for New
  worktree), with the gone-profile or gone-agent warning below it. Its menu
  has Run now, "Pause repeat" or "Resume repeat", Mark done or Reopen, Remove
  repeat, and Delete. The task action menu, in the table and the sidebar, has
  the same Pause and Remove repeat items before Archive.
- The Recurring task lists its Occurrences, newest first, with an info popover
  that says older closed ones are archived. The section is below Subtasks and
  shares the sidebar's live `get`, which returns the kept Occurrences (ref,
  status, slot) that are not archived or deleted. Once a composer is stored,
  each row also shows the status of the newest thread the Recurrence started
  on it: `get` reads `agentThreadWork` by `by_project_and_task` for each kept
  Occurrence, about 15 small reads, and keeps rows with source `recurrence`. The Subtasks section leaves
  out the Recurring task's own Occurrences and their subtasks.
- Last run shows in the sidebar below Next and in the popup header below Next.
  It links to Recent runs. The task summary carries `hasPrecheck: true` only
  while the thread switch and check are both on. The menu uses that flag
  to offer the one-off bypass without loading the script into the List.
  It reads "None" before the first slot. In "Created OS-12" the ref links to
  the Occurrence with `appRoute.task`.
- A Recurring task's subtask progress in the table and on its board card
  counts its own subtasks only, not its Occurrences.
- Run now is in the popup footer and in the task action menu. It shows
  "Created OS-12", or the failure, as a toast. It is disabled in the popup
  while the draft has unsaved changes, since closing on success would drop
  them, and neither place offers it on a closed or archived task. For a member
  who is not the Acting user, with the switch on, it opens "Run on your
  machine" first (see Run now).
- An Occurrences row opens the Occurrence in place when the view has it
  loaded, and otherwise links to it with `appRoute.task`, for one a user moved
  to another List.
- A table keeps its columns. Runs shows agent threads only, and a Recurring
  task shows no next slot in Due date.
- An Occurrence carries a chip after its name in the table: a repeat icon and
  the Recurring task's ref. Its board card shows the icon alone before the
  title. Clicking it
  opens the Recurring task's sidebar. The view finds the Recurring task among
  the tasks it loaded, with no query. When it is not there, as for an
  Occurrence in another List, the chip shows the stored ref and links to the
  task with `appRoute.task`. An Occurrence created before the ref was stored
  has no chip then. A deleted Recurring task keeps the link: it can be
  restored, as a deleted parent can.
- An Occurrence in a List has a "Recurring task" row in the Parent row's place.
  It shows the Recurring task's ref and name from the loaded tasks and opens it
  in place; when the view has not loaded it, the sidebar subscribes to one
  task summary while it is open (`tasks.core.getSummariesByIds`) and links
  with `appRoute.task`.
  A deleted Recurring task, or one the viewer cannot see, leaves the row out.
- An Occurrence shows a link to its Recurring task ("Parent" or "Recurring
  task") and a "Last occurrence" link to the one before it. The
  Parent row reads "Recurring task" when the parent is the Occurrence's own
  Recurring task; one a user moved under another task shows "Parent". The row
  is found among the tasks the view already loaded: the Occurrence of the same
  Recurring task with the next earlier slot, then creation time for a
  duplicate. It costs no query. When none is found the row is left out, not
  "None": the one before may be archived or in a List the view has not
  loaded, and a host that loads no List (the thread workspace) cannot tell. It shows no
  warning about blocking the next slot, and its thread carries no Recurrence
  chip.
- There is no Recurring filter or view. A Recurring task shows in its own
  List, and `tasks list` marks its row with the rule. `tasks list
  --recurring` and MCP `list_tasks` with `recurring: true` list them across
  Lists (see CLI).
- No explanatory banners or tags. A Recurring task's own subtasks look like
  any subtasks.

## Deferred

- A Recurring filter over every List in the web app. Canceled on 2026-12-04
  (OS-2640): its rows come from several Lists, so reorder, Move to List,
  adding rows and the subtask tree would each need a cross-List case, and
  loading each Recurring task's subtree adds reads. The CLI and MCP listing
  came back into scope the same day (OS-2641), because it loads no subtree.
- Sharing notes or artifacts across the Occurrences of one Recurring task. The
  first design shared its artifacts by reference as "Series notes". OS-2507
  decides the approach.
- Creating an Occurrence some time before it is due.
- Ending a Recurrence after a date or a count.
- A per-task "create anyway while the previous one is open" switch.
- A hosted or organization-owned Acting user, which needs the Execution principal from
  OS-1040.
- A recurring subtask.
