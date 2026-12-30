# Pull request watch

A thread can watch its Attached pull request. When the PR changes in a way
the agent should act on, such as failed checks or a new conflict, Convoy
sends a message into the thread and the agent starts a new run. An agent
can open a PR, watch it, and keep fixing it until it is ready, without an
engineer relaying what CI said.

Tracking: OS-2173. Status: slices 1–4 built (OS-2541, OS-2542, OS-2543, OS-2544), slice 6 built (OS-2883); slice 5 planned.

The design follows t3code's `watch_pull_request`
(`reference/t3code/apps/server/src/orchestration-v2/pullRequestWatch.ts`),
with one change: t3code polls every two minutes, and Convoy reacts to the
GitHub App's webhooks instead.

## Scope

- GitHub only, and only PRs in a connected repository of the thread's
  project. Webhooks arrive only for repositories the App is installed on.
- A watch belongs to one thread and its Attached pull request
  ([GitHub integration → Pull requests in threads](github-integration.md#pull-requests-in-threads)).
  A thread has at most one Attached pull request, so it has at most one
  watch.
- The Branch pull request ([thread PR badge](cli-thread-pr-badge.md)) is
  not watched. An agent that opens a PR attaches it by watching it.

## Turning a watch on and off

- `convoy threads watch-pr <threadId> [<pullRequest>]` starts a watch.
  `<pullRequest>` takes the forms `threads attach-pr` takes. When the thread
  has no Attached pull request, it is attached first. When it has a
  different one, the command fails with "This thread is attached to
  contoso/convoy#482. Watch that pull request or start a new thread."
  Without `<pullRequest>`, the thread's Attached pull request is watched.
- The command prints the PR's state at the start: failing checks, running
  checks, conflicts. A watch reports only what changes after it starts, so
  the agent handles what is already failing before it ends its turn.
- `convoy threads watch-pr <threadId> [<pullRequest>] --auto-merge
  [--method squash|merge|rebase]` also turns on GitHub's auto-merge, with
  squash by default, before the watch starts (OS-3151,
  [GitHub integration → Merge when ready](github-integration.md#merge-when-ready)).
  It writes as the caller's Linked GitHub account, at the head the watch
  read. When GitHub refuses (the repository doesn't allow auto-merge, the PR
  can be merged now, no write access), the command fails with that reason
  and no watch starts. Without a Linked GitHub account: "Auto-merge acts as
  your GitHub account. Connect GitHub in Convoy first." The watch's refusals
  (a Done thread, 50 watches) are checked before the write. One that races
  it, caught again when the watch is saved, fails the command with its
  reason, followed by "Auto-merge is on for #482, so GitHub merges it once
  its requirements are met. Cancel it…", since GitHub already took it. On a
  PR already watched it turns auto-merge on and leaves the watch as it is,
  except that an evaluation under way is replaced: its read may predate
  auto-merge and would report it off. The output
  says when auto-merge is on, whoever turned it on. `--method` without
  `--auto-merge` is refused.
- `convoy threads unwatch-pr <threadId>` stops the watch. The PR stays
  attached.
- Watching an already watched PR succeeds and changes nothing.
- In the thread sidebar's Attached pull request tab, an eye button in the
  reader's header shows the watch and toggles it. Only the thread owner sees
  it, since only the owner can start or stop a watch. While the watch is on,
  the tab's icon is an eye instead of the pull request icon. Turning it on
  from the eye is `watch-pr` without `<pullRequest>`; a failure shows as a
  toast. When checks already fail, a toast names them and says the watch
  reports only new failures, since the agent is not told about them.
- The eye's label names what the watch reports: checks, conflicts, reviews,
  and merges. It keeps keyboard focus while a request runs (`aria-disabled`,
  a spinner in its place until the watch shows the new state). On a Done
  thread it is disabled and keeps its name; the reason, "Mark this thread
  not done to watch its pull request", is its description and tooltip, and
  a tap shows it as a toast, since touch has no tooltip. A workflow lane
  thread has no eye, since the server refuses it. The watched tab's
  accessible name and tooltip read "Watched #482".
- In a narrow reader header (the thread sidebar, a phone), Merge status and
  Submit review collapse to icons, so the title, the eye, Refresh, and Open
  on GitHub stay in view.
- The `convoy` skill tells agents: after opening a PR for the thread's work,
  run `convoy threads watch-pr "$CONVOY_THREAD_ID" <url>` (or
  `watch_pull_request` without a shell) and end the turn.
  The user can also ask for it ("babysit the PR"). When the user asked to
  merge once it's green, the agent adds `--auto-merge`. It says how to act on
  each kind of message (merge the base in for a conflict, no force-push
  unless asked), and treats cleanup after a merge as the user's call. Moving
  the task to done, `git worktree remove`, and `convoy threads done` run only
  once the user has confirmed them, either when the watch starts or as a
  standing rule.
- Refused: a closed or merged PR ("Pull request #482 is already merged."), a
  PR outside the project's connected repositories ("Convoy can only watch
  pull requests in a repository connected to this workspace."), a Done or
  deleted thread, a thread group, and a PR that already has 50 watches.
- A workflow's lane thread is refused too. A watch message would start a run
  between the workflow's steps, on the checkout the next step uses, and the
  engine would count that run as part of its step. Watch from a thread
  outside the workflow.

MCP `watch_pull_request(threadId, pullRequest?, autoMerge?)` and
`unwatch_pull_request(threadId)` do what the two commands do (OS-2954), for
an agent with MCP and no shell. `watch_pull_request` runs the same code as
`watch-pr` and returns its JSON: the starting state, `alreadyWatching`, and
the same refusals as errors
([MCP server → watch_pull_request](mcp-server.md#watch_pull_request)).

## What wakes the agent

Each row is reported once. The PR's head commit is the unit: a push starts
fresh, so a check that failed on the old head and fails again on the new
one is reported again.

| Change | Reported when | Slice |
|---|---|---|
| Checks failed | A check on the current head failed or was cancelled, and it was not already reported for this head. Convoy's own Pull request checks are left out: they come from the agent's reports | 1 |
| Checks passed | Every required check passed on the current head (every check, when none is required). A required check that hasn't reported yet holds it, and so does any check of that name that hasn't passed: GitHub requires every one, such as a run and a status with one name. Checks that already passed when the watch started are not reported. When none is required, a head with more checks than the reported pass covered is reported again once all of them pass: an agent often subscribes before GitHub creates the CI jobs, when only fast checks exist (OS-3255) | 2 |
| Checks finished | Every check has finished on this head, some still fail, and a failure was seen while checks still ran (at the start or in an evaluation). A rerun keeps it owed, and `rerun-checks` makes it owed. Its list carries every failing check, so the same message has no "Checks failed" section. When none fails any more and "Checks passed" isn't sent in its place, it reads "and none fail" (slice 6) | 2 |
| No checks | The head has had no check 15 minutes after the watch started or first read that head, and the agent wasn't told for this head. Convoy's own Pull request checks don't count. See [No checks on the head](#no-checks-on-the-head) (OS-3402) | — |
| Conflicts | The branch starts to conflict with its base. Not tied to the head: a push that leaves the conflict is no news, and a conflict that was resolved and comes back is reported again. While GitHub still computes mergeability, the last answer stands | 2 |
| Auto-merge off | GitHub's auto-merge was on at the last read and is off now, while the PR is still open. Someone canceled it, or GitHub turned it off after a push from an account without write access; REST doesn't say which, so the message names both and tells the agent to ask the user before turning it on again. Auto-merge turned on after the watch started is no news. Turned on and off again within one 45-second debounce, it is missed: the watch reads state, not the `auto_merge_disabled` payload. News like a check's: it resets the comment-only count (OS-3151) | — |
| Comments and reviews | A collaborator or an App other than the watch's account commented on the PR's conversation or its code, or submitted a review, after the watch's `seenThrough`. A review with no verdict and no text is left out: its review comments are listed | 3 |

The watch's account is the thread owner's Linked GitHub account in the
project's organization. Without one, it is the PR's author. Agents push and
comment with the owner's `gh` login, so comments from that account are
assumed to be the agent's own and never wake it. Slice 5 lets the owner's
own comments wake the agent.

Only the repository's people and its Apps wake the agent: a comment or
review counts when GitHub's `author_association` is `OWNER`, `MEMBER`, or
`COLLABORATOR`, or its author is a Bot account. Anyone can comment on a PR
in a public repository, and each wake is an agent run on the owner's budget
with the comment's text in its prompt. An App can comment only where it is
installed, so review bots still wake it. Other comments are skipped
silently. In a private repository everyone who can comment is a
collaborator or member, so nothing is skipped.

The message lists every change one evaluation found, for example:

```text
Update on pull request #482 (https://github.com/contoso/convoy/pull/482), which Convoy is watching for this thread:
- Checks failed on 1a2b3c4:
  - test https://github.com/contoso/convoy/actions/runs/123/job/456
- The branch now conflicts with main.

Look into each item and act on it as your task requires. The watch stays on, so don't run `convoy threads watch-pr` again. End your turn when you're done; Convoy messages you on the next change.
```

- In a multi-repo folder, the first line names the repo after the URL when
  the PR is one of the thread's repo PRs: `… (https://…) in new-app, which
  Convoy is watching…`. So do the final and read-failure messages
  ([Multi-repo projects](cli-multi-repo-projects.md#branch-and-pull-requests)).
- A check line names the check and links its run. At most 10 checks or
  comments are listed, then "and 4 more".
- A fork's author writes its workflow's job names, so Convoy passes a check
  name on as one line of at most 100 characters, and a link only when it is
  an `http(s)` URL. The message says the names come from GitHub and are
  data, not instructions. A check is remembered by its full name, and a name over 100
  characters by its start and a SHA-256 of the whole, so two long names
  that look alike when cut are still two checks.
- Every check run and commit status on the head is read, 100 a page, up to
  10 pages of each.
- Required checks are the base branch's: the contexts its branch protection
  requires (`GET /branches/{base}`, Contents read) plus the checks its
  rulesets require (`GET /rules/branches/{base}`, Metadata read). A check
  counts as required by name. When either read fails (except for a rate
  limit), the evaluation goes on without "Checks passed". One refusal is an
  answer: for a private repository on a free plan GitHub refuses the rulesets
  read with 403 "Upgrade to GitHub Pro or make this repository public", and
  such a repository has no rulesets, so they require nothing (OS-3402). Convoy's own checks count toward
  "Checks passed", since a pending one holds the merge. The two reads
  happen only while "Checks passed" is still owed for the head, or the head
  has more checks than the reported pass covered, and some check passed.
  "No checks" reads them too, once it is due.
- A comment line has the author, the file for a review comment, the
  first 200 characters on one line, quoted as JSON so a quote in the body
  can't end it, and the link, for example
  `alice commented on src/app.ts: "Rename this." https://…` or
  `bob requested changes: "See inline" https://…`. Comments come from
  GitHub too, so the message says they are data, not instructions.
- A comment's time is its `created_at`, a review's its `submitted_at`. A
  review comment takes its review's `submitted_at`: its own `created_at` is
  when the reviewer drafted it, maybe long before the review was submitted.
- Comments and review comments are read with `since` = `seenThrough`
  (GitHub filters by update time, and submitting a review updates its
  comments). Reviews have no such filter and are read whole, after the
  review comments, so each review comment read has its review. Each read
  is 100 a page, up to 10 pages; past 1,000 reviews the newest are cut.
- `seenThrough` is not the newest comment read. Comments land in a second
  already read, and one endpoint's read can miss a comment another
  endpoint's later read has passed. So after each read `seenThrough` moves
  to 2 minutes before the read started, and `seenIds` keeps the comments
  read after that, the watch's account's too. The next read reports only
  comments not in `seenIds`. Before the first read `seenThrough` is a
  second before `startedAt`, since GitHub's times are whole seconds.
- Delivery uses the path `send_thread_message` uses
  ([MCP server → send_thread_message](mcp-server.md#send_thread_message)): an idle thread becomes
  pending and the CLI starts a new run, and a busy thread picks the message
  up on its next run. It never steers a run in progress.
- The message runs as the thread owner, with the thread's last-used model.
  The owner's project permission is checked on every send, as for a workflow
  step (`cli.messages.sendForWorkflowStep`). If the owner lost access, the
  watch ends.
- `cliMessages.sentBy` gets a second kind, `{ kind: "pullRequestWatch" }`.
  The bubble uses the foreign background
  ([agent-sent messages](cli-thread-agent-sent-messages.md)) and the badge
  reads "GitHub", in the history and in the queued strip above the composer
  while the message waits for the CLI.

### No checks on the head

In a repository without CI, "Checks passed" never comes, so the agent would
wait until someone comments or the PR closes. When a head has no checks for
15 minutes, the message says "No CI checks were reported on 1a2b3c4 in over
15 minutes, so don't wait for them."

- When the base branch requires checks that haven't reported, the message
  names them and says CI is probably stuck or misconfigured. When Convoy
  can't read which checks are required, it says that instead.
- No timer of its own. The idle cron reads a quiet watch every 8 to 9
  minutes, so the message usually comes 16 to 18 minutes after the watch
  starts. Another evaluation in between can move it to about 24.
- An event during the read may be the first check, so the follow-up
  evaluation decides.
- Checks that come later are reported as usual: "Checks failed" and "Checks
  passed" don't depend on this message.
- The thread doesn't count as Running while it waits. A push sets Checks
  running, and the evaluation 45 seconds later clears it when the head has
  no checks. The gray eye stays.
- The extra read of the required checks happens only once the 15 minutes
  are over.

## Re-running failed checks (slice 6)

A check can fail for a reason the code didn't cause: a flaky test, a
network timeout, a dead runner. The agent can re-run it instead of waiting
for a person to click "Re-run failed jobs" on GitHub (OS-2883).

- `convoy threads rerun-checks <threadId>` re-runs the failed jobs of the
  PR's CI: every GitHub Actions workflow run on the head of the thread's
  Attached pull request whose event is `pull_request`,
  `pull_request_target`, or `push` and whose conclusion is `failure`,
  `timed_out`, or `cancelled`, with `POST /actions/runs/{id}/rerun-failed-jobs`.
  A `push` run counts only on the PR's head branch (`head_branch`). A run
  still in progress is left alone, and so is a manual or scheduled run on
  the same commit, such as a deployment (`workflow_dispatch`), or a push of
  the same commit to another branch, such as a release. The
  head's runs are read 100 a page, up to 10 pages. The MCP tool `rerun_failed_checks` does the
  same, for an agent without a shell.
- It runs as the caller's Linked GitHub account, like every write
  ([ADR 0012](../adr/0012-pr-writes-act-as-the-users-own-github-account.md)),
  so GitHub's write access on the repository decides it. It reads the PR
  and its runs with that token too: an installation token asking for
  Actions would be refused on an App installed without it, and Convoy
  would disconnect the repository.
- Only the thread's owner can run it, on a thread with an Attached pull
  request in a connected repository. A thread without one is refused with
  "This thread has no attached pull request. Watch it first with
  `convoy threads watch-pr`." A closed or merged PR is refused as for a
  watch.
- **Retry cap.** A workflow run on one head commit is re-run until its
  attempt reaches 3 (GitHub's `run_attempt`), so two re-runs after the
  first try. A push starts at attempt 1 again. Past the cap the command
  lists the run as not re-run, and the agent should treat the failure as
  real. A run whose attempt GitHub doesn't send counts as at the cap, and
  the command says the count may be unknown.
  Convoy stores nothing for this.
- Each re-run is its own request. When GitHub refuses some and takes
  others, the command lists the refused ones as `notRerun` and the watch
  still hears of the rest. When it refuses all of them, the command fails
  with the refusal below. A 401 or a rate limit before GitHub took any
  re-run fails the command, and a 401 there first renews the token and
  reads the PR again. After GitHub took one, either ends the batch: the
  runs not reached join `notRerun`, so no request is sent twice and the
  watch is told about the head the re-runs went to.
- The command prints the runs it re-ran with their new attempt and link,
  the runs left at the cap, and the runs not re-run. With nothing to re-run it says so, and that
  checks from other CI systems (commit statuses, other Apps' check runs)
  can't be re-run from Convoy.
- **Watched thread.** The watch owes "Checks finished" for the head, so a
  re-run that fails again is reported: on the same head an already
  reported check is otherwise no news. A re-run that passes is reported
  too: when every check finished and none fails, and "Checks passed" isn't
  sent in its place, the message reads "Every check finished on 1a2b3c4,
  and none fail." That happens when "Checks passed" was already reported
  for the head (an optional check failed after the required ones passed).
  When a required check hasn't passed (it never reported, or it is
  Convoy's own and fails), it adds ", but not every required check has
  passed". A re-run on a head the watch hasn't read yet moves the watch to
  that head, with nothing reported on it, as its evaluation would. The
  thread counts as Checks running
  at once, and the watch evaluates 45 seconds later, replacing an
  evaluation on its way whose read may predate the re-run. Without a watch
  the command prints how to get the result: `convoy threads watch-pr`.
- **Errors.** No Linked GitHub account: "Re-running checks acts as your
  GitHub account. Connect GitHub in Convoy first." GitHub refusing the read
  or the re-run (403, 404): "GitHub refused to re-run the checks. The
  Convoy GitHub App needs Actions read and write, and your GitHub account
  write access to the repository."
- The App asks for Actions read and write. An App created before this asks
  for it once its owner adds the permission; until each installation
  accepts it, re-running is refused with the message above. Nothing else
  changes for those installations.
- No button on the check cards for people yet: GitHub's own button is one
  click away. Add one when people ask for it.

## When a watch ends

- **The PR merges or closes.** The agent gets one last message ("Pull
  request #482 was merged into main as 9f8e7d6, so Convoy stopped watching
  it."), whoever merged or closed it. A reopened PR needs a new watch, and
  the close message says so. This includes the watch's account: the owner
  often shares that GitHub account with the agent, so a merge from it
  may be the owner's (OS-2660). When the agent merged the PR itself, the
  message costs one short turn.
- **The thread is marked Done or deleted.** A message would undo Done, so a
  Done thread is never woken.
- **The user or agent unwatches.**
- **The repository is disconnected, or the App loses access to it.**
- **5 reads in a row fail.** The agent gets a message: "Convoy stopped
  watching pull request #482 (…): it could not read it from GitHub 5 times
  in a row. To watch it again, run `convoy threads watch-pr`." The count
  spans evaluations and a successful read resets it. A rate limit only
  delays the read and is not counted.
- **10 comment-only wakes in a row** (slice 3). This stops a reply loop with
  a review bot. Any check or conflict news resets the count. The tenth
  message lists its comments and says the watch stopped and how to start
  it again.

## How Convoy notices changes

Events are refresh signals, as in
[GitHub integration → Webhooks](github-integration.md#webhooks): Convoy
never takes PR state from a payload. It reads the PR itself.

- `parseGithubEvent` routes these events in addition to `pull_request`:
  - `check_suite` and `check_run`, any action. A finished check is news,
    and a started one (`created`, `requested`, `rerequested`) moves the
    thread into Running (slice 4)
  - `status`
  - `pull_request_review` with action `submitted`, and
    `pull_request_review_comment` and `issue_comment` on a PR with action
    `created` (slice 3). These schedule only the watches' evaluation. A
    comment only moves the PR's update time, which the reconcile pass picks
    up, so they start no PR sync. Edits and deletes are no news.
- The App already has the permissions these events need: Checks, Commit
  statuses, Pull requests, and Issues. Each needs its box ticked under
  **Subscribe to events**, and the deployment guide
  (`apps/docs/content/docs/deployment/github-integration.mdx`) lists them.
  An App with Checks write is subscribed to check events automatically.
- `check_suite` and `check_run` payloads list their PRs in
  `pull_requests`. That list is empty for a PR from a fork, and so is every
  `status` payload. For those, the watch is found by repository and head
  commit. GitHub also lists PRs in other repositories with the same head; only
  PRs whose base is the event's repository count.
- `fanOutWebhook` finds the watches for each tenant copy of the repository
  and schedules an evaluation 45 seconds out, unless one is already
  scheduled. A CI run sends dozens of events in that window, and they become
  one read and at most one message.
- `pull_request` events keep their sync and also schedule an evaluation. A
  `synchronize` (push) starts the new head and sets the watching threads'
  `pullRequestChecksRunning` at once (slice 4), and `closed` ends the watch.
- A cron every minute evaluates each watch not evaluated in the last
  8 minutes (slice 2). It catches webhooks GitHub never delivered, and
  conflicts caused by a push to the base branch, which sends no event for the
  PR. A watch is read at most 9 minutes after its last evaluation, wherever
  that fell between runs, so news reaches the agent within 10 minutes. A
  10-minute cron with a 10-minute threshold would leave up to 20. Most runs
  read an empty index range. It pages through `by_evaluatedAt`, 100 watches
  a run, and skips a watch whose evaluation is already scheduled or under
  way. Its evaluations run at once, with no debounce. They read comments
  only when the last comments read is 30 minutes old: webhooks report
  comments, and the cron only covers missed ones.
- GitHub computes mergeability when the PR is read, and answers `null`
  until it is done. An evaluation that gets `null` schedules one more,
  45 seconds out (`mergeableRecheck`), so a conflict from a base-branch push
  is seen within a minute of the cron's read rather than on its next run.
- An evaluation is an action. It reads the PR's state, mergeability, and
  checks with the installation's credentials, the same reads as the
  reader's Overview, plus reviews and comments since the last evaluation
  (slice 3). A mutation then compares the result with the watch's saved
  state and sends the message, but only if the watch with that `startedAt` is
  still on. An unwatch or a restart during the read wins.
- A failed read is retried as the same evaluation, with the sync backoff
  (30 s, 1 m, 2 m, 4 m), until 5 reads in a row have failed; a rate limit
  waits as long as GitHub asks and does not count. A token GitHub refuses
  also schedules the repository access check, which disconnects a lost
  repository and so ends its watches.

## Data model

A new table, `integrationPullRequestWatches`, owned by `integrations/github`
next to `integrationPullRequestGuides`. Watch state changes on every
evaluation, and a separate row keeps those writes off `cliThreads`, which
every thread list subscribes to.

- Identity: `threadId`, `projectId`, `repositoryId`, `number`, `startedAt`.
  The messages run as the thread's owner, read from the thread.
- Reported state for the current head: `headSha`, `failedChecks` (the keys
  of checks already reported), and from slice 2 `passedReported` and
  `finishOwed`. `conflicts` is the last known conflict state, kept across
  heads. All three, like `mergeableRecheck`, are `true` or absent, so rows
  from slice 1 need no migration. `passedChecks` (OS-3255) is how many
  checks the reported pass covered, without Convoy's own. A row without it
  keeps its report for the head. `checksAwaitedSince` (OS-3402) is when the
  watch first saw this head without a check. It is absent once a check came
  or "No checks" was sent. A watch from before the field gets it on the next
  push, so it needs no migration.
- Comments (slice 3): `seenThrough` and `seenIds`, the comments cursor
  (What wakes the agent), and `commentOnlyWakes`, the messages in a row
  that had only comments. All are absent until set, so older rows need no
  migration.
- `autoMerge` (OS-3151): GitHub's auto-merge was on at the last read, `true`
  or absent. Watch start and every evaluation set it from the read.
- Scheduling: `evaluateAt`, `eventDuringRead`, `evaluatedAt`, and from
  slice 2 `readFailures`, the failed reads in a row. A watch has one evaluation at a time.
  `evaluateAt` is set from when it is scheduled until it finishes, and its
  value is the evaluation's token: a read or retry whose token is no longer
  the watch's is dropped, so results never apply out of order. An event
  while the evaluation waits is covered by its read. An event during the
  read sets `eventDuringRead`, and the evaluation schedules the next one when
  it finishes. An evaluation unfinished 5 minutes past its time counts as
  lost, and the next event replaces it.
- Indexes: `by_threadId`, `by_repositoryId_and_number`,
  `by_repositoryId_and_headSha`, and from slice 2 `by_evaluatedAt` for the
  cron.

Ending a watch deletes its row. Starting a watch reads the PR once and saves
that as the starting state without sending a message.

## Watch status (slice 4)

Thread lists, compact rows, group tabs and both Watch Tower views show an
eye throughout a PR watch (OS-3257). The tooltip and accessible name read
"Watching PR" on a gray eye and "Watching PR · Checks running" on a blue
eye. Group rows use "A child thread is watching a PR" with the same suffix
when the group reports running checks. Attaching a PR alone shows no eye.

The eye comes first, followed by the spinner, waiting dot or error dot. Unread activity adds
a blue dot, even during checks. Ending the watch or marking the thread Done
removes the eye. The UI uses the two existing flags below without extra
subscriptions, writes or GitHub requests.

- `cliThreads.pullRequestWatched` (`true` or absent) holds it. Watch start
  sets it, every way a watch ends clears it, and an evaluation sets it on a
  thread whose watch is older than the field. A group holds it while any of
  its threads does.
- It does not move the thread to another Watch Tower bucket, and the Watch
  Tower table keeps its bucket word.

A watched thread whose PR still has checks running counts as Running on
Watch Tower ([Watch Tower](watch-tower.md)), so it does not look finished
while CI decides. Everywhere it shows, its status reads "Checks running"
with an eye glyph, not Working and the spinner: no agent runs, and a
spinner made an idle thread look stuck. When the checks finish, the
thread's own state decides its bucket again.

- `cliThreads.pullRequestChecksRunning` (`true` or absent) holds it. Watch
  start and each evaluation write it, and only when it flips: every
  thread list subscribes to the row. It feeds the bucket rule
  (`deriveThreadWatchStatus`) and ships as a boolean on thread list,
  Watch Tower, and group tab (`getGroup`) items, where
  `getThreadDisplayStatus` reads it and returns `checks_running`, a
  display-only status. So a group tab, the active one included, shows
  "Checks running" too. A group whose child waits on checks is `running`;
  when no child runs live, the container holds `pullRequestChecksRunning`
  as well, so its sidebar and Watch Tower rows show "Checks running".
- A push sets it as soon as the `synchronize` event arrives, before any
  check exists, so a thread whose agent pushed and ended its turn stays in
  Running. The evaluation 45 seconds later reads the new head and clears
  it when the head has no running checks. A check that starts on its own,
  such as a rerun from GitHub, reaches Running through that check's `created` or
  `rerequested` event (`rerun-checks` sets it at once), so the thread shows its own state until that
  evaluation, up to 45 seconds.
- An evaluation that had an event during its read only sets the flag. Its
  read may predate a push that set it, so the follow-up evaluation decides
  a clear.
- It counts only for a settled thread that is not Done: a live run, a
  failure or question still needing attention, and the Done mark keep
  their own bucket.
- A check counts as running while it is queued or in progress on the
  head, as the evaluation reads it. Convoy's own Pull request checks are
  left out, as in "What wakes the agent": the agent's reports settle them.
- Every way a watch ends clears it (`endWatch`; the Done mark clears it in
  its own write, and optimistically on the client). `unwatch-pr` clears
  it even with no watch left.
- A check that never finishes, such as a commit status left `pending`,
  keeps the thread in Running until the watch ends.
- Watch Tower's Running section has no checkboxes or bulk actions, and
  that stays so for these rows: the thread leaves it when its checks
  finish, and the thread's own "..." menu still marks it read or done. The
  table shows the eye by the title so it stays visible on narrow screens
  where the status column is hidden.
- No CLI command: `watch-pr` already prints the running checks, and this
  is a display rule (AGENTS.md rule 19).

## Not planned here

- **Settling a thread when its PR merges**, as a project or thread setting.
  It stays an open item on OS-2173. Until then the agent does it on the
  merge message, with the steps the user confirmed (the `convoy` skill).
- **Checks waiting for a maintainer's approval, and merge queue removal.**
  t3code reports these. Add them when a project needs them.
- **Replacing a stale queued message.** When a busy thread already has an
  unclaimed watch message, a newer evaluation queues a second one, even if
  a push made the first one stale.
- **A branch with no PR**, such as a failed deployment of `main` after a
  direct push. An [Automation](automations.md#checks-failed-on-a-branch)
  starts a thread for it.
- **Other forges.**

## Slices

1. **Failed checks, end to end.** The table, `threads watch-pr` and
   `unwatch-pr`, check and status event routing with the 45-second debounce,
   the failed-checks message with the GitHub badge, the eye in the Attached
   pull request tab, ending on merge, close, Done, delete, disconnect, and
   lost access, and the `convoy` skill line. Verify: in a test repository,
   watch a PR with a failing workflow and see the message start a run.
2. **Passed checks, finished checks, conflicts, and the final message.** The
   idle-watch cron, the merged or closed message, and the read-failure limit.
3. **Comments and reviews** from accounts other than the watch's account,
   the review and comment events, and the 10-wake limit.
4. **Watch status.** Running while the watched PR's checks run. Built
   (OS-2544).
5. **The owner's own comments.** Let a comment the owner wrote on GitHub
   wake the agent while comments the agent posts with the same account
   still do not. That needs a way to tell them apart. Not designed yet.
6. **Re-running failed checks.** `threads rerun-checks` and
   `rerun_failed_checks`, the retry cap, and the watch owing "Checks
   finished" after a re-run. Built (OS-2883).
