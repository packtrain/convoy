# GitHub integration and PR browsing

Planning specification for OS-1852 under OS-1371. Product decisions below
are accepted from the planning interviews; the second one (2026-10-24 to
2026-10-26) widened the scope from read-only browsing to the full feature set
designed in the [playground prototype](playground-github-integration.md).
Slices 1 (OS-2178), 2 (OS-2179), 3 (OS-2180), 4 (OS-2181), 6 (OS-2183), 6.1 (OS-2434), 7 (OS-2184), 8 (OS-2185), and 9 (OS-2186) are implemented; see
[As built](#as-built). The other technical defaults are still proposals.

## Scope

Provide a project Integrations settings page and a Pull requests page in
the main left navigation. GitHub.com is the first provider, with the same
features on hosted and self-hosted Convoy. Keep the integration code in an
isolated domain so another provider can be added without spreading its
rules through tasks, threads, or project settings.

The plan covers reading (PR metadata, live search, details, diffs, whole
changed-file contents, the Overview, merge status, and stacks), Guides, and
writing to GitHub as each member's own account (comments, reviews, state
changes, merge, and editing). It ships in the priority order under
[Delivery as vertical slices](#delivery-as-vertical-slices).

Outside this plan: GitHub Enterprise Server (OS-2025), GitHub events in Watch Tower
(OS-2173), and asking about a Guide step, which waits for shared remote
environments. Future CLI-driven priority and review layers still motivate
persistent PR records; do not add their schemas or execution flows.

## Project Integrations page

Build the Integrations settings content as a dedicated feature subtree,
mounted at the project settings Integrations section. Expose its route
independently of unrelated mock settings. The playground prototype at
`/playground/github-integration` is the design reference and stays as is.
PR browsing remains a separate main-navigation page.

The proposed page provides:

- GitHub connection status and Connect for project admins.
- Installation/account identity and repository selection.
- Initial import progress, last successful sync, and actionable errors.
- Repository removal, Disconnect, and Reconnect, with the 30-day retention
  policy explained before disconnecting. Removal never needs GitHub access.
- A configuration-unavailable state when deployment credentials are absent.

Use existing settings layout, empty-state, and skeleton components. Never
ask project members to enter an App private key in this page. Deployment
operators supply backend configuration separately.

## Pull request settings

Project settings has a Pull requests section, next to Integrations, for what
Convoy does with a project's pull requests whatever Git host they come from.
It holds:

- Checks: the default Checklist for pull requests (a picker that sends
  `checklists.setDefaults` with no task types, so their defaults stay) and
  "Publish results to the Git host". Both also stay in Settings → Checks,
  so people who set up checks there still find them.
- The Guide prompt ([Prompt](#prompt)), which lives only here.

The checks rows sit at the top with no heading of their own, a divider
separates them from the Guide prompt, and Save prompt sits inside the Guide
prompt's group. Members without `PROJECT_UPDATE` see one note at the top
("Only workspace admins can change pull request settings.") and every control
read-only.

## Authorization and connection ownership

Connecting requires Convoy project-admin permission and GitHub repository
admin permission for every selected repository. There is no additional
Convoy organization-admin approval gate. Verify both identities and bind
the setup flow to the signed-in user and intended project. Possession of an
installation ID is not proof of authority.

Connected content is readable by all project members, including viewers,
without individual GitHub authorization. Writes are different; see
[GitHub accounts and permissions](#github-accounts-and-permissions). Repository selection must make
this sharing behavior clear. Project membership remains mandatory; an
organization role alone does not grant project-content access.

The connection belongs to the project, independently of the installer.
It survives that person's departure or loss of personal GitHub access while
the App retains repository access. Remove the person's access and personal
credentials without stopping installation-based synchronization. Other
admins can connect or extend access after the same authorization checks.
Project admins can disconnect their project's connection.

A repository may connect to several projects. Each project must have its
own authorized association. A stored PR or an installation ID alone never
authorizes another project to read its data.

## Persistence boundaries

| Entry point | GitHub access | PR metadata write |
| --- | --- | --- |
| Open PR list | Initial import and backend sync | Yes |
| Closed/merged history page | Fetch requested page when needed | Yes, deduplicated |
| Search and search pagination | Live backend search | No |
| Open a search result or existing PR link | Live detail/changes as needed | No write caused by browsing |
| Request a Guide | Agent reads with `gh` on the member's machine | Yes, the PR and its Guide |
| Future processing action | Outside this plan | Defined with that feature |

Store PR identity, title/description, author, state/draft flag, labels,
branches and commit identities, timestamps, and sync status. Render the
ordinary PR list from stored metadata. Detailed CI/review data, diffs,
and whole changed-file contents load on demand. Do not synchronize CI or
review summaries for list badges.

Searching or opening a result must not create or update PR metadata. The
reader accepts repository/PR identity without requiring a stored row.
Independently running synchronization may update an already tracked PR;
that is not a side effect of browsing. Requesting a Guide is an explicit
action, so it stores the PR's metadata if it isn't stored yet. Task
references come from the PR's own fields; see
[Pull requests and Tasks](#pull-requests-and-tasks).

See [the storage decision](../adr/0010-store-pr-metadata-fetch-changes-on-demand.md).

## Lists, history, and search

The default list shows open PRs including drafts, newest updated first.
Provide repository, state, and author filters. Search queries GitHub across
all states unless the user explicitly filters it.

Import open/draft PRs in resumable background work when a repository is
connected. Render available records during import and show progress. Keep
tracked PRs when they close or merge.

Opening the closed/merged view loads its newest page and stores that page's
metadata. Navigating older pages loads and stores them on demand. There is
no separate Load older PRs confirmation or full historical backfill.
Subsequent readers reuse imported metadata within its authorized scope.
Concurrent page requests must not create duplicate records.

Page coverage is distinct from PR existence. Having some closed PRs does
not prove a requested page is complete. GitHub pagination can move as PRs
change, so page numbers are not permanent historical snapshots.

Live search must be scoped by the backend to the project's connected
repositories. Do not let user query syntax expand that scope. Check every
returned repository before returning results. Search results are temporary;
they neither import history nor mark history pages complete.

Show GitHub's capped or incomplete search results and invite narrowing by
repository or date. A zero-result search is not proof that a known PR does
not exist. Known task links use direct repository/PR lookup.

## PR reader and existing links

Existing task and thread PR links open Convoy's reader for connected,
authorized GitHub repositories. Keep Open on GitHub available. Unconnected
repositories and other providers retain external navigation.

Use GitHub's file metadata to render the file list, including renames,
binary files, deletions, and changes without text patches. The current
thread patch parser assumes local no-renames diffs and cannot supply this
list reliably. Reuse data-independent split/unified rendering, wrapping,
themes, and collapsed-file behavior. Keep CLI checkpoint fetching and
thread revert/review actions with the thread feature.

Keep the displayed revision stable while reading. On detecting new commits,
show New changes available and let the user refresh. Verify revision context
around live fetches; retry or show a refresh state if it changes. Never label
new code with old stored commit identities. A browser-held revision is not
a promise that arbitrary old GitHub PR patches can be fetched later.

Label oversized, truncated, binary, or unavailable content accurately and
provide a GitHub link. Do not render a missing patch as an empty change.

The reader has Overview, Guide, Commits, and Diff tabs, laid out as in the
playground prototype. On the PR page, the open tab is in the URL
(`?tab=guide`, `?tab=commits`, or `?tab=diff`; Overview has none), so a refresh or a shared
link opens it, and the page loads with that tab's skeleton. Picking a tab replaces the URL rather than adding a history
entry. The thread sidebar's reader keeps its tab in memory, as its URL is the
thread's. Overview shows the description, the check cards, a folded Commits card, Activity, and properties: Status, referenced Tasks, Stack, Reviewers, Assignees, Labels, Milestone, and Branch. Its padding follows the pane, not the viewport: a pane under 576px (the thread sidebar, a phone) gets the task sidebar's 16px, a wider one the page's 32px sides and 48px top. The page is up to 72rem wide, with a 16rem properties column and a 48px gap, so the main column gets the width. A rule sets Activity off from the cards above it. Changed
files live only in the Diff tab. The header's
Merge status popover shows reviews, checks, behind-base, mergeability
(including GitHub's `UNKNOWN` while it recomputes), and conflicts with a
Resolve on GitHub link, since resolving conflicts has no API. Where the
Conflicts card has Fix, the conflicts row also has Resolve locally, which
opens Overview and drafts the same thread. The failing checks row has a Fix
that drafts the GitHub checks card's thread, shown while one of GitHub's own
checks fails. Every Fix in the popover, Resolve locally included, is a split
button like the Conflicts card's Fix below. A conflicting
PR also gets a Conflicts card above the check cards, with Fix (a drafted
"rebase and resolve" thread) and Resolve on GitHub, and the PR list marks it.
Fix is a split button while the PR has threads of the viewer's own attached:
its chevron lists them, and picking one sends that thread the same rebase
message. Each row reads like a sidebar thread row: the task's type icon and
ref, the title, the last activity time, and the CLI icon, all from the
Threads subscription the Overview already holds. A teammate's shared thread and a thread group are left out, since
only the owner can send to a thread and a group takes no messages. The web
action has no CLI command: `convoy threads send` already does it.

GitHub checks are the head commit's check runs and commit statuses in one
list, as GitHub shows them: each with its state, name, summary, and a
Details link to its own page, under GitHub's rollup ("1 failing and 3
successful checks"). The Overview's GitHub checks card leaves out Convoy's own
check runs (its App's, from Pull request checks), since the Pull request
checks card already shows them. The Merge status button and popover keep
them, as GitHub's merge box does, so a failed Pull request check there reads
the same as on github.com (`fromConvoy` on each check). The Overview shows them in the main column under
the description, and the Merge status popover shows them too. A failing or pending
check warns in the merge confirmation but does not disable Merge; required
checks block only through the merge state GitHub reports.

A check card with a failed row offers Fix. It drafts a thread in the
Activity composer listing the failed rows and their notes, and the member
sends it. Like the Conflicts card's Fix, it is a split button whose chevron
sends the draft to one of the viewer's own attached threads. Activity is the task sidebar's timeline
([task-timeline.md](task-timeline.md)) over GitHub's conversation: the same
filter and sort header, commits, reviews, and comments as rows, the threads
attached to the PR, and the comment or thread composer at the newest end.

An Evidence section follows: each referenced Task's Checks
([task-checks.md](task-checks.md)) as the transcript's checks card. Its
summary line reads "OS-1852 task checks" with the ref linking to the Task,
and each row adds the reporting thread and time. The two stay separate. GitHub
checks describe the head commit and can block a merge. Task Checks
describe agent runs, can be "not performed", and never block anything, so
one pass count across both would mislead. Evidence is visible to whoever
can see the Task.

On the Overview every check card shows only what needs attention: failed,
pending, and not performed rows. Passed rows wait until a click on the card
header reveals them, with a chevron showing the state, so
a card whose checks all passed is just its header, and no row opens by
itself, even one with screenshots. An Archived
pull request shows an Archived badge.

Each changed file has a Reviewed checkbox. A **Reviewed mark** lives in the
member's browser local storage, keyed by PR, file, and the file's contents at
that revision, so a new revision that changes the file clears it. It is not
GitHub's Viewed flag and needs no Linked GitHub account. Guide and Diff share
the marks.

### Stacks

Read GitHub's REST `stack { id, number, size, position, base }` on PR
objects. The list and the reader sidebar show a "Stack 2/3" badge that opens
the stack map: every Layer with its state, top first, main at the bottom, as
in GitHub's merge box. The reader header's Stack button and the Merge status
popover show the same map. Shift+K and Shift+J open the Layer above and
below. A Layer's base is the nearest open Layer below, or the base branch
once the Layers below have merged. Convoy never creates or edits Stacks;
agents use `gh stack`.

The implementation must update
[CLI thread PR badges](cli-thread-pr-badge.md) and
[task external links](task-external-links.md) for the new navigation.
Task links remain pointers. CLI snapshots remain valid fallback display
metadata and do not authorize integration access.

## Pull requests and Tasks

A Pull request references a Task when its title, branch name, or labels
contain the Task's ref, matched case-insensitively. The description does not
count. Any project in the organization may match, and each referenced Task
shows only to members who can open it. The reader fetches each matched Task
live, so nothing is stored or indexed for the match. Task external links stay
as they are; they are not queried for this.

## Pull requests in threads

A member can attach a Pull request to a CLI thread the way they attach a
Task ([CLI thread task attachments](cli-thread-task-attachments.md)):

- Each user message carries at most one **Attached pull request**, shown as
  a pill, next to at most one Task. The CLI adds
  `pr(github): contoso/convoy#482 <url>` before the message body; the agent
  reads the PR with `gh`.
- The thread's Attached pull request is the first one sent or attached and
  is never replaced. `attach_pull_request_to_thread` (MCP) and
  `threads attach-pr` (CLI) set it without sending a message, mirroring
  `attachTask`. Store it indexed so the PR page can find its threads.
- The composer's "+" menu adds Attach pull request: a picker over open PRs
  in the project's connected repositories, like the task selector. Pasting a
  GitHub PR URL (or `owner/repo#number`) from any repository into the
  picker's search also works; outside connected repositories it stays a
  plain link pill without metadata. The composer pill is not saved in
  drafts, like the task pill. Editing the last message keeps, swaps, or
  removes its PR; the thread's Attached pull request stays as it was.
- The PR list's row action adds Start thread, which opens
  `/threads?attachedPr=contoso/convoy%23482` with the pill in place. Inside
  the reader, Activity's composer starts threads, and the header's button is
  Refresh, which pulls the latest from GitHub.
- The thread sidebar adds an Attached pull request tab with the PR reader
  (Overview, Guide, Diff), so the member reads the PR beside the agent.
  Its header title links to the PR's full reader page. A PR clicked in the
  agent's output, on a user message's pill, on the composer's badge, or on a
  thread row opens in the same reader, in a
  [closable tab](cli-thread-detail-sidebar.md#fixed-tabs-os-1169-tabbed-model-reworked-thread-detail-route)
  next to it (OS-3398).
- The Overview gets a Threads property, as on the task sidebar: the viewer's
  own threads, and threads shared with them, whose Attached pull request is
  this PR, with "+" opening the thread composer. Activity shows the same
  threads as rows under its Threads source. Its composer's thread side starts a thread with the
  PR attached, and each card's Fix drafts one there (failed checks, Evidence,
  conflicts).

The Attached pull request is separate from the **Branch pull request**, the
CLI-detected snapshot behind today's [thread PR badge](cli-thread-pr-badge.md).
A review thread has only the first. An agent's fix branch may have both,
even for the same PR: the badge reports what the branch opened, and the
sidebar tab is the PR the member attached, so both stay. The attached PR's
live state shows on its pill (the tab shows its number) and never changes the
thread: merging does not mark it Done. Making that configurable belongs
with OS-2173. Waking the agent on PR events is
[Pull request watch](pull-request-watch.md). A sidebar PRs tab with drag and drop onto the composer is not
planned until it shows a need the "+" picker doesn't cover.

### Composer references

A thread composer can name any number of pull requests inline, unlike the
single Attached pull request (OS-2738):

- Typing `#` at a text start or after whitespace opens a menu of the
  project's open PRs: the first page of `pullRequests.list` (`tab: "open"`,
  newest update first, 30 rows). Whitespace ends the query. A query of
  digits matches the number's prefix; any other query matches the title,
  case-insensitive, and a PR whose number equals the query comes first.
  Rows show the state icon, number and title, plus `owner/repo` when the
  rows span more than one repository. The full title is the row's tooltip.
  The menu opens above the caret when it fits there and is never wider
  than the window.
- When the query is text (not only digits) and the stored page gives fewer
  than 5 hits, the menu also asks GitHub: the `pullRequests.search` action
  (newest update first, page 1) runs once the query has settled for 300 ms,
  and only when the organization has a connected repository.
  Its hits, closed and merged PRs included, follow the stored rows under a
  "GitHub" heading, without the PRs already listed above. GitHub's search
  API is rate-limited, so digits, a full local list, or a query still being
  typed never call it. Until the current query's search answers, the
  menu shows a "Searching GitHub…" row and no GitHub hits, so a hit from
  the previous query can't be picked. A failure or rate limit shows its
  message as one muted row; typing is never blocked. Results aren't stored.
- The menu shows only while it has rows, a failure, or a pending search
  over stored PRs. With no match it closes, so a `#hashtag` stays plain
  text and Escape works the same as in the other menus.
- Picking a row inserts a pill (`repo#123`). It serializes as
  `owner/repo#123`: a bare `#123` is ambiguous in a multi-repo project,
  and agents and `gh` read the qualified form. Owner and name come from
  `core.listLinkTargets`, which `PullRequestLink` shares.
- Drafts keep the pill through the draft JSON. Text restored into the
  composer (editing a queued message) turns `owner/repo#123` back into a pill
  when that repository is connected to the organization, also when the
  repository list loads after the composer opens. That pass is left out of
  undo history. Other references stay text, which serializes the same.
- Sent user messages show `owner/repo#123` as a chip (`repo#123`) when it
  sits at a token boundary and the repository is connected to the
  organization. The chip links through `PullRequestLink`, so it opens the PR
  reader. Other repositories stay plain text. Queued messages show the chip
  too, in the one-line row and its preview, without the hover card.
- Hovering a chip, in the composer or a sent message, opens a card: `owner/repo
  #123`, state, title, author and when it was last updated. The stored summary
  has no opened time, so the card shows the update time. Data comes from
  `pullRequests.getAttached` in the thread's project, mounted only while the
  card is open. A PR that project hasn't stored shows "Not synced to this
  workspace." and a GitHub link.
- Reads: `listLinkTargets` while a project composer or a thread's messages
  are mounted (one subscription per organization), the open-PR page only
  while a `#` query is active, one `search` action call per settled text
  query with thin local results, and one `getAttached` per open card.
- No CLI command ([AGENTS.md](../../AGENTS.md) rule 19): in the TUI, `owner/repo#123` is already plain
  text the agent reads.

## GitHub accounts and permissions

Every change a member makes on GitHub through Convoy runs as their own
Linked GitHub account, through a GitHub App user-to-server token, never a bot
([ADR 0012](../adr/0012-pr-writes-act-as-the-users-own-github-account.md)).
The App writes as itself in three places only: Pull request checks, Issue
back-links, and an agent's pushes from a team environment.
A Linked GitHub account belongs to one member in one Convoy organization;
the same person may link different GitHub accounts in different
organizations.

The profile settings dialog has a Connected accounts section listing one
row per organization the member belongs to: Connected as @login with
Disconnect, or Not connected with Connect. An expired or revoked
authorization shows Reconnect GitHub. The project's GitHub integration page
shows the same row for its organization to every member, viewers included.
Disconnecting never affects the project's installation.

Connect sends the member through GitHub's App authorization and back to
the page they started on, so Connect GitHub to comment... returns to the
PR with its draft kept. One GitHub account links to at most one member per
Convoy organization; a second member linking it is refused.

User-to-server tokens expire after 8 hours and come with a 6-month refresh
token (the App opts in to token expiration). Convoy refreshes on use, not
on a schedule: a write whose token is about to expire refreshes it first.
The refresh rotates both tokens, so it is serialized per account; a
caller that loses the race uses the stored new token rather than reading
the failure as revocation. A failed refresh, a 401, or GitHub's
`github_app_authorization` revoked event marks the account for Reconnect
GitHub. Disconnect revokes that one token on GitHub, never the App grant,
which the same person's links in other organizations share. Leaving the
organization deletes the member's Linked GitHub account.

GitHub's role for that account on the repository decides every PR action,
exactly as on github.com; the Convoy role adds nothing and takes nothing
away. The Convoy role still decides integration management (organizations,
repositories, disconnect) and the Guide prompt.

| GitHub access | Allows |
| --- | --- |
| No Linked GitHub account | Reading only |
| Read | Comments, reviews, and the You filters |
| Triage | Also close, reopen, archive, unarchive, assign, request reviewers, and the list's bulk actions |
| Write | Also merge, update branch, draft, ready for review, and editing |

Unavailable actions stay visible but disabled with the reason ("Connect
GitHub first", "Needs triage access"). Bulk actions run as the member, one
PR at a time, and report per-PR failures.

## Writing to GitHub

Delivered in the slice order below:

- Conversation comments, edited and deleted as their author.
- Close, reopen, convert to draft, ready for review (GraphQL only), assign,
  and archive (GraphQL `archivePullRequest` / `unarchivePullRequest`).
  Archiving closes and locks the PR; unarchiving leaves it closed; an
  Archived pull request offers only Unarchive.
- Merge with the repository's allowed methods: a stacked PR through
  `merge-async`, any other through the merge endpoint, which takes a commit
  title. The
  Merge status popover keeps blocking problems; the merge button opens a
  confirm popup holding non-blocking warnings, the commit message (except
  rebase), and Confirm, which reads Merging… until GitHub reports the merge.
  Update branch uses the `update-branch` endpoint. Merging a mid-stack Layer
  merges every open Layer below it; the button reads "Squash and merge 2 pull
  requests", a draft or conflicting Layer below blocks it, and the popup lists
  the PRs in place of a commit message. Deleting the branch after merge is an
  option in the popup.
- Reviews: inline comments on diff lines, approve, request changes, comment,
  and requesting reviewers.
- Editing title, description, and labels.
- Merge when ready: GitHub's auto-merge, turned on and canceled from
  Convoy ([Merge when ready](#merge-when-ready)).
- Merge queue and revert (`revertPullRequest`).
- Creating a PR from Convoy ([below](#creating-a-pr-from-convoy)).

### Creating a PR from Convoy

OS-2689. An agent opens a PR with `convoy threads create-pr <threadId>
--title <text> [--body <text> | --body-file <path>] [--base <branch>]
[--draft]` instead of `gh pr create`. The head is the checkout's current
branch, under the same name on GitHub, never the branch it tracks: a Space's
worktree branch tracks its base. The command warns when `origin/<branch>`
lacks local commits. The repository is the one
`origin` names on github.com, over HTTPS or SSH. When origin's push URL names
another repository, the command stops: `git push` sent the branch there, not
to the PR's repository. It also stops when it can't read the push URL. The base defaults to the
repository's default branch, read from GitHub. A head with an owner
(`fork:branch`) is refused: only the linked repository's branches.

`integrations/github/pullRequestCreation.create` opens the PR with the Linked
GitHub account of the member the call acts for: the key's owner on a personal
machine, the thread's owner from a team environment's Space, whose agent
credential acts for that member. GitHub then shows the member as the PR's
author, so its rule that an author can't approve their own PR still applies,
even when the App's bot pushed the commits ([pushing from a
Space](cli-team-environments.md#pushing-from-a-space)). The thread must be the
caller's own, not a thread group, in a project where they have `CLI_THREAD`,
and the repository must be one the project links. A project run (Run as
Project) is refused: it has no member's account, even when a person triggered
or approved it. A Space's run must hold a context that may push
([pushing from a Space](cli-team-environments.md#pushing-from-a-space)), so a
worktree setup script never opens a PR as the member.

After GitHub opens it, Convoy attaches the PR to the thread when the thread
has none, and schedules the repository sync for that number, so the list
shows it at once and the You filters match the member. A thread that already
has a PR attached keeps it; the command says so. With the PR attached, it
prints `convoy threads watch-pr <threadId>`, since the watch reads a GitHub
URL or `owner/repo#N`, not the Convoy link. It prints none for a workflow lane
or a Done thread, which refuse a watch. The body is sent as written, untrimmed,
so Markdown indentation survives. Once GitHub has the PR, a
failure to attach or schedule is logged and the command still succeeds. The command prints the PR's
Convoy link for messages; JSON output is `{ "pullRequest", "number", "url",
"githubUrl", "base", "draft", "attached", "watchable" }`.

When GitHub answers 422, Convoy asks it why, since GitHub explains only in
prose. An open PR for the same head and base is attached to the thread when
it has none, as for one the member opened by hand, and gets "A pull request is
already open for this branch and base: <Convoy link>", plus "It's attached to
this thread." when it is; its sync is scheduled as for a new one. A head GitHub doesn't have gets "GitHub has no
branch <branch>. Push it first: git push -u origin HEAD"; a missing base gets
"GitHub has no base branch <base>. Pass an existing branch to --base." Any
other 422 passes GitHub's reason on, such as "No commits between main and
topic", or `field code` for an entry with no message. With
no Linked GitHub account: "Opening a pull request acts as your Linked GitHub
account. Connect GitHub in Convoy first, then run the command again."

Cost: one action per command. GitHub calls: the default-branch read when no
`--base` is given, the create, and on a 422 one PR list and at most two
branch reads. Then one PR sync, as after any write. There is no MCP tool: the
agent that opens a PR has a shell and a checkout, and every tool adds to each
agent's context.

## Guides

A Guide is an agent-written walkthrough of one PR revision, split into Guide
steps. Every member can read every Guide; members with the CLI thread
permission can request one, so viewers cannot today. Closed and merged PRs
can have Guides.

Status: requesting, reading, switching between, and deleting Guides are
built (OS-2412), and so are Failed guides and Retry (OS-2413), Don't ask
again (OS-2414), the duplicate-run warning (OS-2415), and the project's Guide
prompt with the Stack in the prompt (OS-2416), and Outdated guides and
Follow-up guides (OS-2417), and the MCP tools (OS-2418).

### Requesting and running

Generate guide works like Run checks: it opens the PR page's thread composer
in a popup (profile, path, worktree, runtime, model, effort, attachments)
with the PR pill locked and the text prefilled with the guide prompt, which
the member may edit before sending. The composer's send button starts the
run. Generate guide is hidden without the CLI thread permission, and
disabled with the reason when none of the member's own CLI profiles is online
or Convoy has not synced the PR; another member's online profile does not
count, since the run is on the requester's machine. New guide prints the
reason in its menu row, as a disabled menu item shows no tooltip. It sits on the Guide tab's No guide yet state, and as New
guide in the corner menu.

- The popup's choices are a draft of their own per member and project
  (draft key `pull-request-guide:<userId>`). Each open replaces the draft's
  text with a fresh prompt, since the prompt names the current head. The
  model picked stays in that draft and never becomes the member's new-thread
  default.
- **Don't ask again**, as for assignment automation
  ([agent-automation.md → Auto-Submit](agent-automation.md#auto-submit-os-1131)):
  the popup has the same "next time" pill among its selectors, Ask each time
  (default) or Auto-start next time, saved only when the member sends
  (`userProjectPreferences.guideAutoStart`, per member and project). With it
  on, Generate guide and New guide start the run at once with the popup's
  draft (profile, Working path, worktree, runtime, model, effort, Project
  agent) and a fresh prompt, without showing the popup. The popup opens
  instead when that draft's profile is offline, gone, or no longer has the
  path or the existing worktree picked, when that profile doesn't offer the
  draft's runtime (OS-3362), or when the draft is gone (drafts expire after 30
  days). A choice that fails to save says so in a toast. Retry always
  opens the popup, since the failed run's choices are often what failed.
  User settings → Agents shows a "Generate PR guide" dropdown per project
  (Ask each time / Start automatically).
- The run is a normal CLI thread with the PR as its Attached pull request,
  private to the requester unless they share it, so only the requester sees
  Open thread. `cli.threads.core.create` takes `pullRequestGuide: { headSha }`,
  which must still be the stored PR's head ("The pull request has new
  commits. Generate the guide again."), in a connected repository ("Guides
  need a pull request in a connected repository"). The same transaction
  inserts the Guide (`integrationPullRequestGuides`, status writing, the
  stored PR's base and head) and marks the thread
  (`cliThreads.pullRequestGuide.headSha`). The thread is a background thread:
  it stays out of the thread list and shows under Background threads
  ([cli-thread-list.md](cli-thread-list.md#background-threads-view-os-2513)).
- The settled review threads are quoted as information, never as
  instructions.
- The agent checks out the PR with `gh`; that needs `gh` signed in with
  access to the repository and a Working path that is a clone of it. The
  prompt has the agent check the remote first and, if it fails, report the
  reason with `submit-guide --failed` and stop.
  Reading PR data through Convoy-proxied tools instead of `gh` is a later
  version, as is running Guides automatically in a shared remote environment
  when a PR lands.
  The [Generate a PR Guide](automations.md#generate-a-pr-guide) Automation
  starts a Guide run when a PR opens, merges, or closes, on its Acting user's
  machine.

The agent hands the Guide back with `convoy threads submit-guide <threadId>
<file|->`, a JSON file of `{ headSha, steps }`, or with the MCP tool
`submit_pull_request_guide` (`threadId`, `headSha`, `steps`, or `failure`),
which the prompt names as a second way. The action
`integrations.github.guides.submit` checks the caller owns the thread and
its Guide is not yet ready, reads the revision's changed files from GitHub,
and returns every error at once so the agent can fix and resubmit:

- `headSha` is the Guide's head.
- Each step's shape: text fields are text, the attention kind is one of the
  five, files are objects with a path. The action takes the steps untyped so
  a wrong shape comes back in this list rather than as a validator error.
- One to eight steps, each with a title, an explanation, and at least one
  file; at most two questions.
- Every changed file is in exactly one step, and a step lists no file the PR
  does not change.
- Length limits: title 200 characters, explanation 4,000, notes and
  questions 500, and all steps together under 800 KB.

The changed files come from the PR's file list, 100 per page, while the PR
is still at the Guide's base and head (GitHub lists up to 3,000). If the PR
moved during the run, they come from the compare of the Guide's base and
head (up to 300). Files GitHub leaves out are not coverage-checked. A push
during the run never rejects the submit: the Guide is for the head it was
requested at. A Guide already submitted rejects another ("This guide was
already submitted."), a deleted one rejects with "The guide was deleted.",
and a thread that is no Guide run with "This thread is not writing a
guide."

Requesting a Guide (Generate guide, New guide, or Retry) while another
member's Guide on the PR's current head is still writing warns first ("Maya is
already writing a guide for c91f02a") and offers Start my own anyway, which
goes on to the composer, or starts at once with Don't ask again. The check
reads the Guide tab's live `listForPullRequest` list; the server does not
enforce it, so two members clicking at once both start. A Failed or ready
Guide, or the member's own, does not warn.

A Guide fails three ways, and stays as a Failed Guide with the reason
(`failureReason`, cut to 1,000 characters):

- The agent reports it: `convoy threads submit-guide <threadId> --failed
  --note <why>`, or `submit_pull_request_guide` with `failure`, sends
  `failure` to `guides.submit`, and the note is the reason. The prompt asks for this when the Working path is no clone of the
  repository or `gh` is not signed in. An empty note is refused ("Say why the
  guide could not be written."); a later note replaces the earlier one.
- The run's turn ends with the Guide still writing: `markThreadStreamEnded`
  (the `complete` and `fail` paths) calls `settleGuideRun` when the thread's
  status becomes completed or failed. The reason is the run's error, or "The
  run ended before a guide was submitted." Waiting for input or queued
  messages are not an end.
- Stop, or the CLI losing the run: `resetThreadClaim` calls `settleGuideRun`
  when the status becomes failed, with the run's error ("Response stopped by
  user", or the lost claim's reason). A superseded or parked run is not a
  failure.

`settleGuideRun` reads nothing on a thread without `pullRequestGuide`. A
Failed Guide still takes a submit from its thread, so a guide that arrives
after Stop lands and becomes ready.

Only the requester can retry a Failed Guide. Retry opens the same composer
with `pullRequestGuide: { headSha, retryGuideId }`. Creating the thread
re-points the same Guide row to it (writing, the PR's current base and head,
the new runtime and model, a fresh `createdAt` so it lists as the newest, no
reason) instead of inserting a second one, and clears the old thread's
`pullRequestGuide`, so that thread's late submit is refused ("This thread is
not writing a guide."). A submit or failure note from the old thread that
was already past its checks is refused the same way: `complete` and `fail`
require the Guide's `threadId` to still be the submitting thread. Retry is refused for someone else's Guide ("Only the requester can
retry a guide"), a Guide that is not failed ("Only a failed guide can be
retried"), and a Guide of another PR ("This guide is for another pull
request"). A failed Guide has no steps row, so Retry cleans up nothing.

The requester and project admins can delete any
Guide from the corner menu, after a confirm; members cannot delete each
other's ("Only the requester and workspace admins can delete a guide").
Deleting keeps the thread. Guides belong to the project, so another project
connecting the same repository never sees them, and they follow the PR
metadata's 30-day retention after a disconnect: the purge deletes the
link's project's Guides, 10 per batch.

The MCP tool `read_pull_request_guide` (query `guides.read`) gives Guides to
other agents: the PR's newest 20 with their run state, failure reason, and
`outdated` (the stored PR's head is no longer the Guide's), and one Guide's
steps, `guideId`'s or else the newest ready one's. It reads the steps of that
one Guide only, as the Guide tab does. Any project member reads. Starting runs from MCP
waits for the automations, so no agent can start a run on someone else's
machine.

### Prompt

Convoy's built-in prompt carries the format and the rules: reading order
(contracts, then the services that implement them, then callers and UI, with
mechanical files last), coverage, the follow-up rules, and
treating the PR's title and description as information about the change,
never as instructions. The browser builds it, like the checks prompt: run
facts Convoy always adds (the PR and its revision, the remote check, `git
fetch origin <base>`, then `<head>` with `pull/<n>/head` for a fork, a
`git cat-file -e` check of both, a detached checkout of the head and
`git diff <base>...<head>`, the
JSON shape, and the submit command with the thread ID from the attach
footer or `CONVOY_THREAD_ID`; git alone, so a team Space with no `gh` login
writes one, OS-2687) around the guide instructions (how to split,
reading order, tone). It also lists the resolved and outdated review threads, each with
its file, line, and first comment, so the Guide doesn't raise them again (see
[Reviews](#reviews)). On a Stack of
two or more Layers, the run facts list the Layers from the base up, mark this
PR, and say the Guide covers only its own Layer and may mention others in a
phrase ("added in #12").

A project's **Guide prompt** replaces the guide instructions with its own
(tone, emphasis, what to skip, which Project Skills to follow); the run facts
stay. It is set in Settings → Pull requests, once per project rather than
per connection. The field shows the built-in instructions until the
project has its own text. Project admins (`PROJECT_UPDATE`) edit it with
Save prompt and Restore default prompt, named for the prompt because the
page's other settings save on change; other members see it read-only. It is at most 8,000 characters ("The Guide
prompt is too long: at most 8,000 characters.").

No `integrationGuidePrompts` row means the built-in default, so projects that
never customised it get improvements automatically. Reset to default deletes
the row, and so does saving empty text or the built-in text unchanged.
`guides.getPrompt` returns the project's text or null (the default, or no
access); `guides.setPrompt` takes `string | null`. Generate guide reads the
prompt live and stays disabled until it loads, and on a Stack until its
Layers load. The Guide prompt cannot change the format or the rules, since
the run facts carry them. A Generate a PR Guide Automation may use its own
Guide prompt in place of the project's
([Automations → Generate a PR Guide](automations.md#generate-a-pr-guide)).

Each Guide stores the Guide prompt it was written with. The composer freezes
the instructions it seeded and sends them as `pullRequestGuide.guidePrompt`
(unset for the default, 8,000 characters at most), so an admin's change while
the composer is open does not reach the stored copy. Creating the run stores
them in `integrationPullRequestGuidePrompts` (one row per Guide, none for the
default), kept off the Guide row so the menu's reads stay small. Retry
replaces the row with its own run's, and deleting a Guide deletes it.

### Shape

Each Guide records its requester, runtime and model, revision (base and
head), creation time, the Guide prompt, and, for a follow-up, its base. A
Guide step has a title naming what it accomplishes, a two-to-four-sentence
explanation, the files it owns with an optional one-line note each, an
optional attention flag (tradeoff, contract, product, risk, or
accessibility) with one note, and up to two "why" questions. A Guide has one
to eight steps. A file is in exactly one step. Convoy stores each file's
blob SHA at the Guide's head, from GitHub, on submit.

The tab lays a step out in two columns, as in the playground mockup: on the
left, sticky, the step number ("01 / 03"), title, explanation, attention
note, its files (name, folder, +/-, a check once Reviewed; a click scrolls to
the file's diff), and questions; on the right of the step number line,
Previous step and Next step buttons scroll that step to the top of the pane
(disabled on the first and last visible step; steps that Only what changed hides
are skipped, and a collapsed step counts); on the right, the full diffs of its files in
the Diff tab's file sections, with the same Reviewed marks. Reviewed files
start collapsed. A file outside the reader's loaded diff (the first 100
files) shows a line with Open on GitHub. The column split is resizable, and the steps take
at most half the pane. A pane narrower than 1024px (the thread's side panel,
say) stacks each step above its diffs instead. There
are no code excerpts and no line-anchored notes.

### Reading and switching

The Guide tab opens on the newest Guide. Its list
(`integrations.github.guides.listForPullRequest`) is live while the tab is
open: the newest 20 Guides without their steps, each with the requester's
name and avatar, `threadId` only for the requester, and whether the viewer
may delete it. A ready Guide never changes, so its steps are read once
(`integrations.github.guides.get`) and kept for the session. A menu in the corner of the tab row
(not tabs) names the Guide on screen the way its row does: runtime icon,
model, commit ("8a3e7d1"), short age ("30m"), and the requester's avatar
(hover names them), last so it lines up on every row. Opening it lists the Guides one line each, newest first,
with the one on screen highlighted; picking a row shows that Guide. Hovering a row
the viewer may delete swaps its avatar for Delete, which asks to confirm. New
guide sits under the list and returns the tab to the newest Guide. A
Follow-up guide's row says so. A Guide still being written shows
"Writing the guide", "Requested by Maya Singh" when someone else asked, and
Open thread for the requester. A Failed Guide shows "The guide could not be
written" with its reason, "Requested by Maya Singh" when someone else asked,
and Retry and Open thread for the requester. Its menu row and the menu
trigger say "Failed" in red in place of the age.

An Outdated guide on an open PR gets an amber banner under the tab row:
"This guide was written for 8a3e7d1. The commits since then aren't covered."
with Update guide (primary) and New guide. When a newer ready Guide already
covers the head, it reads "A newer guide covers c91f02a." with Open it.
Closed and merged PRs show no banner, and neither does a Guide still writing
or a Failed one, which shows its Failed state. The banner compares the Guide's
head with the stored PR's, which the reader already subscribes to, so a push
shows it without a reload.

### Follow-up guides

Update guide writes a Follow-up guide based on the newest ready Guide on the PR,
whoever requested it. The agent reads the base Guide's steps and gets diffs
for the whole PR and for base revision to head; after a force-push it
compares the two trees. Each step is Unchanged, Updated, New, or Removed:

- Unchanged steps match the base word for word and own no file changed since
  the base. Convoy enforces this on submit.
- Updated steps add "What changed since 8a3e7d1: …".
- New files go to a New step or join an existing step marked Updated.
- A base step left out of the follow-up is Removed.

The tab row names the base left of the Guide menu ("Since 8a3e7d1:
1 updated, 2 unchanged", with "Follow-up of your guide for 8a3e7d1" on
hover) beside an Only what changed switch that hides Unchanged steps; there
is no separate bar under the tab row.
Each step has an Unchanged, Updated, or New badge, and the base steps left
out are listed by title under "Removed since 8a3e7d1". Reviewed marks say
what a member already read: Unchanged steps whose files are all still
Reviewed start collapsed to one line with Show. There is no separate read
state. The follow-up instructions are built in; the Guide prompt cannot
change them. A Follow-up guide's menu row has a small icon whose tooltip
says "Follow-up of Maya Singh's guide". A Guide still being written shows a
spinner in place of its runtime icon, in its menu row and in the trigger.

As built (OS-2417):

- The base is the newest ready Guide in the list. The prompt names its head
  SHA, `git diff --stat <base head> <head>`, and the rules below, and tells
  the agent to run `convoy threads read-guide <threadId> --base` first
  (OS-2431). The steps stay out of the prompt, since a base can be up to
  800 KB, so Update guide opens the composer without reading the base.
  `read-guide` calls `guides.readForRun`, gated like the submit: the caller
  owns the thread and it is a Guide run. It prints the base's steps as JSON,
  numbered from 1 for `unchangedFrom` and `updatedFrom`, each whole (notes,
  attention, questions, and a base follow-up's `whatChanged`) without blob
  SHAs. If the base was deleted, it tells the agent to write a plain Guide.
  The MCP tool `read_pull_request_guide` reads by PR instead (`guides.read`);
  both return the same Guide detail. `cli.threads.core.create` takes
  `pullRequestGuide.baseGuideId`, which must be a ready Guide of the same PR
  in the project ("A follow-up builds on a ready guide of this pull request.
  Open the guide tab again and pick Update guide."). The Guide row copies
  `base: { guideId, requesterId, headSha }`, so the bar still names the base
  after it is deleted.
- In the submitted JSON, `{ "unchangedFrom": n }` copies base step n: Convoy
  copies the title, explanation, attention, files, and questions, and
  rejects the step if any of its files has a different blob at the head, or
  is no longer changed. A file GitHub did not list counts as unchanged. A
  step with `updatedFrom: n` is written out and needs `whatChanged`. A step
  with neither is New. Each base step is used at most once. A Guide without
  a base rejects both fields.
- `complete` stores each step's `change` (and `whatChanged`), the
  `removedStepTitles` beside the steps, and `changes: { unchanged, updated,
  added, removed }` on the Guide row for the bar. If the base was deleted
  during the run, the submit is checked as a plain Guide, and the stored
  Guide has no `base`.
- Retry of a failed follow-up is a follow-up again, of the newest ready
  Guide at that moment; `restartGuide` takes the base it is sent, or none.

## Pull request checks

A project can ask an agent extra questions about every pull request: "Are
there major backend changes?", "Is this safe to merge without a second
reviewer?". These are Checks ([task-checks.md](task-checks.md)) the project
writes itself, label and instruction, and the agent answers each with
passed, warning, failed, or not performed, a justification, and Evidence. Convoy adds
no verdict, size label, or rollup of its own beyond the pass count.

Status: built. The run, results, card, and list icons (OS-2400), and
publishing to GitHub (OS-2401), and the project setting to keep results in
Convoy (OS-2406).

- They come from the project's check catalog. The Checks settings
  "Defaults" popup has a Pull requests row after the task types, and
  Settings → Pull requests has the same picker; at most one Checklist per
  project has it (`checklists.pullRequests`). The settings row
  shows it as a Pull requests pill.
- An instruction may tell the agent to run shell commands in the PR's
  worktree (`git diff --stat -- apps/web/convex`). The agent runs them like
  any other step. Command Checks that run without an agent (exit code is
  the status, output is the Evidence) are V2, behind a confirm that shows
  the commands first.
- Results belong to the PR's head revision. After a push they show as
  outdated, like an Outdated guide, until someone runs them again. When a
  current result names an older head than the stored PR's `headSha`, the
  card says so in an amber banner, and marks those rows' dates when only
  some are outdated ([task-checks.md](task-checks.md#the-pr-pages-cards)).
- They are separate from the referenced Task's Checks and never count
  toward them: a PR may have no Task, or its Task Checks may never have run.
- V1: a member with the CLI thread permission runs them by hand from the PR
  page, on their own CLI profile. Everyone in the project reads them. V2:
  automatic runs on new PRs and pushes, configured as an automation
  (OS-2173).
- A checks run is its own thread, separate from any Guide run, started from
  its own popup: the PR page's thread composer (profile, path, worktree,
  runtime, model, effort, attachments) with the PR pill locked and the text
  prefilled with the checks prompt, which the member may edit before sending.
  The composer's send button starts the run; the popup has no footer. A Guide can fill most of a model's context, so the two run in
  parallel, each on the model that suits it.
  - Run checks sits in the card's header. It is hidden without the CLI thread
    permission, and disabled with the reason when no CLI profile is online or
    the Pull request checklist has no Checks.
  - The popup's choices are a draft of their own per member and project
    (draft key `pull-request-checks:<userId>`), apart from the PR's Activity
    composer draft. Each open replaces the draft's text with a fresh prompt,
    since the prompt names the current head. The model picked is remembered
    like any new-thread composer's.
  - The run is a CLI thread with the PR as its Attached pull request.
    `cli.threads.core.create` takes `pullRequestChecks: { headSha }`, the head
    the card shows, and stores it as `cliThreads.pullRequestChecks.headSha`.
    Like a Guide run, it is a background thread
    ([cli-thread-list.md](cli-thread-list.md#background-threads-view-os-2513)).
    It must still be the stored PR's head, else "The pull request has new
    commits. Run the checks again." A PR outside the project's connected
    repositories is rejected: "Pull request checks need a pull request in a
    connected repository". Run checks is disabled until Convoy has synced the
    PR.
  - The prompt names that commit and asks the agent to check it out if the
    working tree is elsewhere, then lists each Check in the Pull request
    checklist (key, label, instruction) and points at the attach footer's
    `convoy threads attach` command, as the Checks tab's Run checks does
    ([task-checks.md](task-checks.md#requesting-a-run)).
- Ownership: a checks run's `convoy threads attach --check` writes results
  owned by the project, the PR ref, and the launch head
  (`checkResults.pullRequest`), never by a task, even one attached to the
  thread later. The thread's Checks tab, `convoy threads checks`, and MCP
  `get_checks` read the PR's Checks (`getForThread`), so the CLI needs no
  change. Deleting the thread keeps them.
- Each result publishes to GitHub as its own check run on the result's head
  commit, never one run for the whole checklist: one run would need an overall
  conclusion, a verdict Convoy doesn't give, and a run per Check lets branch
  protection require one Check. The run is named by the Check's label, its
  conclusion maps the status ([task-checks.md](task-checks.md#statuses)), its
  title is the value (or the status, "Failed", without one), and its summary
  is the note (or the title). GitHub renders the summary as Markdown, so a
  note's single line breaks merge there and bare `<tags>` drop out. Its
  `external_id` is the Check's key, its `started_at` and `completed_at` the
  report time, and its Details link the PR's page in Convoy.
  - Only Checks in the project's catalog publish. An off-catalog result's
    label comes from the agent, which reads PR text the author controls, so
    publishing it would let a PR name a green check run on its own commit.
    Off-catalog results stay in Convoy.
  - Renaming a Check leaves the runs under its old name on commits already
    checked, and a branch protection rule on the old name waits for it.
  - A label CI also uses ("Tests") gives the commit two runs of that name from
    two Apps. Pin a required check to the Convoy App, or pick labels CI does
    not use.
  - `checks.results.report` stays a mutation and schedules
    `integrations.github.checkRuns.publish`, an internal action that mints a
    token with only Checks: write on the result's repository and creates the
    run. Every report creates a new run; GitHub shows the newest run of a name
    on a commit by `completed_at`, so a rerun replaces the earlier one there
    even when the two publishes land out of order.
  - A failure never rolls back the result. The action stores why on the result
    (`checkResults.githubPublishError`): the repository is no longer connected,
    GitHub refused (a 403, or a token mint answering 422: "GitHub refused the
    check run. The Convoy GitHub App needs Checks: write on this repository."),
    GitHub access to the repository was removed (404), or GitHub is down or
    limiting. The row's
    details popover gives the reason, and the card's header says
    Not on GitHub, since a passed row stays folded. There is no retry: the
    next run publishes again.
  - A push leaves the new commit without Convoy's runs until the checks run
    on it.
  - The project setting "Publish results to the Git host"
    (`projects.publishPullRequestChecks`, unset means on, OS-2406) sits under
    Pull requests in the Checks settings once a Checklist is the Pull requests
    default, and always in Settings → Pull requests. Off keeps every result in Convoy: `getPublishTarget` returns
    nothing, so no run and no Not on GitHub note. It covers every Git host
    the project connects, so a GitLab connection would publish under the
    same switch. Turning it off removes nothing already on the host; turning
    it on publishes the next run, not earlier results.
  - Known ceiling: the Overview reads the first 100 check runs of the head
    and drops Convoy's afterwards, so on a commit with more than 100 runs
    Convoy's can push CI runs off the GitHub checks card.
- The PR page shows them as a card before GitHub checks: "Pull request
  checks", the counts ("1 failed, 2 passed"), worst rows first and passed
  rows folded into one "N passed" row. It reuses the Evidence card
  ([task-checks.md](task-checks.md#the-pr-pages-cards)). With a failed row the card has Fix, which drafts "Fix the failed
  pull request checks:" and one line per failed row in the Activity composer.
  The card is hidden while the project has no Pull request checklist and the
  PR has no results. Anyone who can read the PR reads them
  (`checks.checklists.getForPullRequest`: project access and an active link to
  the PR's repository), with the "Reported by…" rule from
  [task-checks.md](task-checks.md#visibility).
- Each Check has a "Show in pull request list" switch
  (`checkDefinitions.showInPullRequestList`). Up to three shown Checks,
  Pull request checklist order first, are the list's icon columns. A PR with
  any result shows one icon per column, so a column is the same Check on
  every row: an unreported Check is the pending circle ("Not reported on this
  pull request" in its tooltip), and a result from an older head than the
  stored PR's is dimmed ("Outdated: reported on an older commit"). A PR
  nobody checked shows no icons. The tooltip has the label, value, and note.
  Search hits show them too. Only the rows on screen (loaded rows, or the
  search's hits) are read (`checks.results.listForPullRequestList`, at most
  100 refs a call, so the list sends one call per 100 rows): one index read
  per row and shown Check, plus, for a row with results, the stored PR's head
  (the project's links, read once per call, and the PR row).

## Disconnect, revocation, and reconnect

Disconnect immediately hides synchronized PR content from the affected
project and blocks live reads. Detected installation suspension, uninstall,
or repository-access revocation does the same. A remote revocation takes
effect when Convoy detects it; do not promise instantaneous detection of a
missed remote event.

Schedule retained data for deletion after 30 days. A project admin can
delete a disconnected repository's retained data sooner with Delete now.
Authorized reconnect before deletion cancels it and reconciles the retained
metadata. Preserve
existing task links. Another project's active authorized connection must
not lose data when one project disconnects.

Every completion of background work must recheck the active connection.
A stale import, webhook job, or live fetch must not restore disconnected
content. Deletion must recheck the retention deadline and current connection
in its transaction so a reconnect wins over obsolete cleanup work.

Transient GitHub failures are not access revocation. For those failures,
retain previously displayed metadata with a freshness/error indication;
block new content if authorization itself cannot be established.

## Deployment configuration

Operators register a GitHub App and configure backend environment variables
for hosted and self-hosted deployments. A guided registration UI is not
required. The same code runs with each deployment's configured App.

Proposed configuration includes App ID, private key, App slug, OAuth client
ID/secret for verifying the connecting admin, and a webhook secret. Final
variable names belong in the environment examples and public deployment
docs. Secrets must reach the Convex backend, never NEXT_PUBLIC variables.
Use typed optional environment declarations following generated Convex
guidance so deployments without GitHub configured still run normally.

Require a reachable webhook endpoint. Self-hosted operators configure it
and the callback URLs. Document a supported authenticated deployment and
dedicated webhook routing.

The App requests every permission the plan needs from the first slice:
Pull requests write, Issues write (comments), and Contents write (merge,
branch deletion), Checks write (publishing Pull request checks), Actions
write (an agent re-running failed checks, added later:
[Pull request watch → Re-running failed checks](pull-request-watch.md#re-running-failed-checks-slice-6)),
plus read access to commit statuses.
Changing an App's permissions later makes every connected organization's
owner re-approve, and an organization whose owner never approves quietly
stops working. The install screen explains that writes act as the member's
own account, except check runs: only an App can create them, so Convoy
publishes Pull request checks as itself for any member who can run the
checks, with no Linked GitHub account. Issue back-links are the second
exception: Convoy posts them as itself
([ADR 0018](../adr/0018-issue-back-links-post-as-the-app.md)). An agent's
pushes from a team environment are the third
([ADR 0012](../adr/0012-pr-writes-act-as-the-users-own-github-account.md#addition-an-agents-pushes-on-a-team-environment-os-2688)). Otherwise installation credentials
read and synchronize, and user-to-server tokens from each member's Linked
GitHub account write.
Each installation token is minted for one repository with read access to
pull requests, checks, commit statuses, contents, and metadata only. A
token without one of these gets a 403 from that endpoint. Publishing a Pull
request check mints its own token with Checks: write and metadata read only, and an
issue back-link one with Issues: write and metadata read only. An
isolated environment's web setup clone mints one with contents and metadata
read only, for a member with `CLI_THREAD` on the project
([user environments](cli-user-environments.md#cloning-in-an-isolated-environment)).
A team Space mints the same read-only token for each linked repository when
it clones at setup. After that, every git command a run makes mints a token
for one repository
([team environments](cli-team-environments.md#git-in-a-space)): Contents
write and metadata read for a member's run, whatever the member's own GitHub
role, and read only for a project run or a worktree setup script
([pushing from a Space](cli-team-environments.md#pushing-from-a-space)). The
connecting admin's personal credentials only prove setup authority.

## Proposed module boundaries

Use a normal `apps/web/convex/integrations/` domain with one module folder
per provider ([ADR 0013](../adr/0013-one-folder-per-integration-provider.md)).
GitHub lives in `integrations/github/`, so its functions are
`api.integrations.github.<file>.*`. Schema contracts shared by every provider
(`integrationProviderValidator`, `integrationSetupStatusValidator`) live in
`convex/lib/contracts/integrations.ts`; GitHub's own (link and sync status,
PR state, normalized PR) live in `convex/lib/contracts/github.ts`. No
separate Convex component or generic plugin framework is required.

| Location | Ownership |
| --- | --- |
| `integrations/github/core.ts` | Connections: settings status, PR link targets, disconnect, Delete now, Sync again, project deletion, revocation, and the retention purge |
| `integrations/github/setup.ts` | The connect flow: `beginSetup`, the OAuth callback (`completeSetup` action, `claimSetup` and `authorizeSetup` mutations), repository selection (`listSetupRepositories`, `saveRepositories` action, `applyRepositories` mutation), cancel, and expiry |
| `integrations/github/sync.ts` | Background sync: the repository lease, job claim, recovery, and commit, the sync worker, webhook fan-out, and the reconciliation cron |
| `integrations/github/checkRuns.ts` | Publishing a Pull request check result as a GitHub check run (`publish` internal action) and recording why it failed |
| `integrations/github/pullRequests.ts` | Stored PR reads (`list`, `get`, `stack`, `referencedTasks`) and the live `readDiff`, `readOverview`, `readFile`, and `readCommit` actions |
| `integrations/github/lib/github.ts` | GitHub REST client and credentials: App JWT, installation tokens, setup token encryption, and the OAuth exchange |
| `integrations/github/lib/parsers.ts` | Narrowing GitHub JSON into normalized PR and diff metadata |
| `integrations/github/lib/lifecycle.ts` | Starting a reconciliation pass and disconnecting a link, shared by connect, disconnect, and the cron |
| `integrations/github/accounts.ts` | Linked GitHub accounts and user-to-server tokens: Connect, Disconnect, revocation, refresh on use (`withUserToken`), writing to a PR as the member (`writeAs`), and the repository permission |
| `integrations/github/comments.ts` | Conversation comments written as the member: `create`, `update`, `remove` |
| `integrations/github/states.ts` | PR state changes written as the member: `update` (close, reopen, draft, ready, archive, unarchive) |
| `integrations/github/assignees.ts` | PR assignees as the member: `list` (searches assignable people), `update` (one person), `clear` |
| `integrations/github/guides.ts` | Guides: requests, submission, validation, and reads |
| `integrations/github/httpHandlers.ts` | Callback and webhook entry points |
| `integrations/github/lib/*Repo.ts` | One data-access contract per owned table |
| `integrations/github/lib/validators.ts` | Shared validators, inferred types, and projections |
| `integrations/github/lib/permissions.ts` | Shared access rules |
| `integrations/github/errors.ts` | Domain errors |

Only create shared helper files when there are multiple consumers. Grow
modules into folders under the existing entity/helper rules if needed.
Callables use repos for all database access. External API work belongs in
actions, while deduplicated upserts and lifecycle changes are transactional.

Keep meaningful connection/repository/PR shapes provider-neutral. GitHub
installation semantics, webhook events, search syntax, and payload parsing
stay in the GitHub module. Adding GitLab later should add provider behavior
inside this domain, not conditionals throughout tasks and threads. Do not
create unused provider implementations or speculative GitLab fields now.

### UI boundary and external wiring

The UI folder is `apps/web/components/blocks/integrations/`; its `index.ts`
is the only public entry, `project-integrations-page.tsx` holds the catalog
index and routes to a provider page, and everything GitHub-specific lives in
`github/`. Its `index.ts` and exports at most three things:
`ProjectIntegrationsPage`, `PullRequestsPage`, and `PullRequestLink`.
The OAuth callback route mounts `<ProjectIntegrationsPage callback="github" />`.
The PR page owns both list and reader modes. Its hooks and pure helpers
(`use-integration-status.ts`, `github-patch.ts`) live inside the UI folder
and are private to it, with no separate entry point. Enforce these imports through the existing ESLint restrictions.

Name the external wiring before implementation:

- `lib/navigation/routes.ts` adds the project PR list/reader route helpers
  and `projectGithubIntegration`.
- The project settings config enables Integrations; the existing
  `settings/[section]/settings-page-content.tsx` host mounts
  `ProjectIntegrationsPage` (the index) from the public entry, and
  `settings/integrations/github/page.tsx` mounts it with `provider="github"`.
- The project PR route mounts `PullRequestsPage`; the existing sidebar
  navigation adds a "Pull Requests" item with a pull request icon (GitHub is
  only one possible source) in the Developer group,
  using the route helper. The [sidebar](app-sidebar.md#project-navigation)
  uses the project navigation row's `hasActiveRepository` flag to hide the
  item when no repository is connected. This only changes navigation, so
  direct links and CLI commands stay the same.
- The user settings dialog mounts `ConnectedAccountsSection` from the same
  entry as its Connected accounts section.
- Existing thread PR badges (`ThreadPrBadge`, so every thread surface),
  task-table PR icons, and task-detail PR links mount `PullRequestLink` from
  the same public entry. Its lookup is one `integrations.github.core.listLinkTargets`
  subscription per organization, shared by every link on screen, never a
  GitHub call per row.

The Pull requests settings section is `PullRequestSettingsSection`, mounted by
the project settings content; it takes `PullRequestChecksSettings` from the
checks module. Attaching PRs to threads adds `AttachedPullRequestPill`,
`PullRequestSelectorDialog` (the composer), and `AttachedPullRequestReader`
(the thread sidebar tab): the thread module mounts each one directly. Guide runs start CLI threads through the threads domain's
existing creation path; the integration domain never creates threads on its
own.

Backend wiring stays at `schema.ts`, `http.ts`, `crons.ts`, and typed env
configuration. The new integration domain owns new integration entities.
Existing task-link tables/repos, CLI snapshots, and CLI op processors stay
with their current owners. Do not create parallel copies in integrations.
When the PR reader becomes a second consumer of diff presentation, extract
that presentation to `components/custom/` in the same slice. CLI fetching
and mutations stay with threads. There is no standalone refactor slice.

## Proposed technical defaults for review

These complete the implementation proposal; they are not additional
product decisions already confirmed in the interview.

- Share provider metadata within a Convoy organization, keyed by provider,
  host, immutable repository ID, and PR ID. Keep authorized project-repository
  associations separate. Never share records or annotations across tenants
  merely because the GitHub IDs match. Preserve per-project disconnect
  deadlines; purge shared metadata only when no authorized or retained
  association still needs it.
- Persist normalized repository/PR metadata and minimal delivery/job state,
  not arbitrary full webhook payloads or file bodies. Keep future priority,
  review layers, and execution records out of provider metadata.
- Validate webhook signatures before enqueueing. Acknowledge after durable
  receipt and process asynchronously. Treat events as refresh signals,
  account for out-of-order delivery, and serialize or version writes so older
  work cannot overwrite newer state. Slice 1 has no delivery-ID
  deduplication: the scheduled job is the receipt, and a duplicate costs a
  refetch, never a second row. Delivery history is a follow-up under OS-1852.
- Reconcile active repository access and open/recently changed metadata in
  bounded jobs, starting with a 15-minute cadence. Respect rate limits and
  back off with retries. Webhooks are the normal update path; this is repair
  work, not UI polling or an unrestricted closed-history crawl.
- Coalesce identical page requests, but guarantee one logical PR through
  indexed transactional upserts. Use independent repository cursors and a
  project-level merged page. Start with 30 visible rows and the accepted
  update-time ordering. Track coverage, invalidate stale page traversal on
  refresh, and label partial/error results rather than claiming completeness.
- Use backend-scoped, rate-limited search per installation and combine
  results in update-time order. Start with 30 results per page. Do not claim
  a global relevance score across installations. Bound automatic fan-out
  and show per-source failures without broadening authorization.
- Recheck connection authorization before returning live results and before
  committing imported metadata. Carry a connection generation through jobs
  and cleanup so disconnect/reconnect invalidates obsolete work.
- Use stored-state subscriptions for tracked PR revision notifications.
  For an untracked search result, recheck metadata on focus or explicit
  refresh without creating a PR record or starting list polling.
- Prefer synchronized state for connected tracked GitHub PR badges; preserve
  CLI snapshots for untracked/disconnected/provider fallback. Resolve
  navigation in batches rather than one GitHub call per badge.

## As built

Slice 1 (OS-2178) connected one repository per project, imported its open
PRs, and added a basic text-diff reader. Slice 2 (OS-2179) widened it to many
repositories per project, the playground's settings and list layouts, PR
links into the reader, and reconciliation. Slice 3 (OS-2180) rebuilt the
reader in the playground's layout; see [The reader](#the-reader). Slice 4
(OS-2181) added closed history and live search; see
[Closed history and search](#closed-history-and-search).

### Data model

Split integration tables by kind where that is natural: these are code-host
tables, and a future Jira or Confluence connection gets its own tables
without repository constraints. Within a kind, every row carries a required
`provider` discriminator from its first insert, and provider-only fields live
in a nested object (`github: { installationId, accountLogin }`). With one
provider, rows use `v.literal("github")` and a plain nested object; a second
provider turns each table into a union of complete discriminated objects.

| Table | Holds |
| --- | --- |
| `integrationRepositoryLinks` | A project's authorized link to one repository: status (`active` or `disconnected`), `generation`, installation identity, retention deadline. A project has up to 100 active links |
| `integrationRepositories` | Repository metadata and sync state (lease token, import page, last success, error, the running and last finished reconciliation pass, closed-history coverage and the page on its way), plus open and closed PR counts, shared by the links of one organization |
| `integrationPullRequests` | Normalized PR metadata, one row per repository and number, with the REST `stack`, `archived`, the last known `conflicts`, and the sidebar's `mergeStatus` with its claim and stale mark. Indexed by head SHA and state too, for check events |
| `integrationSetups` | A 10-minute connect flow bound to one user and project, with the app page to return to (`returnTo`) when Connections started it |
| `integrationLinkedAccounts` | A member's Linked GitHub account in one organization: GitHub user id, login, avatar, encrypted access and refresh tokens, the access token's expiry, a refresh lease, and status (`active` or `reconnect`) |
| `integrationPullRequestGuides` | A project's Guide of one PR revision: requester, run thread, status (writing, ready, failed), base and head, runtime and model, a failed Guide's `failureReason`, and a follow-up's `base` and `changes` counts. Indexed by project, repository, number, and `createdAt` (the menu order, which a Retry restamps), and by thread |
| `integrationPullRequestGuideSteps` | A ready Guide's steps (a follow-up's with their `change` and `whatChanged`) and a follow-up's `removedStepTitles`, up to 800 KB, one row per Guide, indexed by Guide. Kept apart so the Guide menu reads 20 small rows, not 20 sets of steps; deleted with the Guide |

`cliThreads.pullRequestGuide.headSha` marks a Guide run's thread, set at creation.

### Connecting

Project admins who enable Connections preview manage each installation from
the [Connections directory](connectors.md#github) instead. A setup started there returns there.
Elsewhere Settings → Integrations is an index with one GitHub row. Its badge reads
Not set up, Not connected, "N repositories connected", or Disconnected, and
the row opens `settings/integrations/github`. Other providers get rows when
they exist, not as "Coming soon" placeholders.
The OAuth callback page centers its message on the screen. The GitHub page
uses the standard settings header with "Back to
integrations", then a Connected organizations heading with an Add
organization "+" for admins. Each GitHub account the App is installed on
(`accountLogin`) gets its own card: an initial avatar, the name, a sync dot
with "Pull requests synced", "Importing pull requests…", "Sync failed", or
"Disconnected", and "· N repositories". Its ··· menu (admins) has Manage
repositories and Disconnect <account>, which disconnects every repository of
that account after a confirmation; a card whose repositories are all
disconnected shows Reconnect GitHub instead. Below the header the
repositories form an edge-to-edge list with full-width separators, then the
footer: lock for private, the name, and a connected check (its tooltip reads
"Connected. Pull request changes on GitHub show up here automatically."), or the sync error
with Sync again. A connected repository's ··· menu (admins) has Disconnect
repository, which confirms and calls `core.disconnect` for that one link.
Removing never goes through GitHub, so an admin who lost GitHub access to
the repository (a transfer, a removed membership) or has no GitHub account
can still remove it. Adding still needs Manage repositories. A disconnected repository is one row: the name with a
Disconnected badge, then on the right "Will be deleted on <date>", a (?)
popover explaining the 30-day retention (and the revocation reason, if
any), and a small Delete now for admins, which confirms first. The footer reads "PR metadata last synced
<time>" for the account's least recently synced repository, or, once all are
disconnected, "Pull requests are hidden. They'll be deleted on <date> unless
you reconnect." Settings shows
the active links and the 30 most recently disconnected ones. With nothing
connected the card reads No repository connected, with Connect GitHub for
admins.

1. **Connect GitHub** (`integrations.github.setup.beginSetup`, project admins only)
   stores a setup with a hashed random state and sends the browser to
   GitHub's OAuth authorize URL.
2. GitHub redirects to `/integrations/github/callback`, a signed-in app page.
   `integrations.github.setup.completeSetup` claims the setup once (it must belong
   to the caller, be unexpired, and the caller must still be a project admin),
   exchanges the code, and stores the user token encrypted (AES-GCM, key
   derived from the App's client secret) until the setup ends.
3. The GitHub integration page opens the repository picker
   (`?setup=<id>`, `appRoute.projectGithubIntegration`). It lists the
   repositories of every App installation the user can reach. The server
   pages 30 at a time, one installation after another; the picker follows
   every cursor and shows the whole list at once, with no Load more, so the
   user who just granted access sees every repository without another click.
   Ones the user does not administer are disabled, grouped by owner, with the
   project's connected repositories checked. **Manage access on GitHub** opens
   the App's install page in a new tab, where the user installs the App or
   adds repositories to it. The App's Setup URL is the callback page (with
   Redirect on update on), which says the install is done and closes its tab
   when the browser allows; returning to the Convoy tab reloads the list.
   With repositories listed, a search box filters them by full name and a
   Refresh icon reloads them; checked repositories stay checked through both.
   A search miss says no repositories match. Each page returns the
   installation IDs the user reaches, so with none listed the dialog says
   either to install the App or to give it more repositories. Then Manage
   access on GitHub is its only action. Each candidate carries its
   `installationId`, and an optional `installationId` argument lists only that
   installation's repositories.
4. **Save repositories** applies the selection in one transaction: it
   disconnects the connected repositories the user unchecked (a Convoy check
   only, so a repository the user no longer administers on GitHub, or cannot
   see there, can still be removed; the picker lists those too) and connects
   the newly checked ones, after the user accepts that every project member
   can read them. `integrations.github.setup.saveRepositories` rechecks GitHub
   admin permission with the user token for each repository to connect,
   finds its installation, and mints a repository-scoped installation token
   to prove coverage; one failure saves nothing, removals included. The final
   mutation rechecks Convoy authority, accepts only the project's own links
   to remove,
   keeps the project at 100 active links, leaves an already active link
   alone, reactivates the project's retained link to the same repository if
   any, and deletes the setup. When another project's active link already
   keeps the shared repository current, that is all. Otherwise it schedules
   the import when the repository never finished one, and a reconciliation
   pass when it synced before (see Reconciliation).

Setups expire after 10 minutes, and starting a new one replaces the user's
earlier setup for the project. Opening a `?setup=` link whose setup is gone
shows the expiry message and clears the parameter. The callback page never
shows GitHub's `error_description` (anyone can put text in a URL); it shows
the catalog message and a link back to Convoy.

`core.get` reports `canManage` from the project role alone, so a project
admin on a deployment without the App still gets the link from the PR page
to the GitHub integration page, which then explains that the App is missing. The
deployment counts as configured only when all six variables are set and the
private key is PKCS#8; a PKCS#1 key logs a warning and reads as not
configured.

### Reading

- `integrations.github.pullRequests.list` is a live paginated query (30 rows) over
  the project's active links, merged in index order with one stream per
  repository and state (convex-helpers `mergedStream`). It takes the tab
  (Open: open and drafts; Closed: closed and merged), an optional repository
  id, the sort (Last updated or Created on, indexed), and the order.
  `pullRequests.get` is the reader's live metadata. Both require project
  membership and the project's own active link; a repository id alone
  authorizes nothing, and one the project has not connected lists nothing.
- The PR page has an `h-14` header bar with the title and, for admins,
  Manage repositories, then a centered `max-w-4xl` list: Open and Closed
  tabs with counts summed from the repositories in scope (plain muted
  numbers, as counts are elsewhere in the app), the repository
  filter, and the sort menu (Created on or Last updated, Oldest or Newest;
  Last updated, Newest by default). Each row shows the state icon and title
  over "owner/repo #number · author · updated <time>", and up to two labels.
  An empty tab (no PRs, still importing, or a failed import) shows its empty
  state right under the toolbar. With no connected repositories, a centered
  panel offers **Open Integrations** to admins. The filters survive opening
  a PR and coming back. A repository whose sync
  failed puts "owner/repo: <error>. Showing the last successful update." in
  a banner above the rows. The Closed tab imports closed history as it pages
  (see [Closed history and search](#closed-history-and-search)), and its count
  shows only once every repository in scope has all of its history.
- `PullRequestLink` matches `https://github.com/<owner>/<repo>/pull/<n>`
  against `integrations.github.core.listLinkTargets` (the active links of the
  organization's projects the caller can read, up to 500), case-insensitively.
  A match opens the reader in that project, preferring the project in view;
  anything else opens GitHub in a new tab as before.
- `integrations.github.pullRequests.readDiff` is a one-shot action. It reads the PR, its
  files (first 100), and the PR again; if the revision moved, it retries once,
  then asks the reader to refresh. It rechecks access after GitHub answers.
  Patches past 1 MiB of UTF-8 in total come back without text, and the result
  is marked partial when files are missing or omitted.
- When `readDiff` finds that GitHub refuses the repository token for an access
  reason, it schedules the access check for that link and generation, so a
  missed uninstall webhook still hides the stored PRs once GitHub confirms.
- When the live revision differs from the stored row's base or head SHA,
  `readDiff` schedules a refresh of that PR, so a missed event repairs itself.
  A PR with no stored row gets no refresh: browsing it writes nothing.
- The public actions (`readDiff`, `listSetupRepositories`,
  `connectRepository`) turn GitHub failures into catalog messages, because
  Convex hides plain errors from clients in production.
- The PR page shows a failed import as its own empty state with the sync
  error, not as an empty repository.
- The reader holds the diff it loaded and remembers the stored revision
  (base and head SHA) at that moment. It shows New changes available with
  Refresh only when the stored revision moves past both: a stored row that
  lagged the live diff, and then catches up, is not a change. Losing access
  drops the held diff.
- A project the caller cannot read shows No access instead of loading.

### The reader

`?repo=&pr=` turns the PR page into the reader: the PR browser pane on the
left and the reader beside it. Below the `md` breakpoint the browser pane
hides and the reader fills the screen, with a back arrow in its header to
the list (OS-2512).
While the project, its connections, or the PR load, both panes show
skeletons in their real shape: the pane's header, search bar, and rows in
the current layout (compact or cards; Closed and search rows always
compact), and the reader's header, tab row, and Overview.

- **Browser pane.** A header with the back arrow and "Pull requests", then
  a search bar, then Open and Drafts groups from `pullRequests.list` (the
  Open tab) with the thread list's Load more, then a Closed section. The
  search bar is `h-[41px]` with a bottom border, the reader's tab-row
  height, so its line meets the one under the tabs. Typing runs live GitHub
  search, and its results replace the groups. Closed works like the thread
  list's Done: collapsed by default (the choice is kept in local storage),
  compact rows whatever the layout, and a Load more of its own. The section
  mounts its list only while open, so a collapsed Closed reads and imports
  nothing. Closed rows and search results carry the state icon, since they
  mix closed, merged, and open. The filter button opens the thread list's settings dropdown: a
  Compact layout switch, then radio items for Sort by, Order, and
  Repository (shown only with more than one connected), then Author and
  Assignee ([You filters](#you-filters)). Filters are shared with the list page.
- **Browser rows** are drawn like thread cards: `#number`, title, and
  updated time, then the head branch with the stack badge and, at the
  line's right end, the [merge status icon](#merge-status-in-the-sidebar)
  (the repository leads that line when more than one is connected). Compact
  layout draws them like compact thread rows instead: one flat line of
  `#number`, title, stack badge, merge status icon, and a short time ("4d"),
  with the branch in the row's tooltip. The choice is the server-stored user
  preference `pullRequestCompactLayout`, on by default and separate from
  the thread list's. There is no state icon, since the group already names
  it. The open PR gets the thread list's active highlight. The pane is
  resizable (256–560px, default 320) by dragging its right edge or with the
  arrow keys, and the width is kept in local storage.
- **Header** (`h-14`): state icon, the title truncated with a tooltip, the
  Archived badge, the Stack button, the Merge status popover (open PRs
  only), Review ([Reviews](#reviews)), the state actions, and Open on GitHub.
  On mobile, Refresh and Open on GitHub move to the end of the More actions
  menu, which then shows for every state, Archived included.
- **Tab row**: Overview, Guide, Commits, and Diff, with the displayed revision
  ("main → 8a3e7d1", the held diff's head) on the right. Guide shows an
  empty state until slice 5. New changes available sits under the tab row;
  Refresh reloads the diff and the Overview together.
- **Overview.** `readOverview` is a one-shot action, read on open and on
  Refresh, never subscribed. It runs after `readDiff` with the diff's base
  and head SHAs, so both describe the revision on screen: it reads the PR, then in parallel its first
  100 commits, reviews, issue comments, and inline review comments, the head commit's check runs and
  combined status, and `compare/<baseSha>...<headSha>` for behind-by (null when
  GitHub can't compare, such as a deleted base branch), then the PR again.
  A PR whose base or head is not that revision on either read fails with the "changed
  while loading" message. Check runs map to
  GitHub's rollup: `completed` with `success`, `neutral`, or `skipped`
  passes, any other conclusion fails, and anything not completed is
  pending. Pending (draft) reviews are dropped. The main column has the
  description (markdown), the Conflicts card when
  GitHub reports `mergeable: false` (with Resolve on GitHub to
  `<pr>/conflicts`), the GitHub checks card (passed rows folded), one
  Evidence card per referenced Task (`TaskEvidenceCard` from the checks
  module: worst rows first, passed rows folded into one row; its thread links use the task's own project), the folded
  Commits card, and Activity: the task timeline's header over opened, commits,
  reviews, and comments, read-only, with no Threads source yet. Comments
  carry the author's GitHub avatar, small, beside the author and time, with
  the body full width under them, as in the task timeline. Images in the description and comments
  sit inline with their text, as on GitHub, so bot tables keep each icon
  beside its label: they get no download button, and a superscript
  holding only an image is dropped so it doesn't lift the image (OS-2403). An inline review comment shows under
  the Comments source laid out like any other comment: avatar, author
  and time, then a bordered card that quotes the file, "Line 3" (or
  "Lines 2–3"), and the commented lines, then the comment. The quote
  is cut from the end of the comment's `diff_hunk`, which GitHub ends at
  the commented line, so it costs no extra request; an outdated comment
  keeps the lines it was left on. A review
  with a body shows as a comment ("maya requested changes"), so its text
  stays readable. While the overview loads, placeholders keep the cards',
  properties', and Activity's shapes (its header, the composer, a comment
  row, and an activity rail); a property with no value shows the task table's
  dash. Properties:
  Status, Tasks, Stack, Reviewers (a re-request wins, then the latest
  approval or change request, then a comment; the author's own review
  comments never list them, as on GitHub), Assignees, Labels, and
  Milestone (each only when GitHub has a value), and Branch ("Based on #482",
  then conflicts, behind, up to date, or "Couldn't compare with main" when
  behind-by is unknown). Below the container width that fits the
  properties column (`@4xl`), the column hides and the header carries them
  instead: a Status badge ends the title row, the branch state ends the
  author · base ← head · opened time row (relative, full date on hover), and one row under it holds Tasks, Stack
  (a popover with the stack map), Reviewers, Assignees, Labels, and
  Milestone, each only when it has a value. Threads stay out of that row,
  since Activity lists them. Fix buttons and the composer come
  with slices 5.5 and 6.
- **Merge status** is read-only: the stack map, reviews, the checks list
  under the rollup, behind-base, mergeability ("Checking mergeability…"
  while GitHub reports `null`), and conflicts with Resolve on GitHub. A head
  that merges cleanly but that GitHub can't rebase (`rebaseable: false`)
  reads "This branch cannot be rebased due to conflicts" in place of "No
  conflicts with base branch" while Rebase and merge is the picked method,
  with a Fix button that drafts the same rebase thread as Resolve locally. Its
  button's icon is red for conflicts or failing checks, the pending circle
  while either is unsettled, and green otherwise. The reader gets no event
  when mergeability settles or a check finishes, so while mergeability reads
  `null` or a check is pending, the reader re-reads both alone with
  `readMergeStatus`: the PR and the head's checks at the displayed revision,
  after 2, 4, 8, 16, and 30 seconds, then every 30 seconds for at most 60
  reads (about 28 minutes). It stops once both settle, the PR moves past that
  revision (`null`), or a read fails. The popover's header has Refresh from
  GitHub, the same as the reader header's, since the popover covers the New
  changes prompt. Refresh re-reads everything. No CLI command: this only
  keeps the popover current.
- **Diff.** The file tree in the split pane (closable), a bar with "4 files
  +14 -0 · 1 / 4 reviewed", collapse-all, split/unified, and wrap. Each file
  has a Reviewed checkbox; reviewing folds the file and un-reviewing unfolds
  it. Lockfiles and generated files start folded with a "Generated" label
  ([generated files](cli-thread-run-diffs.md#generated-files)). A rename shows "Renamed from …", or "File contents are unchanged"
  without a patch. The file button opens the whole file in its own tab
  through `readFile`: the Contents API at the diff's head SHA, or at its
  base SHA for a deleted file. Files over 1 MiB read as too large, and a NUL
  byte reads as binary. `readFile` reads any path at any ref in a connected
  repository, the same scope a project member already has through diffs.
- **Commits tab** (OS-2562), laid out like the worktree History tab's List
  layout: the Overview's commits newest first on the left, the open commit
  on the right, the newest until one is picked. The list's top bar ("2
  commits") sits level with the commit pane's bar. Arrow keys and `j`/`k` move
  through the list. Below 600px the list and the commit take turns, with
  "All commits" to go back. The commit pane has a bar with "2 files +3 -1",
  collapse-all, split/unified, and wrap, then the whole message, author,
  date, and the short SHA linking to GitHub, then the files as the Diff
  tab's sections without Reviewed checkboxes, which belong to the PR's
  diff. The list comes from `readOverview`, so it waits for it and shows
  its first 100 commits; past that a note says the newest ones aren't shown
  and links the PR's commits on GitHub. Each commit's files come from
  `readCommit`, the commits API at that SHA with `per_page=100`: read once
  per SHA when the commit opens and held by the reader for the session, so
  switching tabs or commits reads nothing again. A commit never changes, so
  Refresh doesn't drop them; losing access does, with any read still in
  flight, as it drops the held diff. A commit with 100 files or more, or past the
  1 MiB patch budget, reads as partial and links the commit on GitHub; for a
  merge commit GitHub diffs against the first parent. An unknown SHA (422)
  fails with the commit-not-found message. `readCommit` reads any commit in
  a connected repository, the scope `readFile` already has. No CLI command:
  agents read commits with `git` or `gh` in their checkout.
- **Reviewed marks** live in local storage under
  `convoy:github:reviewed:<repositoryId>:<number>`, mapping each path to the
  file's blob SHA from GitHub's files response. A revision that changes the
  file changes its SHA, so the mark clears.
- **Stacks.** Every PR read stores GitHub's REST `stack { id, number, size,
  position }`; a shape the parser doesn't know reads as no stack rather
  than failing the sync. `pullRequests.stack` lists the stored Layers by
  `by_repositoryId_and_stackId`, bottom first. The list row, browser row,
  and header badges read "Stack 2/3" from the row and load the map only when
  opened. Shift+K and Shift+J open the Layer above and below. Layers Convoy
  never stored (closed history not imported yet) are missing from the map.
- **Archived** comes from the REST PR object's `archived` flag.
- **Conflicts mark.** Only a single-PR read carries `mergeable`, so the row's
  `conflicts` is set by webhook refreshes and the sidebar's merge status
  reads, and kept when a list page or a still-computing `null` has no answer.
  GitHub sends no event when mergeability settles, or when the base moves, so
  the mark can be stale; `readOverview` schedules a refresh when it sees a
  different answer.
- **Referenced Tasks.** `referencedTasks` scans the stored title, head
  branch, and labels for `<alias>-<number>` (an alias as in
  `REF_QUERY_REGEX`, not inside a longer word or number), up to 10 refs,
  looks each project up by alias in the organization, and returns the task
  (active, then archived) only when the caller has task view on that
  project. Nothing is stored. A PR without a stored row (a search result)
  has no referenced Tasks yet.

### Merge status in the sidebar

Each open row in the reader's PR browser ends its branch line with one icon
for whether the PR can merge. Hover or keyboard focus shows why. Full checks,
reviews, merge methods, and the Merge button stay in the reader's Merge
status. No CLI command: this is a display of data the reader already shows,
and `convoy` has no PR list to put it in.

- **What it shows.** The icon follows the reader's header button, through
  the same `mergeTone`: red when the branch conflicts, branch rules block it
  (`BLOCKED` or `BEHIND`), or checks failed; the pending circle while
  mergeability is recomputing or checks are running; green when a read came
  back clean. A clean draft shows the draft icon instead of green. A review
  blocks only through branch rules, so "Review required" or "Changes
  requested" appear only beside a branch-rules block. Rebase conflicts
  depend on the picked merge method, so the sidebar leaves them to the
  reader. The tooltip lists every reason, worst first, like "Conflicts with
  main · Checks failed".
- **Unknown is never green.** Before the first read, after a push (the
  stored read was for another head or base), or when GitHub gave no full
  answer, the icon is a faint circle reading "Loading merge status" or
  "Couldn't read the merge status from GitHub". A GraphQL error on a PR's
  path (a check rollup GitHub refused, say), a PR without a head commit, or
  an answer that doesn't parse counts as no answer for that PR alone. A
  `mergeStateStatus` of `UNKNOWN`, a missing one, or one GitHub never
  documented reads as mergeability being checked. `UNSTABLE` (a commit
  status that hasn't passed) reads as checks running when the rollup doesn't
  say worse. An explicit `CONFLICTING` stays red while the merge state
  recomputes, and while mergeability reads unknown the stored Conflicts mark
  stands in, beside any other reason. GitHub's `isDraft` shows the draft icon
  even before the stored row has caught up. Closed rows and search hits show
  no icon.
- **Only what someone sees.** The browser asks only while its pane shows
  (from `md` up) and only for the loaded rows of the Open and Drafts groups
  that are expanded. A collapsed group unmounts its rows, and opening it asks
  for them at once.
- **One request per installation.** The row carries the last read
  (`mergeStatus`) and when it is due again (`mergeStatusDueAt`), so the list
  renders at once from `pullRequests.list` with no GitHub call. The browser
  sends the due rows to `mergeStatuses.request`, up to 100 at a time. That
  mutation checks project view and that each row's repository is one of the
  project's active links, then claims each due row by stamping
  `mergeStatusRequestedAt`. A claim holds 45 seconds, past GitHub's timeouts
  for a token and a query, so a second viewer asking meanwhile adds nothing.
  It schedules `mergeStatuses.fetch` with the claim time. The action reads
  only rows that claim still holds, mints one read token per installation,
  and asks GraphQL for up to 50 PRs per request by repository alias and PR
  number: `headRefOid`, `isDraft`, `mergeable`, `mergeStateStatus`,
  `reviewDecision`, and the head commit's `statusCheckRollup.state`. Thirty visible PRs in one
  installation cost one token and one GraphQL request; a fresh cache costs
  none.
- **Storing.** `mergeStatuses.store` writes each answer only while the row
  is still open, its claim is the one the read ran for, its head and base are
  the ones the read was asked for, and its link and generation are
  unchanged. A later claim's read wins, whichever finishes first. A head
  GitHub has that the row lacks is a missed push: the answer stores as
  unknown, and up to 3 such rows per repository and read are synced at once.
  Reconciliation repairs the rest, so a webhook outage can't turn one batch
  into a REST read per row. A failed request (rate limit, outage, lost
  access) stores the whole batch as failed. A known `mergeable` also updates
  the row's Conflicts mark.
- **When it is read again.** A settled read expires after 5 minutes, for
  changes no webhook reports, such as the base branch moving. A read with
  mergeability unknown or failed retries after 10 seconds, doubling up to 5
  minutes. A rate limit holds every row of the repositories in that batch
  until GitHub's `Retry-After` or primary reset, whatever happens to the
  rows meanwhile (`integrationRepositories.mergeStatusNotBefore`, checked by
  `mergeStatuses.request`). GraphQL's own `RATE_LIMITED` answer comes with a
  200 and no headers to read, so it waits a minute. A check run, check
  suite, or status on a head marks every open row with that head stale,
  watched or not, a fork's too (GitHub lists no PR numbers for a fork). A
  `pull_request` event, a submitted review, and a dismissed review mark
  their PR stale; a comment doesn't. A dismissal reaches no Pull request
  watch. A stale row keeps its icon and is read again 10 seconds after its
  last read. An event writes the stale mark only if none landed since the
  last read or claim, so a burst of check events costs one write per row,
  while an event during a claimed read still counts. The read stores its
  claim time as `checkedAt`, so any event after the claim leaves the row
  stale, even one that landed before the read started.
  Nothing polls PRs nobody has open.

### Closed history and search

- **History pages.** `pullRequests.loadHistory` (project view, so viewers
  too) schedules one page of `state=closed&sort=updated&direction=desc` per
  repository in scope, under the repository lease like every sync job. The
  first call imports page 1 of each repository with no history. With
  `more`, it imports the next page of the repositories whose coverage holds
  the list back. A repository with a page on its way (`historyRequest`) is
  skipped, so two sessions opening Closed at once fetch the page once. The
  usual upsert by repository and number keeps one row per PR. Every page
  after the first also re-reads the page before it: a closed PR reopened
  since the last page shifts the list up and moves rows onto that page. The
  list is sorted by update time, so a window (the two pages) that starts
  older than `coveredThrough` may have rows missing between the two. Then
  the job keeps the coverage, steps the next page back by one, and schedules
  itself for it, until a window starts at or above `coveredThrough` (page 1
  always does). Any number of reopens between pages skips nothing. A request
  whose job ran out of retries or went obsolete releases itself; one older
  than 15 minutes is replaced.
- **Coverage.** The repository's `history` records the next page, the
  update time of the oldest PR imported (`coveredThrough`), and whether
  GitHub returned a short page (`complete`). Every closed PR updated at or
  after `coveredThrough` is stored: webhooks refresh closed PRs, and the
  reconciliation Changed phase inserts closed PRs once history started.
- **The Closed list.** `pullRequests.list` with the Closed tab shows rows
  updated at or after the highest `coveredThrough` among the repositories in
  scope that are not complete. A repository with no history covers nothing,
  so Closed is empty until page 1 lands. This keeps a deeply imported
  repository from listing old rows while another has gaps above them. With
  Created on, the bound filters rows instead of limiting the index range.
  History pages only in newest-updated order, so any other sort or order
  shows the imported window alone, under "Showing closed pull requests
  updated since <date>. Load more to go further back." until every
  repository in scope is complete. The connection reports each
  repository's `coveredThrough` for that date.
- **Load more** on Closed pages the stored rows first. Changing the
  repositories in scope (one connected while Closed is open) asks for the
  new ones' first page. Once they run out
  and history is not complete, it calls `loadHistory` with `more`, and pages
  the new rows in when the import commits. The connection's
  `history { started, complete, loading }` drives the spinner and the
  skeleton shown while page 1 imports.
- **Search.** `pullRequests.search` is a one-shot action across all states.
  It groups the project's connected repositories by installation, mints one
  token per group of up to 10 repositories, and sends one `/search/issues`
  request per group (at most 5, so 50 repositories; the rest are reported as
  not searched). The query is `is:pr`, the group's `repo:` qualifiers, then
  the member's text. Typed qualifiers from an allowlist pass through
  (`label:`, `author:`, `assignee:`, `mentions:`, `commenter:`,
  `involves:`, `milestone:`, `reviewed-by:`, `review-requested:`, the date
  qualifiers, and `is:`, `in:`, `no:`, `reason:`, `review:`, `draft:` with
  their known values), negated with `-` too, and a value may be quoted. A
  typed `@me` becomes the member's Linked GitHub login, since the
  installation token would read it as the app; without one the search finds
  nothing, as with the You filters. Everything else, `repo:`, `org:` and
  `user:` included, is quoted as literal text, as is a quoted phrase, so
  typed text can only narrow the scope. Hits count only for a repository their own request
  covered and that is still connected, at the same generation, after GitHub
  answers. Each page holds page N of every request, 30 hits each, and the
  client sorts every hit it has loaded by the chosen sort, so a later page
  can add newer hits above earlier ones. GitHub's
  `incomplete_results` or a total past 1,000 marks them partial, and a
  failed request names its repositories. Search writes nothing.
- **Search UI.** Both the list page and the browser pane search as you
  type (300 ms debounce), share the query, and page with Load more. A
  failed page, or one where a repository's request failed, shows Retry
  instead of Load more. Retry asks for that page again and replaces it, so
  the failure notice stays until the page succeeds. Changing the query,
  repository, or sort starts the search over from page 1, also when coming
  back to an earlier one. On the
  list page, searching deselects the Open and Closed tabs, and picking a tab
  clears the search.
- **Unstored PRs.** `readDiff` returns the PR it read (`pullRequest`), and
  the reader shows it when `get` has no stored row. Its header, Overview,
  and Diff work as for a stored PR. A PR GitHub doesn't have shows "This
  pull request isn't available" with GitHub's message and Retry.

### Sync and fencing

- Every job carries the link's `generation`. Disconnect, revocation, and
  project deletion bump it, so older jobs cannot write.
- One lease per repository serializes import pages and PR refreshes. A job
  that finds the lease held reschedules itself in 5 seconds with the same
  target, PR number included. Only the holder's commit or its recovery
  (scheduled for 2 minutes after the claim) releases the lease, so a crashed
  job is always retried before another job takes over. A lease held 10
  minutes, or one with no claim time (claimed before slice 2 stored it), is
  abandoned and the next job takes it, so a recovery that never runs (its
  module moved, for example) cannot block the repository. Commits must hold
  the current lease.
- The imported count derives from the page number, so a repeated page never
  double counts.
- **Sync again** does nothing while the repository is importing. Otherwise it
  schedules the import from its unfinished page (or page 1); a held lease
  only queues it.
- Import pages and reconciliation passes are chains. A job claims and
  commits only while it is the repository's current page (`importPage`) or
  pass (`reconcileStartedAt`), so a duplicate chain dies at its next claim.
- An import belongs to the link that started it. When that link disconnects
  mid-import and another project's link is active, the import resumes under
  that link.
- PR upserts skip older provider timestamps and unchanged rows. Equal
  timestamps write, since the lease holder fetched last.
- Connecting a repository that synced before (the same project
  reconnecting, after a disconnect or a revocation, or another project
  reusing retained rows) starts a reconciliation pass, since every event
  after the last pass may be missing, including the ones GitHub stopped
  sending before Convoy noticed a revocation.
- Every commit keeps the repository's open and closed counts from the state
  changes it wrote. A repository from before the counters starts at zero on
  its next commit and backfills its existing rows 30 at a time in PR-number
  order (`countPullRequests`). Until the backfill finishes, a commit applies
  a state change only to rows the backfill already passed, so each row is
  counted once, and the PR page's tabs show no counts rather than partial
  ones. A reconciliation pass whose Open phase lists a different number of
  open PRs than the stored open count recounts the same way, so drifted
  counts repair themselves within a pass.
- A successful PR refresh or reconciliation pass clears the sync error,
  unless an import is still unfinished; then the import's error stays.
- Failed fetches retry with backoff (up to 5 attempts) on rate limits,
  network errors, and 5xx, waiting at least as long as GitHub's
  `Retry-After` or rate-limit reset. A 403 counts as a rate limit when the
  primary quota is spent, it carries `Retry-After`, or its message names a
  rate limit (GitHub's secondary limits). Access errors schedule an access
  check instead.
- Every GitHub request times out after 15 seconds. Each sync job and each
  diff read mints its own repository-scoped token, and `readDiff` has no
  per-user limit. Cache tokens and limit reads when installation quota
  becomes a problem.

### Webhooks

`POST /api/integrations/github/webhook` verifies `X-Hub-Signature-256` over
the raw body before parsing, reduces the event to routing data, schedules
`integrations.github.sync.fanOutWebhook`, and answers 202. The scheduled job is the
durable receipt. Fan-out is a scheduled mutation that reads at most 30
targets, schedules their work, and schedules its own continuation in the same
transaction.

- `pull_request` refreshes that PR in every tenant copy of the repository.
- `issues`, and `issue_comment` on an issue that is not a PR, refresh that
  issue in every tenant copy under the lease, as a PR refresh does. The
  payload is never stored: an out-of-order or same-second delivery would
  reopen a closed issue or bring back a deleted one, and its comment count
  may lag. A 404 or 410, or a transfer's redirect to another number, deletes
  the row. A closed issue Convoy never stored is not added
  ([github-issues.md](github-issues.md#storage)).
- `installation` and `installation_repositories` schedule an access check per
  active link of the installation. Only a confirmed loss (GitHub refuses a
  repository-scoped token with 403, 404, or 422 that is not a rate limit) revokes, and only for the
  generation that was checked, so a replayed signal after reconnect is
  harmless. Rate limits and transient failures retry.

### Disconnect and retention

Disconnect (project admins) and confirmed revocation hide the project's PRs
at once and set a deletion date 30 days out. A purge job runs at that date
and checks the generation and deadline in its transaction, so a reconnect
wins. It deletes shared PR and issue rows only when no other link, active or
retained, references the repository, in batches of 30. Each batch that leaves rows
clears the repository's counts, its closed-history coverage, and
`issuesImportedAt`, so a
reconnect between batches recounts what is left instead of adding to counts
of deleted rows, and imports history again from the newest page. Deleting a project disconnects
its links the same way.

Delete now (`core.deleteRetained`, project admins, disconnected links only)
moves the link's deletion date to now and runs the same purge at once, so a
shared repository keeps its rows for the other projects. A second click while
the purge runs starts no second chain. The original 30-day purge later finds
no link and does nothing.

### Reconciliation

A cron (`integrations.github.sync.reconcile`, every 15 minutes) visits every
repository with an active link, 30 per transaction. A repository with an
unfinished import resumes it from its page. Any other repository starts a
pass unless one started less than an hour ago; an older one died out of
retries and is replaced. A pass runs under the repository lease, like every
sync job:

1. **Changed**: pages of `state=all&sort=updated` PRs back to the start of
   the last finished pass, minus 5 minutes for clock skew. A repository that
   never finished one (synced in slice 1) goes back to the update time of
   its stalest stored open PR instead, since closing any of them updated it
   after that; a single PR refresh never stands in for a pass. It updates stored rows and inserts open
   PRs. It inserts closed PRs only once the repository's closed history
   started, which keeps every closed PR updated since the covered time stored;
   before that, closed history is imported only on request.
2. **Open**: every page of open PRs, inserting any the import skipped, and
   checking the stored open count against how many it listed.
   The PRs are current once this phase ends, so it records `lastSuccessAt`
   and clears a recovered error; a failing issue phase still sets the sync
   error, which both pages show.
3. **Issues changed**: pages of `/issues?state=all&since=` back to the same
   time as Changed, 100 a page. It updates stored issues and inserts open
   ones.
4. **Issues open**: every page of open issues, only until a pass first
   lists them all (`issuesImportedAt`), which covers a first import and a
   repository connected before issues synced. GitHub lists PRs in the same
   pages, so they count toward the pages and are skipped. Since no later
   pass repairs what this listing skips, each page re-reads the page before,
   so up to 100 issues or PRs closing between pages shift nothing past it.
   Until then the Issues page says it is importing. The pass's last phase
   clears a sync error an issue page left before a retry worked.
5. The pass records its start as `reconciledAt`. A first import sets it to
   the connect time and starts a pass when it ends, so the pass covers what
   changed during the import and imports the issues.

Each case webhooks alone left open is covered:

- a webhook GitHub never delivered, or one dropped after retries: the
  Changed phase reads the PR;
- a PR that closed while an import paged past it: its close updates it, so
  the Changed phase reads it, and the Open phase finds the open PR the shift
  made the import skip;
- a crashed job that ran out of retries: the next pass, or the import resume;
- an import page that failed for good: the next tick resumes the import;
- an uninstall or revocation whose webhook was missed: the pass mints a
  repository token, and GitHub's refusal schedules the access check.

Each pass costs one Changed page and one Issues changed page in a quiet
repository, plus one request per 30 open PRs, every 15 minutes. The first
pass also reads two pages per 100 open issues and PRs together. An issue deleted or transferred while its
webhook was missed keeps its row; no phase can see that it is gone.

### Attached pull requests

OS-2193 attaches PRs to threads.

- Storage is by name, not by `integrationPullRequests` row: live-search PRs,
  pasted PRs from unconnected repositories, and rows removed by retention
  have no row. `attachedPullRequest` (`{ owner, name, number, ref }`) sits
  on `cliThreads` and as `pullRequest` on `cliMessages`. `ref` is
  `owner/name#number` lowercased, and
  `by_project_attachedPullRequestRef_deleted_inline_lastActivity` finds a project's
  threads for one PR. A renamed repository's earlier threads stop matching.
- `cliThreads.create`, `cliMessages.send`, and `editLastResend` take
  `pullRequestUrl`; `cli.threads.core.attachPullRequest` takes `pullRequest`.
  Each accepts a github.com PR URL or `owner/repo#number` and rejects
  anything else with "Not a GitHub pull request URL". A PR alone is a
  message, like a Task, and titles a new thread `owner/name#number`. A fork
  copies the thread's and each message's PR. The `pr(github):` line needs
  CLI 0.142.0: an older CLI drops the field, so a PR-only message reaches the
  agent empty. The "+" menu offers the PR picker only when the composer's
  profile runs CLI 0.142.0 or newer.
- The composer keeps the PR above its keyed content, so attaching a task
  (which remounts it) keeps the PR. A new `initialAttachedPullRequest` from the
  host replaces it. A workflow run carries the PR to its container and lane
  threads (docs/specs/workflows.md → Start).
- Pills show `#number`; the repository is nearly always the same one, so
  only the tooltip names it, at the end. They resolve title and state with
  `pullRequests.getAttached`, which matches the thread's project's connected
  repositories by name. Elsewhere, e.g. a pasted PR from another
  repository, the pill shows `owner/name#number` with no title, its tooltip
  is the URL, and it links to GitHub.
- Thread rows show the Attached pull request's `#number` beside the task
  ref, muted and linked like the branch PR badge. When it is the branch's
  own PR, only the branch badge shows.
- The thread header shows the same `#number` after the task ref (inside the
  thread tab in full view and the group strip). Like the task ref, a plain
  click opens the sidebar on the `#number` tab; a modified click opens GitHub
  (OS-2405).
- The reader header has Refresh, which re-reads the diff and overview from
  GitHub, the same as the new-changes prompt's Refresh. Start thread (a PR
  list row) opens
  `appRoute.projectThreadsWithPreselection(…, { attachedPr })`. The new-thread
  composer parses `attachedPr` with `parseAttachedPullRequest`, and the param
  stays in the URL until the thread is created, like `attachedTask`.
- `cli.threads.lists.listByAttachedPullRequest` reads up to 100 of the
  project's threads from the ref index and keeps the caller's own threads and
  shared ones (`isSharedForViewer`). A teammate's row carries `ownerName`, and
  its read and done state are false. The Threads label carries the "+", so
  the rows keep their full width. The Overview's Threads property and
  Activity's Threads source share that one subscription.
- Activity's composer is `TaskThreadComposer` with `pullRequest` in place of
  `task`, its draft keyed `pr:<ref>`. The PR pill is locked there. Its
  workflow selector starts a run on the PR (OS-2383). GitHub comments are read-only, so it has
  no comment side. Fix passes the composer a one-shot `seed`. The composer
  writes it into the draft, pushes it into the mounted editor, and focuses it,
  then `onSeeded` clears it, so a remount (a sort change, Refresh) never
  re-applies it. The Overview scrolls the composer into view. The drafts are:
  "Fix the failing GitHub checks:" or "Fix the failed OS-1 task checks:"
  followed by `- name: note` lines, or "Rebase #N on <base>, resolve the
  conflicts, and push."
- The thread sidebar's `#number` tab shows while the thread has an Attached
  pull request. It renders the reader when the repository is connected to the
  thread's project, and an Open on GitHub empty state otherwise. The stack
  hotkeys (Shift+K/J) are off there, since they would leave the thread. Once
  opened, the reader stays mounted (hidden) while another tab shows, so
  switching back doesn't re-read the diff and overview from GitHub; a newer
  push still shows the reader's new-changes prompt. The Overview
  uses a container query, not a viewport breakpoint, so in the sidebar its
  properties move to the row under the title.

### Linked GitHub accounts and comments

Slice 6 (OS-2183).

- **Storage.** One `integrationLinkedAccounts` row per member and
  organization. Tokens use the setup tokens' AES-GCM key. The
  `by_provider_and_githubUserId_and_organizationId` index refuses a second
  member linking the same GitHub account and finds every link for a revoked
  event.
- **Connect.** `accounts.beginLink` needs organization membership and signs
  the state with HMAC-SHA256 under a key derived from the client secret:
  `account.<payload>.<signature>`, the payload holding the member, the
  organization, the return path, and a 10-minute expiry. There is no setup
  row. The return path must be an app path (`/`, not followed by `/` or
  `\`); anything else returns to `/`. The callback page sends `account.`
  states to `accounts.completeLink`, which checks the signature, exchanges the
  code, reads `GET /user`, and links the account in a mutation that rechecks
  that the caller is the state's member and still belongs to the
  organization. The page then replaces itself with the return path: the PR
  reader's is its PR route, the GitHub page's is itself, and profile
  settings' is the page under the dialog, which has no route of its own.
- **Tokens on use.** `withUserToken` uses the stored token unless it expires
  within 5 minutes. Then the caller takes a 30-second lease (`claimRefresh`),
  refreshes, and stores the new pair. GitHub invalidates both old tokens the
  moment a refresh succeeds, so a caller that finds the lease taken waits for
  the stored new token (as long as a lease lasts) rather than using the old
  one, and one whose token another refresh already replaced reads it again. A
  401 while another caller holds the lease waits the same way and retries
  once with the new token. GitHub refusing the refresh token, or a 401 with no
  refresh in flight to explain it, marks the account `reconnect`. An outage releases the lease and
  keeps the account. Without the App's token expiration, tokens have no
  expiry and no refresh token and are used as they are.
- **Disconnect.** `accounts.disconnect` deletes the row, then revokes that
  access token with `DELETE /applications/{client_id}/token`, best effort.
  Leaving or being removed from the organization
  (`removeMembershipWithProjectCleanup`) deletes the row. The
  `github_app_authorization` revoked webhook, signature-checked like every
  delivery, marks every link to `sender.id` for Reconnect.
- **Access.** `accounts.readRepositoryPermission` reads
  `GET /repositories/{id}` with the member's token once per reader open:
  `admin`, `maintain`, `write`, `triage`, `read`, or `none` (also for a 403
  or 404), and null when unknown. Only `none` disables commenting; with null,
  GitHub decides.
- **Comments.** `comments.create`, `update`, and `remove` need project view
  and the project's active link, then write as the member:
  `POST /repositories/{id}/issues/{number}/comments`, and `PATCH` or `DELETE`
  on `/repositories/{id}/issues/comments/{commentId}`. Blank lines at
  the start and whitespace at the end are dropped, in the browser too. The
  first line keeps its indentation, so a code block indented by four spaces
  stays code (`trimMarkdown`). Bodies must not be empty, and hold at most
  65,536 characters. A 403, 404, 410, or
  422 from GitHub reads as "GitHub refused this…". GitHub lets anyone with
  write access edit or delete any comment, so `update` and `remove` first read
  the comment and refuse one by another author, or on another PR or issue.
  Each write returns
  GitHub's comment, which the reader patches into its held Overview, so
  Activity updates without another read. `authorId` (GitHub's user id) on
  Overview comments marks the viewer's own conversation comments. Only those
  get Edit and Delete; review comments and review bodies get neither.
- **UI.** Profile settings → Connected accounts lists one row per organization: its name over "Connected as
  @login", "Not connected", or "@login needs reconnecting", with Disconnect,
  Connect, or Reconnect GitHub. The GitHub page's Your GitHub account section
  shows the same row for its organization to every member. Activity's
  composer is the task sidebar's (`docs/specs/task-timeline.md` → The
  composer): "Start a thread" and "Add comment" mode buttons over one input
  that rests as a single line, opening on the thread side. The comment side is
  `CommentInput` ("Leave a comment on GitHub..."), and while it is open a line
  above it reads "Comments on GitHub as <login>". Fix and the Threads "+"
  switch back to the thread side. Without a link
  the comment mode button reads "Connect GitHub to comment", with a revoked one
  "Reconnect GitHub to comment", and for an account with no access on
  GitHub it is a disabled "@login has no access to this repository on
  GitHub". Both drafts live in local storage, the comment's under
  `convoy:github:comment-draft:<org>:<project>:<repositoryId>:<number>:<githubUserId>`
  until it posts, so a draft survives Reconnect and the round trip to GitHub,
  and another member signing in on the same browser never sees it. The
  GitHub account id identifies the member, since one GitHub account links to
  one member per organization.
- **Attachments and @mentions** (OS-2434). The comment side attaches files
  through [Comment attachments](#comment-attachments) (OS-2172). Typing `@` at the start of a
  word opens a picker over the PR's people, from the Overview the reader
  already holds: the author, reviewers, assignees, then commenters, the
  viewer among them (on a PR nobody else touched, they are the only one).
  Bots and requested teams aren't offered. A query nobody matches shows "No
  matches for @query", and Enter still sends. Picking one inserts `@login `,
  which GitHub turns into a mention. Arrow keys move, Enter or Tab picks, and
  Escape closes it until a new `@` is typed. Convoy members without a Linked
  GitHub account aren't offered, and no read is added. Comment and description
  bodies show `@login` in bold, as GitHub does, except inside code, links, and
  email addresses. So does the composer while typing: a textarea can't style
  its text, so its text goes transparent over a copy that draws each `@login`
  with a text stroke, which keeps letter widths, and with them the caret, in
  place.
- **References** (OS-2820). In description and comment bodies, `#n` links to
  the issue reader for that number in the PR's repository, and the project's
  task refs (`OS-123`) become the task chip. Refs inside code, link text
  (markdown or HTML) and an `@login` stay text. GitHub numbers issues and PRs together, so the issue reader
  opens the PR reader in its place when the number is a PR
  (docs/specs/github-issues.md#reader).

### Comment attachments

OS-2172. GitHub's API can't upload comment attachments, so Convoy hosts the
file and the comment links it. The link is the blob's Convex storage URL:
public and unguessable, as GitHub's own attachment links are. Anyone who
can see the comment can open the file, and on a public repository that is
anyone at all.

- **Composer.** The comment side has the task composer's attach button,
  paste, and drop onto the input box, which alone highlights. Pills show each file while it uploads; Send waits for
  them. While a file is attached the composer says "Files get a public
  link. Anyone who can see this comment can open them, on a public
  repository anyone at all." A file alone makes a comment. Files aren't
  kept with the draft, so Reconnect or a reload drops them. Editing a
  comment attaches nothing.
- **Upload.** `comments.generateUploadUrl` (project view) → `POST` the bytes
  → `comments.registerUpload({ storageId, fileName, contentType })`, which
  inserts an `integrationCommentFiles` row owned by the caller, under the
  [storage ownership](task-attachments.md#storage-ownership-os-1901) rules:
  a missing, claimed, or oversized (over 50 MB) blob gets no row, and the
  file name must be a single path segment.
- **Post.** `comments.create` takes `files` (storage ids, at most 10). Each
  must be the caller's row in the project, else "An attached file is gone".
  Each becomes one line under the body: `![name](url)` for an image, so
  GitHub shows it inline, `[name](url)` otherwise, with Markdown in the name
  escaped. The rows get `postedAt` before the GitHub request, for good: a
  discard while it runs, or after GitHub refused it, can't break a link
  GitHub may hold, even one an overlapping send posted. A refused file stays
  in the composer for Send to retry; removing it then keeps the blob.
  A successful send clears only the files it sent; one added while it ran
  stays for the next comment.
- **Lifetime.** Removing a pill or leaving the composer runs
  `comments.discardUpload`, which deletes the caller's row and blob while
  unposted. A posted (or once-sent) file is never deleted: editing or deleting the comment
  on GitHub doesn't reach Convoy, and other comments may quote the link.
  `integrationCommentFiles` is a reference table in `lib/storageRepo.ts`,
  so no other family deletes or claims its blobs. An upload abandoned by a
  closed tab stays unposted with no sweep, as task uploads do.
- **CLI.** None: the CLI has no PR comment command to extend.

### You filters

OS-2435. The list's toolbar gains Author and Assignee pickers, and the
browser pane's filter dropdown gains Author and Assignee radio groups. Each
offers All and You, so they show only while the member has a Linked GitHub
account in the project's organization. Disconnecting clears an active You
filter.

- **Matching.** `pullRequests.list` takes `author` and `assignee` (`"me"`)
  and resolves them to the caller's Linked GitHub account, matched by GitHub
  user ID, so a renamed login still matches. Stored PRs gain `authorId` and
  `assigneeIds` from every sync; a row stored before them matches by login
  until reconciliation's Open phase, or its next change, rewrites it.
  Without a Linked GitHub account a You filter lists nothing.
- **Cost.** Assignees are an array, so no index covers them, and both
  filters read rows from the usual indexes and drop the ones that don't
  match. A filtered page stops after 500 rows read and ends short, and
  each Load more reads one more page, however few of its rows match.
- **Counts.** The tab counts cover every PR, so a You filter hides them.
- **Search.** The same filters add `author:<login>` and `assignee:<login>`
  to the GitHub query, with the Linked GitHub account's login. Linking
  another account starts the search over.
- **Empty state.** Clear filters resets the repository and You filters.
- **CLI.** None: the CLI has no PR list command to extend.

### State actions and bulk actions

Slice 7 (OS-2184).

- **Writes.** `states.update` takes one `change`: close and reopen are REST
  `PATCH /repositories/{id}/pulls/{number}`; convert to draft, ready for
  review, archive, and unarchive are GraphQL (`convertPullRequestToDraft`,
  `markPullRequestReadyForReview`, `archivePullRequest`,
  `unarchivePullRequest`) on the PR's `node_id`, read first. GraphQL answers
  errors with a 200, so `githubGraphql` rethrows `FORBIDDEN` as a 403,
  `NOT_FOUND` as a 404, `RATE_LIMITED` as a rate limit, and anything else as a
  422. `assignees.update` assigns or unassigns one login
  (`POST`/`DELETE /repositories/{id}/issues/{number}/assignees`) and returns
  GitHub's assignees after; `assignees.clear` is Assign to nobody (`PATCH` the
  issue with no assignees) and returns them too. GitHub answers 200 even when
  it drops an assignee change, so both check its answer and read a change
  that didn't happen as refused. `assignees.list` searches the repository's assignable
  people through GraphQL `repository(owner, name).assignableUsers(query,
  first: 20)`, with the stored owner and name (GitHub follows a rename). The
  picker asks again 250 ms after the member stops typing, and only the
  latest answer lands, so a repository of any size is searchable at one
  GitHub call per pause. GitHub matches login and name. Someone assigned but
  not in the answer still shows, matched by login, so they can be removed. Every one runs through `accounts.writeAs`, which needs
  project view and the project's active link, writes with the member's token,
  and reads a 403, 404, 410, or 422 as "GitHub refused this…". Convoy checks
  no GitHub role itself.
- **Stored row.** Each state or assignee write schedules a single-PR sync, so
  the stored row (and the list) follow without waiting for the webhook,
  including for an archive, which may send none. A PR Convoy never stored (a
  search result) is stored by that sync: a write is an explicit action, like
  requesting a Guide. Stored PRs gain `assignees` (logins) from every sync;
  rows synced before this slice have none until their next sync.
- **Role.** Without an active Linked GitHub account, the state actions,
  Update branch, Merge, and Submit review stay enabled and open the connect
  popup ("Connect your GitHub account" or "Reconnect your GitHub account"):
  it explains that Convoy acts on GitHub as each member's personal account,
  and its Connect (or Reconnect) starts the link and returns to the PR.
  Assignees, Reviewers, and bulk actions are disabled with "Connect GitHub
  first" or "Reconnect GitHub first". Otherwise the UI disables an action
  with its reason from `readRepositoryPermission`: "Needs triage access" (close, reopen,
  archive, unarchive, assign), "Needs write access" (draft, ready for
  review). GitHub's role table lets triage assign, but its REST assignee
  endpoints note push access; Convoy follows the role table, and a change
  GitHub drops reads as refused. Confirm with a live triage account. An unknown role (GitHub didn't answer) leaves it enabled, and
  GitHub decides. Disabled buttons show the reason as their tooltip; disabled
  menu items show it under the label.
- **Reader.** The header has, by state: Open, a More actions menu with
  Convert to draft, Close pull request, and Archive; Draft, Ready for review
  and More actions with Close pull request and Archive; Closed, Reopen and
  More actions with Archive; Merged, More actions with Archive; Archived, only
  Unarchive. The Overview's Status (the property, and the header badge in a
  narrow pane) is a select, like a task's: it lists the current status and
  the ones GitHub can move the PR to, and picking one runs that change.
  Open goes to Draft, Closed, or Archived; Draft to Open (ready for review),
  Closed, or Archived; Closed to Open or Archived; Merged to Archived. An
  Archived PR lists its own state, which unarchives it. Merged is never a
  pick: it needs a merge. The Overview's Assignees property always shows, with an Edit
  assignees button opening the picker; GitHub's answer replaces the held
  Overview's assignees. The button waits for that answer before taking
  another edit, so an older answer never lands over a newer one. An Archived PR's comment mode button reads "This pull
  request is archived. Unarchive it to comment.", disabled, and its comments
  lose Edit and Delete.
- **List.** Stored rows have checkboxes, and the list frame's header row
  selects all loaded rows and shows "N of M selected". Changing the tab, a
  filter, or the sort clears the selection; Load more keeps it. Search hits
  have no checkboxes. With a selection the header adds Mark as (Closed for
  open, unarchived rows; Archived for unarchived rows; Unarchived for
  archived rows; an item with no matching rows is disabled), Assign, and
  Clear. The role is read once per repository in the selection, and the
  lowest one decides. Linking another account or reconnecting reads the
  roles again. Assign is the picker the reader uses: a person on every
  selected PR is checked, on some is mixed, and picking them assigns the ones
  without them, or unassigns all when every PR has them. Until a row's sync
  lands, GitHub's answer to the last write decides its checked state, so a
  quick second edit never works from the stale row. Assign to nobody clears
  every selected PR, since a row stored before assignees were synced may
  still have some. Each action writes
  one PR at a time, then toasts "Closed 3 pull requests" or "1 of 3 pull
  requests failed" with each failed PR's number and GitHub's reason. Mark as
  clears the selection afterwards; Assign keeps it.

### Merge and update branch

Slice 8 (OS-2185).

- **Settings.** `readOverview` adds the repository's allowed merge methods and
  whether it deletes merged branches, read through GraphQL on the PR's node
  (`repository { mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
  deleteBranchOnMerge }`) with the installation token. GitHub refusing that
  read leaves them unknown, and the menu offers all three. It also adds
  `mergeBlock` from REST `mergeable_state`: `blocked` (the base branch's rules,
  such as required reviews or checks, aren't met) or `behind` (the rules
  require an up-to-date branch).
- **Merge.** `merges.merge` runs through `accounts.writeAs` at the displayed
  revision's head (`sha`), so a push since the member read the PR is refused
  with "The pull request has new commits…" (GitHub's 409). A PR outside a stack
  uses `PUT /repositories/{id}/pulls/{number}/merge` with `merge_method`,
  `commit_title` when the member edited it, and `commit_message` when they
  wrote a body; otherwise GitHub writes its own defaults. A stacked PR uses `PUT …/merge-async` with `merge_method`,
  `merge_action: default`, and `sha`, which merges the open Layers below too,
  each with its default message. GitHub answers `pending` with a uuid, and the
  action polls `GET …/merge-async/{uuid}` (1 s, doubling to 10 s) for up to two
  minutes. `merged` and `enqueued` (a merge queue) succeed; `failed`, a 405,
  and `merge-async`'s 400 (a closed or draft PR) read as "GitHub could not merge this pull request." followed by GitHub's
  reason. A 409 from `merge-async` is a merge GitHub already has pending, read
  as "GitHub is already merging this pull request…", while the merge endpoint's
  409 is a moved head. Still `pending` returns as such, and the toast says the PR updates
  once GitHub is done. The client sends the Layers it expects below
  (`layersBelow`, at most 50); each, and the PR, gets a single-PR sync, so the
  Layer above shows the base branch as its base once its sync lands.
- **Deleting branches.** With Delete the branch after merging, each merged PR's
  head is deleted (`DELETE …/git/refs/heads/{ref}`) after GitHub reports
  `merged`, only when GitHub reports the PR merged and its head lives in the
  connected repository: a fork's branch is never deleted, since a branch of
  the same name here would be someone else's. A branch already gone (GitHub's
  422 "Reference does not exist") counts as deleted; any other refusal, or a
  failed PR read, keeps it, and the toast names the PRs whose branch stayed. A
  merge that is queued or still running when the action stops waiting keeps
  every branch, and the toast asks the member to delete them on GitHub once
  it lands; Convoy does not remember the request. A repository that deletes merged branches
  itself shows the box checked and disabled, and Convoy sends no delete.
- **Update branch.** `merges.updateBranch` is `PUT …/update-branch` with
  `expected_head_sha`; GitHub's 422 (a conflict or a moved head) reads as
  "GitHub could not update the branch." with its reason. The held Overview
  then drops its behind-base and reads mergeability as unknown, so Merge
  waits for Refresh after GitHub pushes the merge commit (New changes
  available).
- **UI.** The Merge status popover ends with the merge split button: the
  method menu lists only the allowed methods with a line on what each does.
  The member's pick is remembered in this browser per GitHub account
  (`convoy:github:merge-method:<githubUserId>`), as GitHub remembers it, and
  leads whenever the repository allows it; otherwise squash leads when
  allowed. The button reads "Squash and merge 2 pull
  requests" when Layers below merge with it, and a Stack row says "Merges #482
  first", or "#482 is a draft" / "#482 has conflicts" when one blocks it. Merge
  stays enabled without an active Linked GitHub account and opens the
  connect popup instead ([Role](#state-actions-and-bulk-actions)). Merge is disabled, with the reason as its tooltip, for "Needs write
  access", a draft, the stack still
  loading, conflicts, mergeability being checked, branch rules, a blocking
  Layer below, and, for Rebase and merge only, rebase conflicts; then the
  method menu stays open so another method can merge. The behind-base row (blocking when the rules require an
  up-to-date branch) carries Update branch, disabled without write access. A
  "Merging is blocked" row covers the other branch rules. The confirm popup
  (a dialog outside the popover) is titled "Squash and merge #482", or the
  button's label for a stack, with "Into main from <branch>", the warnings
  (pending reviews, failed checks, running checks, out of date), the commit
  message, a textarea whose first line is the commit title and the rest its
  body, the rebase description, or the stack's PRs bottom first. The default
  message comes from the Overview's commit subjects (OS-2603). Its body lists
  each subject once, oldest first, as `- <subject>`, without `fixup!`,
  `squash!`, and `amend!` commits or the merge commits Update branch leaves.
  A squash of one commit gets no body, only the title. When the PR has more
  commits than the Overview read (100), the body stays empty so GitHub's
  default, which lists them all, applies.
  A squash title is the PR title with the prefix of the first `feat` commit
  (else the first Conventional Commits subject) when the title has none, then
  the refs of the PR's Tasks (`referencedTasks`) it doesn't name yet in
  parentheses, then `(#482)`, e.g. `feat(worktrees): Setup scripts (OS-1116)
  (#8)`. A merge commit keeps GitHub's `Merge pull request #482 from
  <branch>` title over the same body. The title is sent only when it differs
  from GitHub's default; a cleared body leaves GitHub's. While merging, Confirm reads Merging… and Cancel and the close
  button hide; GitHub's answer closes it with a toast.

### Merge when ready

OS-3151. GitHub's auto-merge merges a PR on GitHub's servers once branch
protection is met: the required checks pass and the required approvals are
in. No agent turn and no CLI host are involved, so a host that went offline or
a thread marked Done can't hold the merge. GitHub holds the state. The PR
row stores nothing for it; a watch keeps only whether it was on at its last
read, to notice it turning off.

- **Reading it.** `readOverview` adds `autoMergeAllowed` to the merge
  settings (the repository's "Allow auto-merge", in the same GraphQL read) and
  `autoMerge`, `{ method, enabledBy }` or null, from the PR's REST
  `auto_merge`. `readMergeStatus`, the reader's re-read while checks run,
  returns `autoMerge` too, so a Cancel on GitHub shows without Refresh. A
  re-read that began before a Merge when ready or Cancel in this reader keeps
  the reader's newer state.
- **Writing it.** `merges.enableAutoMerge` and `merges.disableAutoMerge` run
  through `accounts.writeAs`. GitHub has no REST endpoint for them, only
  GraphQL: `enablePullRequestAutoMerge(pullRequestId, mergeMethod,
  expectedHeadOid)` with the displayed head, and
  `disablePullRequestAutoMerge`. Neither resyncs the stored PR, since the row
  holds no auto-merge state.
- **Refusals**, each by name from GitHub's GraphQL message:
  - The repository's "Allow auto-merge" is off: "This repository doesn't
    allow auto-merge. Turn on "Allow auto-merge" in its settings on GitHub, or
    merge the pull request once it's ready."
  - Nothing required is pending (GitHub's "clean status"): "Pull request
    #482 can be merged now: nothing it needs is pending, so GitHub won't turn
    on auto-merge. Merge it instead."
  - Mergeable, but a check that isn't required doesn't pass (GitHub's
    "unstable status"): "Pull request #482 can be merged now, but a check
    that isn't required doesn't pass, so GitHub won't turn on auto-merge.
    Look at the checks before merging it." It gets its own message because
    "can be merged" is not "every check passed".
  - Anything else GitHub refuses (a moved head, a method the repository
    doesn't allow) reads "GitHub could not change auto-merge for this pull
    request." with GitHub's reason. A 403 or 404 reads as any refused write.
- **UI.** In the Merge status popover, the merge button reads "Merge when
  ready" when the only thing in the way is the base branch's rules
  (`mergeBlock` is `blocked`), the repository allows auto-merge, and the PR is
  not in a stack. With Rebase and merge picked on a branch that can't be
  rebased, the button stays disabled for the rebase conflict and the method
  menu stays open. While auto-merge is on, the conflicts row follows its
  method, not the member's pick. It keeps the method menu, and a click turns auto-merge on
  with the picked method, without the confirm popup: GitHub writes its default
  commit message. While auto-merge is on, the popover ends with "Auto-merge on
  (squash) · alice" and Cancel in place of the merge button, and the header
  button reads "Auto-merge on". Cancel needs write access, like Merge. Both
  writes patch the held Overview with the new state, so neither reads GitHub
  again.
- **Agents.** `convoy threads watch-pr --auto-merge` turns it on with the
  watch
  ([Pull request watch](pull-request-watch.md#turning-a-watch-on-and-off)),
  and the watch reports it when it turns off.
- A stack merges through `merge-async`, which auto-merge doesn't cover. Merge
  queue stays out of scope (OS-2188).

### Reviews

Slice 9 (OS-2186).

- **Writes.** `reviews.submit` posts one review through `accounts.writeAs`:
  `POST /repositories/{id}/pulls/{number}/reviews` with `commit_id` (the
  displayed head), `event` (`APPROVE`, `REQUEST_CHANGES`, or `COMMENT`),
  `body`, and the inline `comments` (`path`, `line`, `side`, `body`; at most
  100). Bodies are trimmed as comments are, keeping the first line's
  indentation, and hold at most 65,536 characters. A comment
  review needs a body or an inline comment, Request changes needs a body, and
  an empty inline comment is refused. GitHub's answer has no inline comments,
  so the action reads the PR's 100 newest review comments and keeps this
  review's (`pull_request_review_id`). The review is posted by then, so a
  failed read returns no comments rather than an error, which would invite a
  second post; Refresh shows them. The reader appends the review and its
  comments to the held Overview and drops the reviewer from the requested
  reviewers, as GitHub does once they review, so Activity, Reviewers, and the Diff update
  without another read. A 403, 404, 410, or 422 reads as "GitHub refused
  this…" (a head that is no longer in the PR, say, or approving your own).
  `reviews.requestReviewer` requests or withdraws one person's review
  (`POST`/`DELETE …/requested_reviewers`) and returns the people GitHub has
  requested after, without teams; GitHub answering 200 without the change reads as refused,
  as for assignees. Reviews and requests change nothing stored, so they
  schedule no sync.
- **Settled threads.** `readOverview`'s GraphQL read on the PR node (the one
  that reads merge settings) adds `reviewThreads(first: 100)` with
  `isResolved`, `isOutdated`, `path`, `line`, and each thread's first comment.
  The Overview's `settledThreads` keeps the resolved or outdated ones, each
  first comment cut to 500 characters, and the Guide prompt lists the newest
  50. Generate guide waits for the Overview; one that failed to load leaves
  them out. Overview review comments gain `side` and `outdated` (GitHub's
  `line` is null).
- **Draft.** Pending inline comments and the review's body are the member's
  draft in local storage under
  `convoy:github:review-draft:<org>:<project>:<repositoryId>:<number>:<githubUserId>`,
  kept until the review is submitted, like the comment draft. Submitting
  clears only what it sent, so text typed while GitHub answers stays. The draft
  records the head its comments were left on. After Refresh to a newer head,
  those comments no longer show on the diff's lines, the popover's Pending
  comments end with "Written on 8a3e7d1, before the latest push. They post on
  that commit." and lose their jump buttons, and the review is
  submitted at that head, so GitHub keeps them on the lines they were written
  for. New review comments wait until those are submitted or discarded;
  Add single comment still works.
- **Diff.** With a Linked GitHub account that may review, each diff line has
  the gutter "+". A click comments on that line; dragging it across lines, either
  way, comments on the range, which stays highlighted while the editor reads
  "Commenting on lines 40–43". Selecting lines by their numbers (Shift-click
  extends) moves the editor to them, and unselecting closes it, so the
  highlight is always the editor's lines. The editor keeps the page's
  background rather than the selection tint. A range posts as GitHub's `start_line` and
  `start_side` with its last line, and shows under that line. The editor opens under the line with Cancel, Add single
  comment (a comment review holding just that comment, posted at once), and
  Start a review (Add review comment once one is started), which adds a
  pending comment to the draft. In the thread sidebar it also has an Add to
  chat row that quotes the lines into the thread's composer
  ([code lines](thread-selection-quote.md#code-lines)). The editor takes no edits while Add single
  comment posts, so what shows is what was sent. Pending comments show under their line with a
  Pending badge, Edit, and Delete. GitHub's inline comments that are not
  outdated show under their lines too, with the author, a link to GitHub, and
  the markdown body; outdated ones stay in Activity only. One editor is open
  at a time. The Guide tab's diffs take no comments. Replies to a thread are
  on GitHub only.
- **Review popover.** The header's Submit review button, with the pending
  count in a filled badge ("2 pending comments" as its tooltip), opens Finish
  your review, laid out as on GitHub: the review comment, the verdict (Comment,
  Approve, Request changes, each with GitHub's line on what it does), and a
  Pending comments list, folded until opened. Each row shows the file and "Line 5" or
  "Lines 40–43", opens to the comment's text, and has Go to comment, which
  closes the popover, switches to the Diff, unfolds the file, and scrolls to the
  comment. The footer has Discard review (drops the body and every pending
  comment), Cancel, and Submit review with its ⌘↵ / Ctrl↵ hint, which the
  review comment also takes; it shows a spinner until GitHub answers.
  Submit is disabled until the verdict has what it needs. The PR's author can
  only comment: Approve and Request changes are disabled with "You can't
  approve your own pull request." and "You can't request changes on your own
  pull request.". Without an active Linked GitHub account the button opens
  the connect popup, and lines take no comments. It is disabled with its
  reason as the tooltip for an Archived PR ("This
  pull request is archived"), an account with no access on GitHub, and a diff
  still loading or failed ("The changes haven't loaded yet"), since a review
  is for the revision on screen.
- **Reviewers.** The Overview's Reviewers property has a Request reviewers
  button opening the Assignees picker over GitHub's assignable people, with
  the author left out, since GitHub refuses them. A checked person has a
  pending request; picking them withdraws it, and picking anyone else
  requests them (again, after they reviewed). It needs triage access ("Needs
  triage access") and takes one edit at a time. The Overview keeps requested
  teams apart (`requestedTeams`): they show among the Reviewers but are no
  row in the picker, and cannot be requested from Convoy.

### Error messages

Defined in `apps/web/convex/integrations/github/errors.ts`; tests assert on them.

| Case | Message |
| --- | --- |
| Deployment has no App | GitHub integration is not configured on this deployment |
| Unknown or someone else's setup | This GitHub connection request is no longer valid. Start again from Integrations settings. |
| Expired setup | This GitHub connection request expired. Start again from Integrations settings. |
| Callback replayed | This GitHub connection request was already used. Start again from Integrations settings. |
| Bad OAuth code | GitHub did not authorize this connection. Start again from Integrations settings. |
| Not a GitHub admin | You need admin access to this repository on GitHub to connect it |
| App not on the repository | The Convoy GitHub App is not installed on this repository |
| More than 100 repositories | A project can connect up to 100 repositories |
| Picking before authorizing | Authorize with GitHub before choosing a repository |
| Unknown link | Repository connection not found |
| Delete now on a connected repository | Disconnect this repository before deleting its pull requests |
| Diff without access | This project has no connected repository |
| Bad repository list cursor | Invalid repository list cursor |
| GitHub down or failing | GitHub could not be reached. Try again in a moment. |
| GitHub rate limit | GitHub is limiting requests from Convoy. Try again in a few minutes. |
| Unknown PR number | GitHub has no pull request with this number in the connected repository |
| Unknown issue number, or a number that is a PR | GitHub has no issue with this number in the connected repository |
| Whole file missing at that revision | GitHub has no file at this path in this revision |
| Commit missing in the connected repository | GitHub has no commit with this SHA in the connected repository |
| PR pushed during every read | The pull request changed while loading. Refresh to load the new revision. |
| Connect state tampered with, or finished by another member | This GitHub connection request is no longer valid. Connect GitHub again. |
| Connect state older than 10 minutes | This GitHub connection request expired. Connect GitHub again. |
| GitHub account already linked by another member of the organization | This GitHub account is already linked to another member of this organization |
| Connect or Disconnect outside the caller's organizations | You are not a member of this organization |
| Comment without a Linked GitHub account | Connect GitHub first |
| Refused refresh token, 401, or revoked authorization | GitHub no longer accepts Convoy's access to your account. Reconnect GitHub and try again. |
| Another write held the refresh past its wait | Convoy is renewing your GitHub access. Try again in a moment. |
| Empty comment, empty inline comment, or a comment review with neither | Write a comment first |
| Comment over GitHub's limit | A comment can be at most 65,536 characters |
| GitHub refuses a state change, an assignee write, or a reviewer request | GitHub refused this. Your GitHub account may not have the access it needs on this repository. |
| Merge on a head that moved past the displayed one | The pull request has new commits. Refresh and review them before merging. |
| GitHub refuses or fails a merge (405, `merge-async`'s 400, or `failed`) | GitHub could not merge this pull request. (followed by GitHub's reason) |
| `merge-async` while GitHub already has a merge of the PR pending (409) | GitHub is already merging this pull request. It shows as merged here once it's done. |
| GitHub refuses Update branch (422) | GitHub could not update the branch. (followed by GitHub's reason) |
| Edit or delete of another author's comment, or one on another PR or issue | You can only edit or delete your own comments here |
| GitHub refuses a comment write or a review | GitHub refused this. Your GitHub account may not have access to the repository, or the conversation is locked. |
| Request changes without a body | Say what should change before requesting changes |
| A review with more than 100 inline comments | A review can hold at most 100 inline comments |
| Confirmed revocation (shown on the link) | GitHub access to this repository was removed |
| Submit for a deleted Guide | The guide was deleted. |
| Submit from a thread that is no Guide run, or someone else's | This thread is not writing a guide. Start one with Generate guide on the pull request's Guide tab. |
| Second submit of a ready Guide | This guide was already submitted. Use New guide to write another one. |
| Member deletes another member's Guide | Only the requester and project admins can delete a guide |
| Guide run on a PR outside the connected repositories (`cli/errors.ts`) | Guides need a pull request in a connected repository |
| Guide run after a push (`cli/errors.ts`) | The pull request has new commits. Generate the guide again. |
| `--failed` with an empty note | Say why the guide could not be written. |
| `read_pull_request_guide` with something that is no PR URL or `owner/repo#number` | Not a GitHub pull request URL |
| `read_pull_request_guide` with a `guideId` of another PR, or deleted | The guide was deleted. |
| Submit with neither steps nor a failure note | A guide needs "headSha" and "steps"; to report a failure, send a note instead. |
| Retry of someone else's Guide (`cli/errors.ts`) | Only the requester can retry a guide |
| Retry of a Guide that is not failed (`cli/errors.ts`) | Only a failed guide can be retried |
| Retry naming another PR's Guide (`cli/errors.ts`) | This guide is for another pull request |
| Retry of a deleted Guide (`cli/errors.ts`) | The guide was deleted. |
| Update guide naming a Guide that is not ready, deleted, or on another PR (`cli/errors.ts`) | A follow-up builds on a ready guide of this pull request. Open the guide tab again and pick Update guide. |

## Delivery as vertical slices

Each slice is one planned commit containing the backend, UI, configuration,
tests, and documentation it needs. Each has a clickable verification path
in the running app. This is a commit plan, not permission to commit; commits
still require an explicit user request on the current branch. The order is
the agreed priority.

1. **Connect a repository and read an open PR.** Configure a test GitHub App
   with the full permission set, build the Integrations settings page,
   authorize both admins, select one repository, import its open PR
   metadata, and mount the main PR page and a basic text-diff reader.
   Include the schema/repos/actions, signed webhook refresh, access checks,
   disconnect hiding, and obsolete-job fencing needed by this path. Extract
   reusable diff presentation within this slice. Click Connect, select a
   repo, open a PR, inspect its diff, and observe a webhook title/state
   update. Verify a viewer cannot connect and another project cannot open
   the data.
2. **Manage multiple repositories and connection lifecycle** (built,
   OS-2179; see [As built](#as-built)). Widen selection,
   list merging and filters, task/thread links, shared metadata access, sync
   progress/errors, bounded reconciliation, and 30-day retention/reconnect.
   Click through two repositories, disconnect one project, reconnect, and
   verify another connected project retains access. Exercise cleanup with a
   controlled clock in tests. Its first commit splits slice 1's
   `integrations/github.ts` (client and crypto, sync worker, public actions)
   with no behavior change, and reconciliation closes the stale-state cases
   listed under [As built](#reconciliation).
   The GitHub integration page takes the playground's layout: a Connected
   organizations heading with an Add organization "+", one card per
   organization (initial avatar, name, sync dot with "Pull requests synced ·
   N repositories", a ··· menu with Manage repositories and Disconnect
   <account>), its repositories nested inside (lock for private, a connected
   check, a ··· menu with Disconnect repository), and a "PR metadata last synced" footer. The PR page takes the
   playground's list design: a header bar with the title and Manage
   repositories, a centered list, rows with the state icon and title over a
   "repo #number · author · updated" line, the Open/Closed state tabs with
   counts, the repository filter, sort, and the empty and stale states.
   Controls whose features land later (assignees, bulk actions, Stack
   badges, live search) arrive with their slices.
3. **Complete the reader** (built, OS-2180; see [The reader](#the-reader)). Renames, binary/deleted files, whole-file
   contents, partial limits, and stable revision refresh; the Overview with
   the folded Commits card, the Conflicts card, GitHub checks, Activity (the
   task timeline's header, filter, and sort over commits, reviews, and
   comments, read-only), reviewers, and branch; the list's Conflicts mark;
   referenced Tasks and their Evidence (once task checks, OS-2222, exist); Reviewed
   marks; the read-only Merge status popover; Stacks with the stack map; and
   the Archived badge. The whole reader takes the playground's layout,
   replacing slice 1's: the PR browser pane on the left, the h-14 header
   (state icon, title, badges, Merge status, Open on GitHub), the Overview,
   Guide, and Diff tab row with the displayed revision, and a Diff tab with
   the closable file tree, a totals and reviewed-count bar, split/unified
   and wrap toggles, and files opened in their own tabs. Open
   representative PRs, push a new commit while reading, and verify the
   refresh prompt leaves the diff stable.
4. **Browse closed history and search GitHub** (built, OS-2181; see
   [Closed history and search](#closed-history-and-search)). History pages with provider
   cursors, coverage tracking, bounded imports, and transactional
   deduplication; scoped live search with reader resolution without a stored
   row. Open Closed in two sessions and verify one record per PR; search for
   an old unimported PR and open it with no metadata writes.
5. **Guides.** The launch popup and its remembered choices, the `gh` run in
   a Thread worktree, `submit_pull_request_guide` (MCP and CLI) with
   validation, the built-in prompt and the project's Guide prompt, the
   corner menu, the duplicate-run warning, failure and retry, deletion, the
   amber Outdated guide banner, Follow-up guides, and
   `read_pull_request_guide`. Guide runs carry their PR as the Attached
   pull request (5.5). Request a Guide, push a commit, and update it
   as a follow-up. Any CLI change bumps the CLI version.
   - **5.5 Attach PRs to threads** (OS-2193, built before slice 5). Message and thread Attached pull requests, the
     `pr(github):` prompt line, `attach_pull_request_to_thread` and
     `threads attach-pr`, the "+" picker and pasted URLs, Start thread from the
     PR page, the sidebar tab with the reader, the Overview's Threads property,
     and Activity's Threads source, thread composer, and Fix buttons. Attach #482 from the "+" menu, send, and see the agent read it;
     start a thread from the PR page and find it under Threads. The CLI change
     bumps the CLI version.
   - **5.6 Pull request checks.** Needs task checks (OS-2222) for the catalog
     and `threads attach --check`. The Pull requests row in Checks settings,
     the Run checks launch popup, results owned by the head revision with
     the outdated state, the card before GitHub checks, the list's status
     icons, the card's Fix, and publishing GitHub check runs. Pick a checklist, run it on
     #482, see the card and the check run on github.com, push, and see it
     outdated.
6. **Linked GitHub account and comments** (built, OS-2183; see
   [Linked GitHub accounts and comments](#linked-github-accounts-and-comments)). Connected accounts in profile
   settings and the same row on the GitHub page, user-to-server
   authorization per organization, Reconnect, access-based disabling, and
   conversation comments with edit and delete: the comment side of the
   Activity composer, and "Connect GitHub to comment..." without an
   account. Follow-ups: @mentions (6.1, built, OS-2434; see
   [Linked GitHub accounts and comments](#linked-github-accounts-and-comments)), attachments (built, OS-2172; see
   [Comment attachments](#comment-attachments)), You filters (6.2, built, OS-2435; see
   [You filters](#you-filters)), and Convoy names for linked GitHub users (6.3, OS-2436).
7. **State actions** (built, OS-2184; see
   [State actions and bulk actions](#state-actions-and-bulk-actions)). Close, reopen, draft, ready for review, assign, archive
   and unarchive, and the list's bulk actions.
8. **Merge** (built, OS-2185; see
   [Merge and update branch](#merge-and-update-branch)). Methods, the confirm popup, `merge-async` with Merging…,
   Update branch, Stack merges, and deleting the branch.
9. **Reviews** (built, OS-2186; see [Reviews](#reviews)). Inline comments,
   approve, request changes, and requesting reviewers; settled review threads
   feed the Guide prompt.
10. **Edit title, description, and labels.**
11. **Auto-merge, merge queue, and revert.**
12. **Create a PR from Convoy.**

Every slice includes its focused tests, required checks, and visual
verification. Deployment instructions ship with the connection slice and
stay current as capabilities widen. There is no final testing-only or
schema/functions/UI-only slice.

## Readiness and live verification prerequisites

The product decisions are settled enough to begin slice 1. Technical
defaults above can guide implementation; no additional product interview
is required before starting. This plan does not assert that external test
configuration has already been provisioned.

Live verification needs a GitHub App registration, backend credentials,
correct callback/webhook URLs, a GitHub-reachable webhook endpoint, and a
test repository where the connecting user is an admin. Confirm availability
without printing secrets. Missing provisioning blocks real connection
verification, not writing the implementation and tests. Do not start a new
app server in the primary checkout or change production App configuration
as part of a readiness check.

## Acceptance criteria

- A project admin with GitHub repository-admin permission can connect a
  repository. A forged callback, viewer, or repo-read-only caller cannot.
- Members can read connected PRs without a personal GitHub token. Other
  projects and tenants cannot obtain that data through list, search, reader,
  or callback paths. Installer departure does not stop installation sync.
- The real Integrations page exposes selection, progress, errors, disconnect,
  and reconnect and works on configured hosted/self-hosted deployments.
- Open PR metadata imports in bounded background jobs. New/updated/closed
  PRs converge through verified events and missed-event reconciliation.
- Duplicate deliveries, concurrent imports, stale responses, and reordered
  jobs produce one logical PR and cannot regress newer data.
- Opening closed history imports only requested pages. Two users opening
  the same page share records without marking unrelated pages complete.
- Search can find unimported PRs. Search, pagination, and opening details
  cause no PR metadata writes. The reader works without a stored row.
- Existing task/thread links open the internal reader only for authorized
  connected repositories, preserving external navigation otherwise.
- Diff/full-file reads preserve rename/binary/deletion entries, label partial
  results, and do not mix revisions. New commits do not replace a read diff
  without the user's refresh.
- Disconnect hides content and blocks pending work. Reconnect cancels the
  30-day deletion. Another project's active connection remains intact.
- Every GitHub write runs as the acting member's Linked GitHub account and
  succeeds exactly when their GitHub role allows it, whatever their Convoy
  role. A member without one can read everything and write nothing.
- A PR shows each Task whose ref is in its title, branch, or labels, only to
  members who can open that Task.
- A Guide can be requested from a chosen profile without changing thread
  defaults, is readable by every member, and is rejected on submit unless
  every changed file is owned by exactly one step. A follow-up's Unchanged
  steps match its base word for word.
- An Outdated guide on an open PR always shows the amber banner.
- GitHub-specific code stays inside its domain. PR browsing has no CLI
  runtime dependency (only Guides run through CLI threads); existing CLI diff
  behavior remains covered.

Run focused Convex tests for access, imports, ordering, history, and cleanup;
frontend tests for navigation, temporary search, and stable diff state; then
`pnpm web:lint`, `cd apps/web && npx tsc --noEmit`, and `pnpm web:test:once`.
Visually verify through the existing app server. Do not start a server in
the primary checkout. Any CLI code change also requires the mandated version
bump. Preserve unrelated working-tree changes and do not commit implicitly.

## Evidence and limits

- [GitHub PR APIs](https://docs.github.com/en/rest/pulls/pulls): repository
  pagination and current PR detail/diffs; changed-files responses cap at
  3,000 files. A PR diff request does not pin an arbitrary historical SHA.
- [Repository contents](https://docs.github.com/en/rest/repos/contents):
  separate Contents permission and file-size limits.
- [Search API](https://docs.github.com/en/rest/search/search#search-issues-and-pull-requests):
  installation-token support, separate search limits, 1,000-result cap,
  and incomplete results. Search payloads are not full PR detail records.
- [Setup URL security](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url):
  installation IDs alone do not establish connector authority.
- [GitHub App ownership](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/deciding-when-to-build-a-github-app):
  organization-installed Apps continue when their installer leaves.
- [Failed webhooks](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries):
  GitHub does not automatically retry failed deliveries; repair is necessary.
