# Landing feature pages

The landing site gets one page per feature area at `/features/<slug>`, reached
from a menu under the header's Features link. The model is Linear's product
menu: a title and a short line per area, each opening a page that sells that
area. Planning record: OS-2735.

Status: the menu and ten pages are built behind a toggle. Tasks and lists
(OS-2745), Plans and artifacts (OS-2746) and Agent threads (OS-2747) are
finished. The other seven are stubs.

## Toggle

`LANDING_FEATURE_PAGES=1` at build time turns the feature on
(`featurePagesEnabled` in `apps/landing/lib/features.ts`). Any other value
leaves the site as it was: the header keeps its plain Features link to
`/#features`, `/features/*` returns 404, and the sitemap lists no feature page.
It is a build-time variable like `LANDING_REPO_URL`, because every landing page
is prerendered. Remove the toggle once the pages are written.

## Pages

`featurePages` in `lib/features.ts` is the one list behind the menu, the
routes and the sitemap. Each page has a `slug`, a `title` and a `tagline` (the
menu's second line, with no full stop). A stub has `blocks`, the headlines of
the sections the finished page will have. A finished page has a
`description` instead: its hero sentence and its meta description, 160
characters at most.

The ten pages, in menu order: Tasks and lists, Plans and artifacts, Agent
threads, Environments, Agents and skills, Multi-agent work, Checks and
evidence, Watch Tower, Pull requests, Self-hosting. Recurring tasks and
triggers get no page until they ship.

A stub shows the title as its `h1`, the tagline, and one section per block
with placeholder text. It uses the changelog's page shell and metadata helper
(`app/changelog/entries.tsx`), so it has its own title, description, canonical
and Open Graph URL.

## Finished pages

The writing and mock rules are the feature page framework (artifact on
OS-2744). `app/features/[slug]/page.tsx` maps a slug to its content; a slug
with no content renders the stub. Content for a page lives beside the route
(`tasks-and-lists.tsx`) as a `FeaturePageContent`: the `h1`, an optional hero
crop, the sections, the details lists, a docs link, an optional link to where
a reader starts, and two neighbour slugs.

`components/feature-page` renders it. Its `index.ts` exports
`FeaturePageView` and the content type. The page reads top to bottom:

- **Hero.** The page title as a small label, the `h1`, the `description`, and
  beside them on wide screens a small crop that shows the `h1`'s promise.
- **Sections.** Each has a label, an `h2`, a body and at most one link. The
  first section carries what the reader's current tool cannot do. The section
  `kind` picks its layout:
  - `stage`: the label and `h2` left, body right, then a framed stage. The mock
    sits at its product size, offset from the top left and cropped at the right
    and bottom, with an optional caption over the faded bottom edge. The caption has
    its own solid backing, so mock text never shows through it. Optional
    caption cells follow, two across, each a small fragment above its
    caption. A fragment starts on the caption's left inset and fades out
    where the cell crops it on the right. A lone cell spans both columns, with
    its caption beside the fragment.
  - `cells`: the same head, then caption cells with no stage. For a subject
    that needs several small proofs and no large one.
    Three cells are numbered steps, so no step sits alone in a two-column
    row. From 1024px they sit at 3 : 3 : 5, so the last step can hold a
    composer. The mocks sit bottom-aligned on one stage line, as tall as the
    tallest mock, so the captions start on one line too. A small numbered
    circle sits above each caption, and a thin rule in the border colour runs
    through the circles and on to the last cell's right inset. Below 1024px
    the steps stack, with their circles and no rule. Step titles carry no number; the circle does.
  - `tabs`: the same head, then tabs in a 320px column beside a 520px frame
    that shows the selected tab's mock at 80%, so three Board columns fit. All
    panels are in the HTML; the first is shown before scripts run. Arrow keys
    move between tabs.
  - `split`: the copy in a 320px column beside the mock, `side` left or right.
    An optional `aside` sits under the body in that column. From 1024px it
    fills the rest of the column edge to edge, down to the section's bottom
    rule.
- **Details.** Plain lists under a label, for facts the sections leave out.
- **Close.** The docs link with the start link under it, the GitHub button,
  and the two neighbour pages with their title and tagline.

Hero, stage and caption-cell mocks are `aria-hidden` and `inert`. Tab and
split mocks stay interactive. Bodies and captions write keys between
backticks, and the page draws them as keycaps. A backticked run that starts
with a lowercase letter or `#` is a command and draws as code, as do all
details items. The modifier key is written `Ctrl/⌘`, so it reads on Windows,
Linux and a Mac.

On a phone the page never scrolls sideways, and a mock stays at full size.
What narrows is the layout, as in the product, so the part a caption is about
stays in frame and readable:

- A stage mock is as wide as the stage. `ProjectOrganizationPreview` takes
  `compact` for this: below 650px its Table follows the product's compact
  layout (`task-table-compact-headers.md`), with icon-width metadata columns,
  no header row and the status as its icon alone. It also hides Priority, a
  column a project can hide, and the refs, to leave room for titles, and
  collapses "No section" so the sections a caption names sit above the fade.
- A caption-cell or hero crop is 520px wide and narrows with its cell. Below
  400px its rows draw the status as its icon alone, and rows that also carry
  Runs and Assignee drop the ref.
- A tab mock shows one Board column at full size. From 640px up it draws at
  80%, so three columns fit the panel.

### Tasks and lists

Seven sections, agents first, keyboard last. OS-2756 reworked the copy against the
`landing-page-content-review` skill: headings name the payoff, and settings
click-paths and fallback rules stay in the docs.

1. **Agents** (stage): "Keep agent work organized". The hero already says
   an agent runs the task, so this section sells the payoff: what an agent
   needs is on the task, and so are the threads that ran on it. It doesn't
   list what the agent reads; that is mechanism. The stage is "Start agent
   thread" open over the Table with the task, the agent and its first message
   filled in, with no caption: walking through the composer is workflow, not
   a benefit. Cells: the Runs popover, sold as seeing which tasks need you,
   and a comment command an agent ran above the comment it left, signed
   "Implementer for Alex Morgan" and sold as knowing who did what. The task's Links row with its pull request
   sits below a divider, because another command adds the link.
2. **Ownership** (split): "Agents do the work, people own it", with
   the task assignment preview already delegated, so the Assignee field reads
   agent then owner. The body splits the roles: the agent does the work, a
   teammate stays the owner, and the team tracks who is responsible.
3. **Lists** (stage): the project sidebar with its Lists beside Milestone 2's
   Table (`crops.ListsSidebar`, reusing the hero's `WorkspaceNavigation`). The
   crop starts at Projects so every List sits above the fade, and a phone shows
   the sidebar alone. The body sells a clean plan: new requests land in Inbox
   and work that can wait goes to Backlog, so a milestone's List holds only its
   own work. No caption. Cell: the row menu's Move to backlog on an In Review
   task. Lists and sections were one section until OS-2756 review found its
   single Milestone 1 Table could not show Lists.
4. **Sections** (stage): "Plan a milestone by area", the Table with Milestone
   1's sections and an expanded parent whose subtask has its own agent.
   Sections are for people planning, so the body sells planning each area and
   seeing what's left, not agents. The stage caption names only what the crop
   shows above its fade: the Reviewer subtask under Planner's parent.
   Dashboard sits below the fade on a desktop, so no caption names it. An "Add
   section..." cell was cut as obvious.
5. **Views** (tabs): the Board by assignee, opened at Implementer with the
   column before it peeking in, and the Board by owner, opened at the current
   user, where a delegated task stays under its owner. The Table shows once,
   in the Sections stage. The tab mocks do not drag cards, so the copy asks for
   no drag, and the body names no Board rows, which no mock shows.
6. **CLI and MCP** (split, mock right): a `convoy` shell session that creates
   a List and a task, moves two Backlog tasks into the List and adds a plan
   artifact, each command above the output it prints. The body says agents run the same
   commands from their threads and get them as MCP tools without a shell. View
   settings such as grouping stay out, since they are UI preferences. The
   other sections name no commands, so the CLI story lives here. The session
   passes no `--label`, since the page's label names are also section names,
   and moves tasks with no section, since a section belongs to one List.
7. **Keyboard** (cells): a subtask title in edit mode, and Find task with a
   ref typed. The body says what the shortcuts buy, and the keys themselves
   sit in a Shortcuts row in Details.

Body copy reads as a person talking to the reader: "you" and plain verbs,
what the reader gets before how it works, and no inventories of fields or
commands in a sentence.

Details hold short, parallel items only, with no sentences among them.

The hero crop is three delegated rows with their Runs. The mocks reuse
`ProjectOrganizationPreview`, which takes `sections`, `groupBy`, `startAt` and
`compact` for this page, and crops in `project-organization/fragments.tsx`,
exported as `crops`. Each crop names its `apps/web` source. The crops also show
on `/playground/project-organization`.

Copy follows the product where a draft did not:

- `C` adds a task at the top of the List, and `N` opens the new task dialog.
- `Space` toggles the selected task between Done and To Do.
- The Runs column draws a task's latest threads as runtime icons with their
  state: Queued, Working (a spinner), Waiting, Done or Failed. It shows no
  words, stacks two and counts the rest, and its popover opens the viewer's
  own threads.
- The Board by status has fixed columns that merge statuses, so the page
  does not describe it as a column per status. It shows the Board by owner
  instead, which other trackers lack.
- Delegating keeps the task's owner, and a task can have no owner at all, so
  the page says a teammate answers for the task, not "a person on every
  task". Agent columns come before people on the Board by assignee.
- Picking an agent delegates the task. It opens the composer only when that
  agent's "Enable automation" is ticked, and the thread starts when the
  composer is sent, so the page never says picking opens it.
- The Runs badge's runtime icon does not spin. A working thread swaps the
  corner dot for a spinner (`agent-thread-work-status.tsx`).
- An owner can be cleared while the agent stays, so the Ownership body
  claims nothing about every task.
- The agent gets the task's ref in its first message and reads the task
  (description, artifacts, files, checks) through `convoy tasks get` or MCP
  `get_task`.
- The hero sentence says agents pick up a task when it is handed over. That
  takes the agent's automation and the user's "Start automatically" choice
  (agent-automation.md → Auto-Submit), which "set up agents" covers.
- The status filter offers Active, Done and Canceled, not each status. "My
  tasks" matches the owner, so it includes tasks delegated to an agent.
- Boards show top-level tasks only, so the Views copy claims nothing about
  subtasks.
- On a phone the product draws a List as cards of top-level tasks
  (`mobile-task-list.md`). The page keeps a narrow Table there, because cards
  cannot show the subtask the Sections caption is about.
- `convoy tasks get` and `convoy tasks comments add` take a ref.
  `convoy tasks update` takes a document ID, so the page shows no
  `update NS-142` command.
- The single-key field shortcuts open a picker. They do not set a value.
- Tasks can be grouped by priority, type and label but not filtered by them.
- The row menu has "Move to backlog" and a "Move to" submenu; there is no
  "Move to List" item.
- A task has one Label; Tags are a separate field.
- "Sprint" is not product vocabulary, and the mocks show Milestone Lists, so
  the Sections heading says milestone.
- MCP has no file upload, so the CLI section names attachments for neither.

### Plans and artifacts

The page follows one artifact's life: what an artifact is, how one gets onto the
task, commenting on it, sending the comments to an agent, then the CLI that lets
an agent do all of it. The `h1` sells keeping documents where agents find them;
the review loop is a section, not the headline.

1. **Artifacts** (tabs): "Keep plans and reports on the task". Two tabs,
   Markdown and HTML, each opening `TaskArtifactsPreview` with `compact`. The
   tabs name formats, not document kinds: a plan or a handoff note is whatever
   the team writes, not a Convoy feature.
2. **Adding artifacts** (cells): "Add an artifact from the task or the
   terminal". NS-142's task details with `rollout-checklist.md` dragged over
   them, in AttachmentDropZone's glow and "Drop files to attach" label
   (`crops.ResourcesDrop`), and the agent's `convoy tasks artifacts create`
   (`crops.SaveCommand`).
3. **Comments** (stage): "Comment on any passage". Maya Chen selects the
   statuses line, the floating Comment button under it, while the rail holds
   three open threads: Alex Morgan's with Priya Shah's reply, Priya's and Sam
   Rivera's, each highlighted in the plan (`crops.CommentStage`). On a phone the stage shows
   the document, without its intro line, so the selection sits above the fade.
4. **Agent threads** (stage): "Send your comments to an agent". All four
   comments open and "Send open comments to a thread" open under the Send
   button on Task threads (`crops.SendStage`). The menu covers the top of the
   rail, as in the product; the section above already showed the comments. The
   caption says you pick the thread; the product does not route by itself.
5. **CLI and MCP** (split, mock left): "Agents can do everything you can".
   `convoy tasks artifacts --help` and its `comments --help`, trimmed to
   command names and descriptions (`crops.CliCommands`). The section sells CLI
   first: every action on the page has a command.

The seeded message's IDs and line numbers and the Detached group are left out:
they are how the handoff works, not why a reader wants it. Moving an artifact,
Mermaid and the full page view are Details rows. Details list only what could
have been otherwise, so not "comments move with it".

The crops live in `product-preview/artifact-review/fragments.tsx`, exported as
`crops`, and reuse the task-artifacts header, toolbar and plan. Implementer
wrote the plan in a Claude Code thread ("Plan retry handling") and is
implementing it in a Codex thread, matching NS-142's two runs on the Tasks and
lists page.

The Send menu's end lines up with the rail's edge, not with the Send button as
in the product. Aligned with the button, slivers of the comment it covers
showed past it.

Copy follows the product where a draft did not:

- Comments are on Markdown artifacts only. HTML artifacts have no comments
  toggle, so the HTML tab says nothing about comments.
- Send seeds the composer and the user sends the message. The page never says
  the agent starts by itself.
- The seeded message asks the agent to resolve the comments it addressed, so
  the page says it resolves those, not every comment.
- Files reach Resources through the attach/drop flow; there is no separate
  upload control. The + button creates a blank Markdown document.
- Comment times read "12m ago", as `formatRelativeTime` writes them.

### Agent threads

Eight sections: overview, how to start and use a thread, what keeps it going,
how to branch it, how to share it, then the CLI. One story runs through it:
NS-142's "Implement retries" thread on Codex, started in a new worktree,
`retry-backoff`. The step 3 composer's message is that thread's first
message in the stages, and NS-142 comes from `product-preview/fixtures.ts`.
Every composer bar of that thread reads "Worktree" and `retry-backoff`, as a
worktree thread's bar does. Crops live in
`product-preview/agent-threads/fragments.tsx`, exported as `crops`, and show
on `/playground/agent-threads`.

1. **Threads** (stage): "See every command and every diff". The thread
   after a run: the first message, "Worked for 2m 14s" expanded to three
   shell calls, the reply and its Changes card. A shell call is titled by its
   command, as `terminal-tool-part.tsx` does; a running one shows the spinner
   in place of its icon. On a phone the stage scrolls past the message and the
   prose, so the Changes card clears the fade. No caption. The hero crop is
   the same thread on a phone mid-run, so the phone claim is shown once,
   there.
2. **Runtimes** (split, mock right): under the body, the homepage logo wall
   (`CliLogoGrid stacked` from `components/cli-logos.tsx`) stacks the five
   CLIs in one column, decorative and static. From 1024px it fills the copy
   column under the body edge to edge, its five rows share the height and
   the section's bottom rule closes the last one. The mock
   is one picker filling its frame, Codex selected: the runtime list, its
   Reasoning and Model submenu, and the composer under them. Tabs per runtime
   showed the same picker five times, and a CLI list inside the mock repeated
   the picker's own runtime list. Runtime limits (steering, approvals, forks)
   are said where they apply, in sections 4 and 6. Below `lg` the wall is two
   bordered columns of 48px cells with the fifth spanning the row, above the
   picker; on a phone
   both menus narrow to sit side by side, the submenu keeps its Model list,
   and the mode pill keeps its icon only so the model pill keeps its name.
3. **Getting started** (three steps): `convoy connect` trimmed to the
   agent version, "Agent registered" and a two-CLI `[CLIs]` line, filling its
   cell's width. In a narrow step the CLI list breaks between CLIs, under the
   first one, and never inside a name. Then the "Start in" menu with New
   worktree highlighted, at its own width on the cell's left edge; bottom
   alignment suits it, since it opens upward from its "Work locally" chip.
   Then the task's Activity composer with NS-142 attached, whose height sets
   the stage line. At 1440 the composer toolbar keeps Local Dev, From main
   and Workflow; at 1024 From main and Workflow show their icons only.
   Install and sign-in steps are the start link's.
4. **Steering** (stage plus two cells): the next run streaming with one
   queued message and its Steer button. The input is empty while the run
   streams, so the composer shows Stop, not Send. The stage is 500px and
   marks itself `data-fit`: its frame ends under the composer, the stage
   ends 56px below it, and there is no fade. Cells: Claude Code's "Claude
   wants to use Bash" card (Allow, Always allow, Deny) and the Changes card
   with a row's Mention and Revert actions.
5. **Usage limits** (split, mock left): "Keep threads moving while you're
   away". The queue strip after a run stopped: Convoy's "Continue where you
   stopped." row with the time and the `TimerReset` "Usage limit" label,
   then a wake-up an agent scheduled, each with Send now and Delete
   (`scheduled-message-row.tsx`). The mock fills its column, as in the
   other splits. The body leads with the continuation, says
   it is opt-in without the settings path, and gives scheduling one sentence.
   On a phone a row shows its icon, text and icon buttons, and the
   usage-limit row swaps its icon for `TimerReset`, as the product does.
6. **Fork and handoff** (cells): left, a plan reply's menu with Handoff
   from here open on its submenu (In a new thread, In a new tab), captioned
   "Plan in Claude Code, build in Codex". The submenu lists no runtimes; you
   pick the CLI and model in the seeded new-thread composer, so the caption
   says so. Right, a forked thread: the copied reply, the "Forked from
   Implement retries" separator (`ThreadForkDivider`), then the fork's own
   message and reply, captioned with fork's same-session memory. The body
   leads with handoff to match. The section links to Multi-agent work.
7. **Sharing** (stage plus two cells): "Let your team watch the run live".
   A teammate's view of the thread, streaming, with the Read-only badge and
   no composer; it is a 500px `data-fit` stage like section 4. Cells: the
   owner's thread actions menu with Share with project team, and a group's
   tab strip. The strip is one line per tab in the 56px header row (task ref,
   then title, the selected tab underlined), as `thread-sidebar-tabs.tsx`
   draws it; on a phone the third tab goes, as if moved to the overflow menu.
8. **CLI and MCP** (split, mock right): `convoy threads --help`, its
   descriptions wrapping under their column. `scheduled` and `watch-pr` come
   with `unschedule` and `unwatch-pr`; the guide commands are left out. On a
   phone it lists the command names only, in two columns.

The former Use cases section is gone. Its handoff card became section 6's
second cell, its share card section 7, and its group card section 7's
second cell. Its worktree card repeated step 2.

Copy follows the product where the outline did not:

- Steer, fork, handoff, share and approvals have no `convoy` command, so the
  CLI section claims starting, messaging and reading threads, not "every
  action on the page".
- Sharing is with project teammates and read-only; there is no public link.
  "Anyone on the project can open it" is the share toast's own wording.
- Fork needs Claude Code or Codex; handoff works between any runtimes.
- Usage-limit continuation covers Claude Code and Codex on a subscription,
  and is off until the user turns on "Continue after a usage limit"
  (`scheduled-thread-messages.md`).
- Approval prompts need a mode that asks (Ask to approve) and a runtime other
  than Cursor. Codex loses steering and approvals under `--codex-exec`, which
  the page leaves to the docs.
- A finished tool group reads "Worked for …"; "N tool calls" is the fallback.
- The `[CLIs]` versions in the connect crop are example data, but each one
  passes Convoy's minimums (Codex forks need 0.156.1).
- Details keeps four rows; Sharing gave way to Scheduling, since sharing has
  its own section.

## Menu

`components/features-menu.tsx` replaces the Features link when the toggle is
on. The panel hangs below the header across the page's 1200px column, five
columns of two cells. The columns read plan, run, scale up, verify, ship, and
the list runs down each column.

- Hovering Features with a mouse opens the panel. Clicking Features still goes
  to the feature index on the homepage, and closes the panel.
- The panel stays open while the cursor is on Features, on the panel, or
  inside the triangle between the cursor's last position on Features and the
  panel's two top corners. A diagonal move to a far cell stays inside that
  triangle. Outside it, the panel closes after 150 ms unless the cursor comes
  back.
- Focusing Features opens the panel and Tab walks its links. It closes when
  focus leaves, and a mouse move does not close it while keyboard focus is
  inside. Escape closes it.
- Choosing a page closes it.
- The closed panel stays in the HTML, hidden, so crawlers find the links.

Below 768px the hover menu is gone. The header's phone menu
([landing-hero.md](landing-hero.md)) lists the ten page titles in two columns
under its Features link, without taglines. Touch devices wider than that go to
the feature index on tap.

## Verification

`app/seo.test.mjs` follows the build it reads. With the toggle off it checks
that no feature page was prerendered or listed and that the header has no
menu. With it on it checks each page's canonical, title, description, single
`h1` and sitemap entry.

`components/feature-page/feature-page.test.mjs` needs the same build. For
Plans and artifacts it checks one `h1`, four decorative mocks, the section
order (artifacts, adding, comments, sending, CLI), no handoff note, Detached
group or seeded message, the Markdown and HTML tabs with a dark HTML page and
no comments toggle, the drop state, three commenters in the rail, the Comment
button, a Send menu under the Send button, no "Comments move with it", the CLI
command list, the close links, and, at 390px, no sideways
scroll, a task thread above the stage caption, the Comment button and the open
artifact in the tab frame. It
checks the Tasks and lists page: one `h1`, no images, decorative mocks with no
buttons, the agent sections first, the project sidebar in the Lists stage, the
CLI section after Views, the tabs and
their Board columns, the docs and neighbour links, and no sideways scroll at
390px. `project-organization-preview.test.mjs` checks
section grouping and the Board columns per grouping.

For Agent threads it checks one `h1`, thirteen decorative mocks, the eight
section titles in order, no tab list, the CLI logo wall under the Runtimes body
(static, decorative, filling the copy column at 1440 with even rows, and
compact above the picker at 390),
a head with no step in it, the three steps in order with markers 1 to 3 and
a rule joining them, cells at 3 : 3 : 5, every mock on one bottom line and
the captions on one line, the terminal spanning its cell and fitting it at
1440 and 1024 (the CLI list breaking only between CLIs), the composer
toolbar keeping Local Dev, From main and Workflow at 1440, markers and no
rule at 390, the queue mock filling its column, Steer and Stop (not Send) in the steering stage, which ends
within 64px of its frame, the usage-limit and scheduled rows, Handoff from
here open in the left cell, the "Forked from" thread in the right one and
each caption under its mock, the Multi-agent work link,
Read-only and Share with project team, one-line group tabs, the CLI commands
with `unschedule` and `unwatch-pr`, no "Run command" label, the stage's shell
calls and `retry-backoff` worktree, the close links, and at 390px no sideways
scroll, Steer in frame, New worktree visible, the picker's runtime and model
lists in frame, and CLI command names without descriptions.

`components/features-menu.test.mjs` needs a build with the toggle on and skips
otherwise. It drives the built site in Chromium: a pause on the diagonal to
the first and last column keeps the menu open, a sideways move to Changelog
closes it, and it covers Escape, keyboard focus and choosing a page.
