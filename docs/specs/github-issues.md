# GitHub issues

Planning specification for OS-1853. The decisions below come from the
2026-12-09 design interview. The design reference is the playground at
`/playground/github-issues`. Terms: **Issue**, **Attached issue** and
**Tracked issue** in [CONTEXT.md](../../CONTEXT.md).

## Scope

An Issues page shows the GitHub issues of a project's Connected
repositories. A member can read, comment, close and reopen, edit, start a
thread on an issue, and import an issue as a Task or link it to one.

GitHub only. There is no tracker abstraction for Linear or Jira until a
second provider is real ([ADR 0013](../adr/0013-one-folder-per-integration-provider.md)).
Anything this spec doesn't decide works the way it does for Pull requests
in [github-integration.md](github-integration.md): the reader URL
(`?repo=&issue=`), permissions, and the loading, error, connect and
no-access states. When the nav link shows is decided below, in
[Turning Issues on](#turning-issues-on).

Out of scope for now: matching an issue to a Task from a ref in its labels
or title (v2), creating issues, sub-issue lists, and two-way state sync.

## Page

- Its own page, linked under Pull requests in the project sidebar once
  Issues are on.
- Open and Closed tabs with counts, search, filters for repository,
  involvement ("Involves: Everyone") and labels, and the sort menu.
  The filters, the sort and the search live in page state, as on the PR
  page: they survive opening an issue and reset on reload.
- How deep the list goes is in the URL, the way GitHub numbers its pages:
  `?page=N` means Load more has shown N pages of 30. Load more replaces
  the URL instead of adding a history entry. Reader URLs carry the same
  `page`, so Back, Back to issues, a reload or a shared link reopens the
  list that deep, loaded as one first page of N × 30 rows, at most 20
  pages. Changing the tab, a filter or the sort drops it. Search's Load
  more and the browser pane's lists don't use it, and scroll position is
  not kept.
- Involves offers Everyone, Opened by you and Assigned to you, and shows
  only with a Linked GitHub account. Stored rows match by GitHub user ID
  (`authorId`, `assigneeIds`); search adds `author:` or `assignee:` with
  the account's login. There is no "Mentioning you": rows store no
  mentions.
- The labels menu lists the labels on the shown rows, plus any already
  picked, and keeps the items it opened with while a pick reloads the
  list. Picked labels must all match, ignoring case, in the stored list
  and in search (one `label:` qualifier each). A filter takes up to 10:
  the menu disables the rest and says so, and the API refuses more. A
  label name with a quote or backslash can't be quoted in a search, so
  search leaves it out and says so; the stored list still matches it.
- The sort menu orders by Last updated or Created on, newest or oldest
  first. The counts ignore Involves and labels, so they hide while either
  filters. A filtered page reads at most 500 rows, ending short with Load
  more, as the PR list's You filters do. Closed sorted by Created on reads
  past rows below the history floor under the same cap. An empty page
  that stopped short says "No matches in the newest issues" above Load
  more. Any other empty filtered page says "No open (closed) issues match
  these filters", with Clear filters; an empty search offers Clear search.
- The sort button names its field and order ("Updated · Newest"), and the
  filter buttons' accessible names carry their value.
- Search goes to GitHub's search (`is:issue`, the project's repositories,
  the filters, and the typed qualifiers the PR search allows; see
  [the PR search](github-integration.md#closed-history-and-search)) in every
  state and stores nothing. It deselects the tabs,
  rows show the state glyph and take no selection, and picking a tab clears
  it. A hit Convoy never stored opens in the reader from GitHub's live
  copy. The reader's browser pane is built from the PR browser's parts
  (`browser-pane.tsx`): a filter button carrying the page's filters (sort,
  order, repository, Involves, labels), a search box, an Open section and
  a collapsed Closed section that reads and pages history only while open.
  Rows are flat: the state glyph (Closed and search only, as on the PR
  browser), `#n`, the title and a short age. The filters and search are
  the page's, so a change in the pane carries back to the list.
- An always-shown list header, the PR list's `BulkActionsBar`: a select-all
  checkbox and the row count, then "N of M selected" with Close (completed
  or not planned, behind a confirm dialog) and Clear. The list has no task
  actions: Import and Link live in the reader's Task row.
- Row, line 1: the title, then the Tracked issue's task ref behind a
  chevron, on the title's baseline, without the task type (it can change).
  Every row starts with its state glyph on the title line, as PR rows do.
  On a selectable row the glyph turns into the checkbox on hover, focus or
  selection, and on touch screens it always shows the checkbox. On a phone
  the title takes two lines.
- Row, line 2, muted: `#n · 2h ago`, then a divider and up to three labels
  as a color dot and name, with "+N" naming the rest. With several
  repositories the ref names the repository without the owner
  (`api#12`). The row shows no author and no comment count; the reader
  has both. A label that doesn't fit wraps out of sight.
- Row, right side, packed against the edge with no fixed columns: the runs
  badges (`AgentThreadWorkBadges`, the task table's Runs cell), the linked
  PR (the newest open one, else the newest; see
  [Linked pull requests](#linked-pull-requests)), and the assignees'
  avatars, or a dashed placeholder when there are none, so the PR and runs
  stay in place. Start thread is in the reader and the Runs popover, not
  on the row.

## Turning Issues on

Issues are off in every project until a project admin turns them on with
the Show Issues switch on Settings → Integrations → GitHub, above the
connected organizations. The switch sits there because Issues need a
Connected repository, and that page connects one. Members who can't manage the integration see it disabled.

- The setting is project-wide: `projects.showIssues`, where absent means
  off.
- While Issues are off, the sidebar has no Issues link, and the Issues page
  (including reader links) shows a centered "Issues are off for this workspace"
  panel. Admins see **Open GitHub settings**.
- Turning Issues off deletes nothing. Stored issues keep syncing, and
  Tracked issues and Attached issues keep working on Tasks and threads.
- The switch can be on with no repository connected. The page then shows
  a centered "No connected repositories" panel. Admins see **Open Integrations**.
- There is no CLI command. This is a display setting, like the project's
  other display switches, and agents have no reason to flip it.

## Reader

As drawn in the playground: a browser pane on the left (only while the
page is at least 48rem wide, so the reader keeps a column to read in), a breadcrumb
header with Close issue (split, completed or not planned; a Close issue button
alone closes as completed) or Reopen,
Refresh and Open on GitHub, the title with `#n`, the
description (at least as tall as task detail's, and 15rem once the
sidebar shows, so a short body still pushes Activity down), Activity
with the composer (Start a thread or Add comment),
and a right sidebar of properties: State (Open, Closed as completed, or
Closed as not planned, with its glyph), then Assignees, Labels, Milestone in
GitHub's order, then Convoy's Task, Threads and Pull requests. The sidebar
shows once the reader column is 48rem wide, so it fits at 1440 beside the
browser pane. Below that the same properties stack under the title as
task detail's rows, label column on the left, with every editor, so State
is the first row under the title; there is no second summary layout. A state change
goes to GitHub at once; the toast's action is a second write named for
what it does ("Reopen"), not "Undo". After a reopen it is "Close as
completed" or "Close as not planned", the reason the issue had. The write
uses `PATCH /issues/{n}` with `state` and `state_reason` (`reopened` on
reopen) and needs triage access; the header disables the action, with the
reason, for a role below that. Bulk Close shows on the Open tab only. Its
confirm dialog names the count and the reason, and its toast offers Reopen
for the issues it closed, even when others failed. The failed ones stay
selected for a retry, and the selection holds still while the batch runs.
In the reader and in the list, a toast's action waits for any state
write still running, so writes reach GitHub in click order.

The Task row shows the tracked Task as the PR reader's Tasks row does: its
type icon, ref and name, truncated, linking to the Task. It reads the Task's
summary (`tasks.core.getSummariesByIds`, the same shape the PR row gets) once,
and only when the issue has a tracked Task in this project; the Issues list
reads none. A Task in the trash, or one the member can't view, drops out as
on the PR row, and the row keeps Unlink while the link stands.

Editable in the first slice: title, body, labels and assignees. Milestone
is read-only.

- The title edits in place, and Edit description opens the body in a
  markdown box with Cancel and Save. Each save is its own
  `PATCH /issues/{n}`, one at a time per field, and its answer updates only
  the field it wrote. An open description editor survives Refresh. The
  issue's author can edit both with any role; anyone else needs write
  access, and the reader makes them read-only with the reason. Without an
  active Linked GitHub account, Edit description, Edit labels, Edit
  assignees and bulk Close open the connect popup, as Close issue does;
  the title stays read-only.
- The sidebar's Edit labels lists the repository's labels (read with the
  installation token, up to 1,000). A pick adds or removes that one label
  (`POST /issues/{n}/labels`, `DELETE /issues/{n}/labels/{name}`), so a
  label someone else applied meanwhile stays. Edit assignees is the PR
  Overview's picker. Both need triage access, and both stay in the
  properties list at every width.
- Every edit is written as the member's Linked GitHub account. GitHub's
  answer patches the stored row at once, so the list row and the reader
  follow without waiting for a sync, and the write still schedules a
  refresh of the issue. An answer older than the stored row is dropped. A
  label answer carries no timestamp, so it always applies and the refresh
  settles it. If the patch fails, the write still counts as done and the
  refresh repairs the row. An issue Convoy never stored patches the
  reader's held copy only, also after a failed Refresh.

- The header, Status, Assignees and Labels come from the stored row, so
  webhooks update them live. An issue Convoy never stored (a closed one, an
  old link) shows GitHub's live copy until the Closed tab stores it.
- One action reads the issue and its timeline when the reader
  opens and on Refresh, and the reader holds the answer until the next
  Refresh. The comments come from the timeline, which reads up to 1,000
  items of every kind, oldest first, so a longer conversation loses its
  newest items.
- Activity shows comments and these timeline events: labeled, unlabeled,
  assigned, unassigned, milestoned, demilestoned, renamed, closed, reopened,
  cross-referenced and referenced. Other kinds are dropped.
- `#n` in the description and comments links to issue n's reader, and the
  project's task refs (`OS-123`) to the Task, as in the PR reader
  (docs/specs/github-integration.md, References). Refs inside code and link
  text stay text. Event lines are not scanned: a cross-reference already
  links to its source.
- A number with no issue shows "This issue isn't available" with Retry and
  Back to issues, under the header's breadcrumb and Open on GitHub. A
  number that is a PR opens the PR reader in its place: GitHub's issue read
  says it is a PR, so this costs no Convoy read. A failed Refresh keeps the
  copy on screen with an inline Retry.
- A live read newer than the stored row, or an open issue never stored,
  means a webhook was missed: it schedules a refresh of that issue.

## Storage

Issues follow [ADR 0010](../adr/0010-store-pr-metadata-fetch-changes-on-demand.md),
as PRs do:

- Sync and webhooks store open issues' metadata in `integrationIssues`.
  One paged `GET /repos/{owner}/{repo}/issues` per repository carries every
  list field, including the comment count. Items with a `pull_request` key
  are PRs and are skipped. The reconciliation pass reads issues after PRs
  ([github-integration.md](github-integration.md#reconciliation)).
- The stored state folds in GitHub's close reason: `open`, `completed`, or
  `not_planned` (which `duplicate` joins), so the Closed tab's glyphs need
  no second field. A closed issue updates a stored row and is never added,
  until the Closed tab imports history.
- Rows store GitHub user IDs beside logins (`authorId`, `assigneeIds`) for
  the Involves filter.
- A webhook refreshes the issue with one read under the repository lease,
  never from the payload. `deleted` and `transferred` find it gone and
  delete the row.
- The Closed tab imports closed history page by page, like the PR list's:
  `GET /repos/{owner}/{repo}/issues?state=closed&sort=updated`, 100 per
  page. PRs on a page are skipped but still count toward how far back the
  page reaches, so a page of only PRs moves the history on. The repository
  keeps its own `issueHistory` and `issueHistoryRequest`, beside the PRs'.
  Once history has started, any sync stores a closed issue it reads.
  A history job whose window (the page and the one before) holds only
  PRs reads the next page by itself, up to five pages per request, so a
  run of PR-only pages never leaves Closed empty. The reader's browser
  pane pages Closed history the same way the list does.
- The tab counts are counters on the repository (`issueOpenCount`,
  `issueClosedCount`), moved by every sync commit that adds, changes the
  state of, or deletes a row, as the PR counts are. A repository from
  before the counters backfills them once, 100 rows per transaction, and
  hides the counts until it finishes. The Closed count shows only once
  every history page is in. Unlike the PR counts, no reconciliation pass
  checks them for drift.
- The body, comments and events load when the reader opens.
- Search is live and stores nothing.
- The App already has Issues write. It subscribes to the `issues` event,
  and `httpHandlers.ts` stops dropping `issue_comment` events for issues
  that aren't PRs.
- The linked PRs are on the stored issue row
  ([Linked pull requests](#linked-pull-requests)), never read per issue.
- Beside `labels`, which a label write in the reader updates at once, the row
  keeps `syncedLabels`, the label names as the sync last read them, so
  Automations see a label added in Convoy as added
  ([Automations → GitHub transitions](automations.md#github-transitions)).

What each row costs to read:

- The Tracked issue's task lives on the stored issue row as a short
  `trackedTasks` list of `{ projectId, taskId, refNumber }`, one entry per
  project that tracks the issue, because one repository can be connected in
  two projects. The list and the reader pick their own project's entry and
  render the ref with no extra read. The ref number is stored, not the full
  ref, because a project key can be renamed.
- `integrationTrackedIssues` is the source of truth: one row per project,
  repository and number, with the task id and, as of the import, the
  repository's `owner/name`, the title and the issue URL. It names the
  repository by the provider's identity (organization, host, GitHub's
  repository id), not by the repository row, which a retention purge
  deletes. So a purge and a reconnect keep the link, and the issue is never
  imported twice. Task detail reads only these rows and opens the issue by
  `owner/name`, so it still shows where the Task came from after the issue
  or the repository is gone. A sync that stores an issue row again (Closed
  history, a reconnect) copies its entries back from this table.
- Runs badges read `integrationIssueThreads`, one row per thread whose
  Attached issue is that issue: the thread, its runtime, its display
  status, and its title and owner's name (snapshotted, like
  `agentThreadWork`'s). `syncAgentThreadWork` writes it at the same points as
  `agentThreadWork`
  ([agent-automation.md](agent-automation.md#task-work-summary-agentthreadwork)),
  and only when the status, runtime, title or issue changes, each of which
  restamps `updatedAt`; a soft delete removes it.
  Rows are keyed by project and the lowercased `owner/name#n`, like
  `cliThreads.attachedIssue`, so a thread attached before its repository
  is connected still counts, and a reconnect keeps the rows. Each issue
  row on the page subscribes to `integrations.github.issues.threads`: a
  project-access check and one indexed range of up to 100 rows, newest
  `updatedAt` first, so a rename moves a thread to the front. A thread
  status change re-runs only the views that show that issue, and never
  rewrites the issue row. Every member's threads
  show, shared or not, as on a task's Runs cell. The reader's Threads
  list shows only the viewer's own and shared threads, and counts the rest
  ("+1 thread by a teammate") from the same query. The badges' accessible name gives the count ("100+" at the cap)
  and the distinct statuses, e.g. "2 threads: Working, Done".
- The badges open the task table's Runs popover (a bottom drawer on
  mobile): the viewer's latest own thread in a mini preview, the list, and
  a composer with the issue attached. Teammates' threads are info rows
  from the summary rows. Only the open popover subscribes to
  `cli.threads.lists.listByAttachedIssue`. Without threads access the
  badges only show, and a click opens the reader like the rest of the row.

## Tracked issues

A Tracked issue is a stored link from an Issue to a Task. Only Import as
task, Link existing task, and an Automation's Create a task
([Automations → Create a task](automations.md#create-a-task)) write it;
nothing matches it from labels or titles.

- An Issue has at most one Task in each project. A repository connected in
  two projects can have its Issue tracked once in each, because access is
  per project.
- A Task may track several Issues, such as duplicate reports, up to 50.
- Task and Issue states are independent. Closing one never closes the
  other.
- The link survives the Issue being closed, deleted or transferred, so the
  Task still shows where it came from. Only permanently deleting the Task
  removes it; moving it to the trash keeps it. A member can unlink from
  the issue sidebar's Task row.
- Task detail lists its Tracked issues in an Issues row next to Pull
  requests. It reads one indexed range by task, on the detail view only.
- Any member who can create Tasks in the project may import or link. No
  Linked GitHub account is needed, because the member writes nothing to
  GitHub.

### Import as task

Import opens a popup that asks only for the List, with the project's
default task list preselected. The List field opens the task's Move to picker
(search, the default task list, Backlog, then the project's Lists, each with
its color), without Archived. It is reached from the reader's Task row (or
`convoy tasks import-issue`), one Issue at a time. The new Task gets:

- Name: the Issue title.
- Description: the Issue body, with a link back to the Issue at the top.
- Type: the first label, in GitHub's order, whose name matches a project
  task type's name or key, ignoring case (`bug` → Bug). With no match, the
  project's default type. No synonyms: `enhancement` sets nothing.
- Tags: every label name, the matched one included. They are copied once
  and never synced.

Everything else is edited on the Task afterwards. The Task starts in To Do
with no priority, created by the member who imported it.

- Import is an action: the stored list holds no bodies, so it reads every
  issue from GitHub with the installation token first, eight at a time. A
  missing issue, or a number that is a PR, fails the whole import before any
  Task exists. Issues the project already tracks are answered before any
  read. An issue template's `<!-- -->` comments, hidden on GitHub, are
  dropped from the description; inside fenced or inline code they stay,
  since GitHub shows them there.
- The CLI imports with its API key; the web uses the session.
- The reader's Add shows only to members who can create Tasks.
- An Issue the project already tracks is skipped, and the answer names its
  Task.
- The dialog names the issue ("Import #12 as a task") and asks only for
  the List, with no description. The Link picker keeps a line under its
  list saying Convoy posts a "Tracked in Convoy" comment on GitHub. Every
  dialog opened without a trigger returns focus to what opened it.
- Each Issue's Task and link commit in their own transaction, so a long
  body never pushes a batch past Convex's write limits. One call takes up
  to 10 issues ([Back-link on GitHub](#back-link-on-github)).
- A search hit, or an issue Convoy never stored, imports the same way. The
  reader's Task row reads its link, since there is no row to carry it.
- A Task in the trash still tracks its issue until it is permanently
  deleted, so the issue can't be imported again meanwhile. Unlink frees
  it sooner.

### Link existing task

Link existing task, in the reader's Task row, opens
the task picker the thread composer uses (active Tasks of the project) and
links the Issue to the Task picked. It copies nothing onto the Task: no Tags,
no type, no description.

- Like Import, it is an action: it reads the Issue from GitHub first, for the
  title and URL the link keeps and to refuse a missing number or a PR.
- The Task must exist outside the trash. A Task tracks at most 50 Issues,
  the most its Issues row lists, so a permanent delete reaches every link
  in one read.
- An Issue the project already tracks keeps its Task; the answer names it.
- The CLI links with `convoy tasks link-issue <task> <owner/repo#n>`.

### Unlink

The reader's Task row has Unlink, for members who can create Tasks. It
deletes the project's Tracked issue row and the ref on the stored issue row.
The Task is left as it is, and the Issue can be imported or linked again.
Unlink names the Task the reader showed: if the Issue has moved to another
Task since, it fails and asks for a refresh, and if it is already unlinked,
it succeeds. The button is disabled while the call runs. Its toast says the
"Tracked in Convoy" comment stays on GitHub.
There is no CLI command: unlinking is rare, and the reader is where a wrong
link shows.

### Back-link on GitHub

Import, Link existing task, and an Automation's Create a task all mark the
Issue on GitHub
([ADR 0018](../adr/0018-issue-back-links-post-as-the-app.md)):

- They add the shared `convoy` label, color `6e56cf`, creating it in the
  repository first with the description "Tracked in Convoy" when it is
  missing. A deleted label is created again by the next back-link. Adding it
  sets off no "Label added to an issue" Automation.
- They post one comment: "Tracked in Convoy as [OS-123](task URL)".

Both are written with the project's installation token, so they show as
the App's bot account (`convoy[bot]` on Convoy's own App). Both are
best-effort: if GitHub refuses, the Task and the link still exist, and
Convoy logs the refusal. Convoy never reads them back. Unlinking or
deleting the Task leaves them on GitHub. Every other write on this page
acts as the member's own Linked GitHub account
([ADR 0012](../adr/0012-pr-writes-act-as-the-users-own-github-account.md)).

- The back-link runs in the background. The mutation that commits a
  Tracked issue schedules its back-link in the same transaction, so a
  Task that exists always gets one, even when a later issue in the
  import fails. Import and Link answer without waiting for GitHub, and
  the toast and CLI say nothing about it.
- An import's back-links start a second apart, as GitHub asks for writes,
  so one call takes at most 10 issues and the bulk bar disables Import as
  tasks past 10 selected.
- A rate-limited back-link tries again after GitHub's Retry-After, or a
  minute, up to 3 times. Any other refusal skips it. An App without Issues
  write can't mint the token, so every back-link is skipped. If GitHub
  refuses the comment after the label went up, the Issue keeps the label.
- Each back-link mints its own token, with Issues write and Metadata read
  only, and checks for the label before creating it. A create GitHub
  answers with 422 counts only if the label is there on a second check,
  as when another back-link created it in between.
- A back-link is written once per Import or Link. Linking an Issue again
  after Unlink posts a new comment, naming the new Task. An Issue the
  project already tracks gets none.
- A back-link for a repository the project no longer connects is dropped.

## Linked pull requests

An agent that picks up an issue and opens the PR that fixes it links the two
with `convoy issues link-pr owner/repo#12 45`. Only that command links them:
Convoy reads no "Fixes #n" from PR bodies, and nothing unlinks yet.

- The row shows one linked PR with its state icon and number: the newest open
  or draft one, else the newest. The reader's Pull requests row lists them all,
  each with its icon, number and title. Each opens the PR reader in the
  project (`appRoute.projectPullRequest`), with no lookup of link targets.
- The PR must be in the issue's repository, and Convoy must store the issue: an
  open one syncs on its own, and a closed one is stored once the Closed tab
  loads it. An issue Convoy hasn't stored is refused with "try again in a
  moment", and a refresh of it is scheduled, as when its webhook was missed.
  An issue lists up to 10 PRs, and a PR links to up to 50 issues; both caps
  refuse before any GitHub read.
- Linking needs the right to create Tasks in the project, as Import and Link
  do. The CLI links with its API key. Links belong to the repository, not the
  project: every project that connects it sees them, and the right in any one
  of those projects is enough to add one.
- The link uses the stored PR, or GitHub's copy when the PR hasn't synced yet
  (one read with the installation token), so a PR opened a moment ago links at
  once. A link from GitHub's copy also schedules a refresh of the PR, which
  stores it, so its sync keeps the snapshot current even if it closes with no
  webhook. Linking again restores a PR row that was lost (a purge interrupted
  by a reconnect).
- The issue row stores a snapshot of each PR, `linkedPullRequests` of
  `{ number, title, state, draft }`, so the list and the reader read nothing
  more. `integrationIssuePullRequests` holds one row per link, indexed by
  repository and PR number, and by repository and issue number. It is the
  source of truth: a link checks it for a duplicate and the caps, and always
  rewrites the row's snapshot from it. A PR sync write whose title, state or draft flag
  changed, or that stores the PR for the first time, reads that range and
  patches each linked issue row's snapshot. Any other PR write, a push say,
  reads nothing more.
- The links are Convoy's own: GitHub's Development sidebar doesn't show them.
  Deleting an issue row deletes its links in the same transaction, whether the
  issue was deleted or transferred on GitHub or a retention purge removed it,
  so an issue row stored again later (a reconnect) has none.

## Attached issues

Threads attach Issues the way they attach Pull requests
([github-integration.md](github-integration.md#pull-requests-in-threads)):

- A user message carries at most one Attached issue, beside its Task and
  Attached pull request. A thread's Attached issue is the first one sent
  or attached and is never replaced. It is stored indexed so the Issue can
  find its threads.
- The CLI adds `issue(github): owner/repo#412 <url>` before the message
  body. The prompt carries the reference, not the body; the agent reads
  the Issue with `gh issue view`.
- The Runs popover's new thread, and the reader's composer in thread
  mode, open the composer with the issue pill in place.

How it's built:

- `cliThreads.attachedIssue` and `cliMessages.issue` hold `owner`, `name`,
  `number` and the lowercased `ref`, the same shape as an Attached pull
  request. `by_project_attachedIssueRef_deleted_inline_lastActivity` finds a
  project's threads for one Issue.
- `cliThreads.create` and `cliMessages.send` take `issueUrl`;
  `cli.threads.core.attachIssue` takes `issue`. Each accepts a github.com
  issue URL or `owner/repo#number` and rejects anything else with "Not a
  GitHub issue URL". An Issue alone is a message and titles a new thread
  `owner/name#number`. A fork copies the thread's and each message's Issue.
  Editing the last message keeps its Issue as a locked pill; unlike a PR, it
  can't be swapped or removed. The `issue(github):` line needs CLI 0.228.0:
  an older CLI drops the field, so the composer disables Send and shows a
  warning icon whose popover says to update, while the selected profile runs
  an older one. A message with an Issue
  is never sent as a native runtime command: a raw command skips the
  message envelope, so the agent would not see the `issue(github):` line.
- The Runs popover's new thread opens `/threads?attachedIssue=owner/name%23412`. The
  reader's Activity composer starts threads with the pill locked, and its
  Threads property and Activity list the viewer's own and teammates' shared
  threads, like the PR reader.
- The pill reads the stored issue's title and state live
  (`integrations.github.issues.getAttached`), and opens the reader. Outside
  the connected repositories it shows `owner/name#number` and opens GitHub.
- Not yet: workflow runs don't carry an Issue, so an issue composer offers
  no workflow, and a run started with an Issue attached is refused. The
  thread shows its Issue only on the message that carried it: no header
  link and no sidebar tab, so an Issue attached by CLI or MCP shows only in
  the issue's Threads.

## CLI and MCP

- `convoy tasks import-issue <owner/repo#n> [--list <ref>]`
- `convoy tasks link-issue <task> <owner/repo#n>`
- `convoy threads attach-issue <thread> <owner/repo#n>`
- `convoy issues link-pr <owner/repo#n> <pr>`
- MCP `attach_issue_to_thread`, mirroring `attach_pull_request_to_thread`.

There is no `convoy issues list`, `comment`, `close` or `edit`: agents use
`gh` (`gh issue edit` for the title, body, labels and assignees), as they
do for PRs. `link-pr` has no MCP tool: the agent that opened the PR has a
shell.
