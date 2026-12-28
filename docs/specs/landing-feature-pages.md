# Landing feature pages

The landing site gets one page per feature area at `/features/<slug>`, reached
from a menu under the header's Features link. The model is Linear's product
menu: a title and a short line per area, each opening a page that sells that
area. Planning record: OS-2735.

Status: the menu and nine pages are live in every build. Tasks and lists
(OS-2745), Plans and artifacts (OS-2746), Agent threads (OS-2747),
Environments (OS-2748) and Agents and skills (OS-2749) are finished.
Multi-agent work (OS-2750), Checks and evidence (OS-2751), Watch Tower
(OS-2752) and Pull requests (OS-2753) are built and in review. The
`LANDING_FEATURE_PAGES` build toggle and the stub renderer are gone.

## Pages

`featurePages` in `lib/features.ts` is the one list behind the menu, the
routes and the sitemap. Each page has a `slug`, a `title` and a `tagline` (the
menu's second line, with no full stop). In the 1200px menu every tagline
wraps to exactly two lines, the second more than a word or two; the menu test
checks the line count. Each page also has a `description`: its hero sentence
and its meta description, 160 characters at most.

The nine pages, in menu order: Tasks and lists, Plans and artifacts, Agent
threads, Multi-agent work, Agents and skills, Environments, Watch Tower,
Checks and evidence, Pull requests. The menu shows them three to a row, so
each row is a stage: start the work, scale the agents, review and ship.
Self-hosting has no page; the homepage
section covers it. Recurring tasks and triggers get no page until they ship.

In the desktop menu each item has a 26px icon on its left, beside both the
title and the tagline: a Reicon (reicon.dev, MIT) outline SVG saved as
`public/images/features/<slug>.svg`, drawn in `currentColor` and set to the
tagline grey. The menu draws each one inline, as
`<svg><use href="<slug>.svg#icon">`, whose content sits in a `<g id="icon">`.
Drawn as an `<img>`, the icon could stay a blurry bitmap in the fading,
backdrop-blurred panel until the page was zoomed. The grid's cells start at
fractional pixels (three columns share 1198px, and a tagline line is 18.85px),
which also blurs an icon, so each time the menu opens, and on resize, the menu
moves each icon onto a whole device pixel with a `translate`. Reicon has no
pull request icon, so Pull requests uses `hierarchy`, a branch. Hovering or
focusing an item fades its icon, over 200ms, to that page's own `color` from
`featurePages`: nine distinct hues that start from the hero's word colors,
blue `#09a7de` (Tasks and lists) and orange `#f5a524` (Plans and artifacts).
The mobile menu has no icons.

## Finished pages

The writing and mock rules are the feature page framework (artifact on
OS-2744). `app/features/[slug]/page.tsx` maps a slug to its content and uses
the changelog's page shell and metadata helper (`app/changelog/entries.tsx`),
so each page has its own title, description, canonical, Open Graph URL and the
homepage's share card. Content for a page lives beside the route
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
    its own solid backing, so mock text never shows through it. Under a
    `data-fit` mock the stage grows and the caption sits below the mock. A
    `data-end` mock keeps its right edge 24px inside the stage, so a stage
    narrower than the mock crops its left side instead. A `data-shrink` mock
    narrows with a stage under 1168px, its right edge 32px inside, instead of
    being cropped. Optional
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
    `plain` is for three parallel facts that are not steps: no circles or
    rule. From 1280px they sit in equal columns on one bottom line, and a
    fixed-width fragment narrows to its column. From
    768px to 1279px each cell is a row, its mock at 3 : 2 beside its caption,
    because a third of 1024px is too narrow for a composer. Below 768px they
    stack.
  - `diagram`: the same head, then a drawn diagram across the section, then
    a caption beside one mock at 2 : 3 from 1024px, stacked below. The
    diagram is not product UI and is
    the one exception to "mocks are product UI", for a page owner who asks
    for one. Its text stays in the accessibility tree. With `cells` in
    place of the caption and mock, caption cells follow the diagram as they
    follow a stage. With `captions`, two captions sit side by side under it
    with no mock, for practices the diagram itself shows.
  - `tabs`: the same head, then tabs in a 320px column beside a 520px frame
    that shows the selected tab's mock at 80%, so three Board columns fit. All
    panels are in the HTML; the first is shown before scripts run. Arrow keys
    move between tabs.
  - `split`: the copy in a 320px column beside the mock, `side` left or right.
    An optional `aside` sits under the body in that column. From 1024px it
    fills the rest of the column edge to edge, down to the section's bottom
    rule. `wide` is for a mock too wide for 1024px beside the copy: the copy
    sits left of it only from 1280px, and above it below that. The mock runs
    to the section's right edge. An optional `caption` sits under the link, after
    a rule, for a practice that belongs beside the mock. Two captions stack,
    each after its own rule. From 1280px they drop to the foot of the copy
    column.
- **Details.** Plain lists under a label, for facts the sections leave out.
- **Close.** The docs link with the start link under it, the GitHub button,
  and the two neighbour pages with their title and tagline.

Hero, stage and caption-cell mocks are `aria-hidden` and `inert`. Tab and
split mocks stay interactive. Bodies and captions write keys between
backticks, and the page draws them as keycaps. A backticked run that starts
with a lowercase letter, `#`, or `/` and a letter (`/compact`) is a command
and draws as code, as do all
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
   sidebar keeps its logo row and project switcher and leaves out Developer, as in a project with no
   repository, so every List reads before the fade takes over. A phone shows the
   sidebar alone, without the logo row, as the app's phone menu does. The body sells a clean plan: new requests land in Inbox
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

Nine sections: overview, how to start and use a thread, how to mark up a
screenshot, what keeps it going, how to branch it and put an attempt away,
how to share it, then the CLI. One story runs through it:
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
   (`CliLogoGrid stacked` from `components/cli-logos.tsx`) stacks the six
   CLIs in one column, decorative and static. From 1024px it fills the copy
   column under the body edge to edge, its six rows share the height and
   the section's bottom rule closes the last one. The mock
   is one picker filling its frame, Codex selected: a first message and
   reply, the composer, and the runtime list with its Reasoning and Model
   submenu open up from the model pill, as Radix anchors them. A started
   thread can't switch CLI in the app; the mock shows both anyway, so the
   section has a thread and the runtime choice in one frame. Tabs per runtime
   showed the same picker five times, and a CLI list inside the mock repeated
   the picker's own runtime list. Runtime limits (steering, approvals, forks)
   are said where they apply, in sections 4 and 7. Below `lg` the wall is two
   bordered columns of 48px cells, above the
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
5. **Annotations** (stage plus two cells): "Mark up the agent's screenshot"
   ([cli-thread-image-annotations.md](cli-thread-image-annotations.md)). The
   stage is the annotator in edit mode on the agent's screenshot of the
   NS-142 deliveries page, drawn as an SVG: two numbered notes, an arrow,
   note 1's comment box open, and the toolbar (Select, Note, Arrow, Draw,
   Undo, Delete, Cancel, Add to message). It is a `data-fit` stage on the
   annotator's black overlay. Cells: the text block Claude Code reads before
   the image, and the sent message with the image and its numbered notes.
   The body names the crops for long pages, which the stage doesn't show.
6. **Usage limits** (split, mock left): "Keep threads moving while you're
   away". The queue strip after a run stopped: Convoy's "Continue where you
   stopped." row with the time and the `TimerReset` "Usage limit" label,
   then a wake-up an agent scheduled, each with Send now and Delete
   (`scheduled-message-row.tsx`). That row is why Multi-agent work's "Check
   back later" cell did not move here: this mock already shows an agent's
   scheduled message. The mock fills its column, as in the
   other splits. The body leads with the continuation, says
   it is opt-in without the settings path, and gives scheduling one sentence.
   On a phone a row shows its icon, text and icon buttons, and the
   usage-limit row swaps its icon for `TimerReset`, as the product does.
7. **Fork and handoff** (cells): left, a plan reply's menu with Handoff
   from here open on its submenu (In a new thread, In a new tab), captioned
   "Plan in Claude Code, build in Codex". The submenu lists no runtimes; you
   pick the CLI and model in the seeded new-thread composer, so the caption
   says so. Right, a forked thread: the copied reply, the "Forked from
   Implement retries" separator (`ThreadForkDivider`), then the fork's own
   message and reply, captioned with fork's same-session memory. Third, the
   attempt you drop: back on Implement retries, with the fork marked done,
   so its tab has left the strip. The Done button (`CircleCheckBig`) sits
   after the ⋯ thread actions, and `DoneThreadMenu` lists the fork with its
   NS-142 ref and its title, "Forked from: Implement retries", struck
   through (`thread-groups.md`, Tab strip details; `cli-thread-fork.md`, In a
   new tab). The three cells are `plain`: parallel facts, not steps. The cell
   came from Multi-agent work's review loop, rewritten for one reader
   instead of a coordinator. The body leads with handoff to match. The
   section links to Multi-agent work.
8. **Sharing** (stage plus two cells): "Let your team watch the run live".
   A teammate's view of the thread, streaming, with the Read-only badge and
   no composer; it is a 500px `data-fit` stage like section 4. Cells: the
   owner's thread actions menu with Share with project team, and a group's
   tab strip. The strip is one line per tab in the 56px header row (task ref,
   then title, the selected tab underlined), as `thread-sidebar-tabs.tsx`
   draws it; on a phone the third tab goes, as if moved to the overflow menu.
9. **CLI and MCP** (split, mock right): `convoy threads --help`, its
   descriptions wrapping under their column. `scheduled` and `watch-pr` come
   with `unschedule` and `unwatch-pr`; the guide commands are left out. On a
   phone it lists the command names only, in two columns.

The former Use cases section is gone. Its handoff card became section 7's
second cell, its share card section 8, and its group card section 8's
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

### Environments

Nine sections. The page sells at the top and turns into a guide, with no
visible part dividers: two overview sections, three steps, the checkouts
sidebar, the changes view, the modes, use cases, Team environments and the
CLI. One story runs through it: Maya Chen's
Northstar project (alias NS) set up on a Linux dev box `dev-box` (profile key
`ns`) and on the box's managed Docker container `sandbox`, but not yet on her
MacBook Pro (hostname `maya-mbp`) or the offline `ci-vm`. A profile is one
user, project and key, so the second machine in the project gets the
org-prefixed key `northstar-ns` (`setupRequests.ts`). The laptop also runs the
`review` container, and its TUI reaches the dev box over SSH. NS-142 and its
"Implement retries" thread come from the Agent threads page. Crops live in
`product-preview/environments/fragments.tsx`, exported as `crops` beside the
homepage's `EnvironmentsPreview`, and show on `/playground/environments`.
`PreviewComposer` takes `directory`, the working-directory pill's name and
folder. As in the product, the folder shows only in a composer bar 1024px or
wider, and a selected New worktree is blue (`text-info`).

Split mocks are not wrapped by the layout, which also hosts interactive
previews, so `DirectoryStage`, `SetupDialog`, `ModeForm` and `TeamDiagram`
carry `aria-hidden` and `inert` on their own roots, and the popup title is not
a heading.

The hero crop is Settings → Environments with four machines, its own heading
and description ("Machines you enrolled. Each runs your threads in every
organization."), a row per machine with mode, hostname when it differs from
the name, presence and set-up count: `maya-mbp` for the laptop,
`dev-box/sandbox` for the container as `enroll --env` registers it, and "Last
seen 2 days ago" (`formatDistanceToNow` says "about" for hours).

1. **Environments** (split, `wide`, copy left): "Choose where each agent
   runs". The page owner asked for the copy beside the mock, as the framed
   stage left dead space right of the hover card, so this first section is a
   split, not the framework's stage. The mock draws its own frame, open on the right.
   The body defines an environment and a thread. A new thread's composer sits
   at the frame's bottom, running off the right edge, with the
   working-directory menu open up from its pill, 4px above it and aligned to
   the pill's start. The thread above is empty: the page owner found message
   text behind the menu too noisy. The menu lists dev-box (`ns`, `~/convoy/ns`) and
   sandbox (`northstar-ns`, `/workspace/northstar-ns`, the container's
   launcher root), then the laptop and ci-vm in the not-set-up group with Set
   up. Beside the menu is the profile hover card for dev-box, as the pointer
   rests on its heading. Under 700px of frame the card is hidden: a phone has
   no hover, and the card would not fit beside the menu. The stage is 520px
   tall, enough for the menu above the composer. No caption: the menu
   and card already show mode and online state.
2. **First use** (split, copy right, so it doesn't repeat section 1's side): "Enroll once, use it in every project".
   The body keeps the promise, nothing to install per project. The "Set up
   Northstar on dev-box" popup with Clone from URL, the URL typed, and the
   shared default folder `~/convoy/ns`.
3. **Getting started** (three steps): "Put a machine to work".
   `convoy environment enroll` trimmed to the browser line and "Environment
   dev-box enrolled…", without the Convex URL prompt, as Agent threads shows a
   bare `convoy connect`. Then the result of setting up: dev-box's group in
   the menu with its folder, which is what step 2's caption promises. Then the
   Activity composer on dev-box, drawn 560px wide so its bar names New
   worktree, cropped and faded by the cell.
4. **Checkouts** (split, copy left): "See what every machine is working on".
   The page owner works across several remote machines and asked the page to
   sell browsing them. The mock is the threads sidebar's Connected CLIs
   section (`worktree-list.tsx`): dev-box expanded to its `ns` checkout and
   three worktrees in branch order (dedupe-keys, filter-urls, retry-backoff),
   then sandbox collapsed. retry-backoff is open and hovered, with its trash
   button and the checkout hover card: repository `northstar/ns`, the path
   `/home/maya/convoy/ns-worktrees/retry-backoff`, the last commit, and the
   footer's "Worktree of ns" and date. The sidebar is 320px, so the card fits
   beside it in a 1024px split. Under 652px of mock the card is
   hidden, as a phone has no hover.
5. **Changes** (stage plus one cell): "Review a remote branch from your
   browser". The stage is retry-backoff's changes view
   (`worktree-changes-view.tsx`): branch header with Refresh, the Changes |
   History tabs, path, file count and Revert all, the Uncommitted | vs main
   switch with Uncommitted pressed, the two files from Pull requests' NS-142
   diff, and the Files tree. The mock is `data-shrink`; under 700px it hides
   the path and the file tree, as the product does on a phone. The cell is
   History in one pane (two-line rows with the graph column, as a 520px pane
   draws it) on All, so main's lane and the branch's lane meet at the fork,
   with HEAD's filled node on "fix: cap retries at five attempts". Revert,
   Open file and Download are in Details, not drawn as actions.
6. **Modes** (split, copy right): "Keep each project in its own sandbox". The
   body sells isolated mode against shared and is where sandboxing lives.
   The mock is the TUI's "Add environment · managed Docker" form with
   Isolated and Restricted chosen, its mode copy from `MODE_COPY`, the Convex
   slug empty and `staging.northstar.dev` as the extra domain (npm is built
   in). The page never names the legacy `convoy connect --isolated` flag.
7. **Use cases** (four cells): a long run on dev-box after the laptop's lid
   shut, its pill reading only `dev-box` in a narrow bar; an isolated
   `convoy run --env review --mode isolated --deployment <slug>` container on
   the laptop, then `enroll --env review`, which prints `maya-mbp/review`. The
   network is strict by default and only `--deployment` (or `project add
   --target`) lets the backend through; `enroll --env` doesn't. Then an
   isolated server holding three organizations' projects (the Settings row
   expanded), and the 320px Start in menu with a worktree per agent, each with
   its remove button. "Checking a headless box from the terminal" is the CLI
   section, so it has no card.
8. **Team environments** (split, copy left, `soon`): "Share one machine with
   the whole team". The page owner chose to show OS-2648 with a "Coming soon"
   tag, overriding the framework's no-soon rule. The claim stays within
   OS-2648's plan: a machine the whole team's agents run on, enrolled once for
   the organization. The mock is a diagram, not a screen, since none has
   shipped: Maya Chen, Priya Shah and Sam Rivera (`projectPeople`) each send a
   thread chip (NS-142, NS-136, NS-134), and each chip's wire runs to its own
   row on `build-01`, badged "Team environment" and isolated. The rows sit in
   Northstar's sandbox, one per run, each on its own worktree branch, under
   "Each thread gets a worktree from a fresh fetch". An empty Web app sandbox
   below shows that projects stay apart. The diagram leaves out what later
   slices add: teammates reading each other's threads (slice 10), load or
   run counts (slice 9, OS-2672) and "Agent, for …" author lines. Below 540px
   of diagram the chips stack above the machine, joined by one wire. OS-2765
   removes the tag and checks the diagram against what shipped; the content
   file's comment points at it.
9. **CLI** (stage plus one cell): the TUI on the laptop with Runs focused on
   the dev box, reached as a saved SSH remote, and its `Northstar (ns)` Runs.
   The 30-column sidebar lists Local (`○`, as only managed targets get a
   status check), review and dev-box, with blank lines before each later
   environment and the first project. The project row shows the spinner for
   its active runs and the idle selection colour. `commands/tui/resolution.ts`
   lists saved remotes as `ssh` targets, and SSH remotes get no Enrollment
   line, so the mock shows none. Six runs, the cancel hint, `[m] select text`
   and "page updated" in the status bar follow `tui/app.tsx`. The 500px
   `data-fit` stage keeps the hint and status bars in frame. Below 600px the
   mock hides the sidebar and the UPDATED column, as the TUI does in a narrow
   terminal. The cell lists five commands, each with its `--help`
   description underneath and `remote add` with its required `--host`;
   `project add` has no description of its own, so it shows its group's.

Copy follows the product where a draft did not:

- Availability is "All my projects" only (`availability: v.literal("all")`),
  so the page claims every project and never "selected projects".
- Enrolling needs a browser approval, so the CLI cell scripts creating a
  container, adding a project and saving a remote, not enrolling.
- The setup popup's Source has two options, so Details lists Empty folder
  and Clone from URL only.
- The built-in allowlist covers GitHub, npm and the model providers, so the
  container card says its network is limited to an allowlist, not to the
  sites you allow.
- Isolated mode needs Linux; on a Mac it runs in a managed Docker container.
- The TUI form defaults to Unrestricted, but `convoy run` defaults to
  restricted, which is what the untrusted-repo card runs.
- Docker gets no section: laptops, dev boxes, VMs, devcontainers and Docker
  containers are kinds of machine, in the hero and in Details.
- The `User environments` developer toggle is being removed, so the page
  treats Settings → Environments as shipped.

### Agents and skills

Eight sections. The page sells shared instructions at the top and turns into
a guide: the three nouns, then agents, their memory and files, skills, prompts,
templates and the CLI.
The page owner ruled out separate Use cases and Best practices sections, so
each practice is a caption beside its capability. One story runs through it:
Northstar's Reviewer agent (`projectAgents`), its webhook skills and prompts,
and the organization's `council` skill and prompts. The prompts are our
organization's own (`council`, and the plan, build and review prompts behind
the Prompts diagram), shown as example data; no heading or mock names them. Crops live in
`product-preview/agents-and-skills/fragments.tsx`, exported as `crops`, and
show on `/playground/agents-and-skills`. `PreviewComposer` takes
`projectAgent`, a selected agent drawn as its colored initial and name
(`thread-agent-selector.tsx`), or with `locked` a started thread's read-only
chip (`thread-agent-chip.tsx`). The picked agent's name shows only in a bar
672px or wider, and a narrow bar with the chip drops the meters. `text` as
nodes draws the input with command pills in it.

The page keeps "agent" for a saved role such as Reviewer and "prompt" for a
saved `/` command. Where the copy means the model in a thread, it says
"thread" or names the runtime, and what goes into an agent is its
"instructions".

The hero crop is a new-thread composer with the Agent menu open under its
pill: Default, then the four agents, Reviewer checked. Radix aligns the menu's
start to the pill, so it overhangs the composer's right edge on a desktop and
shifts left on a phone.

1. **Shared instructions** (stage, `data-fit`, with a caption): "Reach the
   whole playbook from any thread". The body sets Convoy against CLAUDE.md
   files and skill folders copied per repo and laptop, and leaves project
   copies to section 6. The mock is `new-thread-composer-view.tsx`: the "New
   thread" header and empty state, the composer at the bottom with Reviewer
   picked and "/webhook" typed, and the `/` menu opening up from the caret
   line, 12px left of the `/`. The menu covers the agent pill, as in the
   product, so the hero is where Reviewer shows picked. Rows follow
   `matchComposerSlashCommands`: key prefix by length, then a later segment,
   prompts before skills on a tie, so `/webhook-triage` (Organization),
   `/webhook-replay` (Skill), `/webhooks:test-plan` (Project) and
   `/review-webhooks` (Skill). Skills are violet with a Skill badge. The
   caption explains the three badges. A `data-fit` stage with a caption
   grows so the caption sits under the mock, without a backing.
2. **Agents, skills and prompts** (three `plain` cells): "Know when to use an
   agent, a skill or a prompt". This row defines the nouns, so each cell holds
   one fragment a cold reader follows without domain knowledge: plain
   requests and plain replies. An agent is a saved role (a new-thread
   composer with Reviewer picked and "Check my changes before I merge"). A
   skill loads with nobody naming it, because `load_skill` lists each skill's
   name and description ("Review the changes on NS-142", one Load skill row as
   `mcp-tool-part.tsx` draws it, then "Found your webhook review skill"). A
   prompt saves a request you'd retype (the composer with a
   `/webhooks:test-plan` pill and "for NS-142"). These composers drop the
   thread view's padding to sit on the cell's inset, and the input grows with
   its text.
3. **Agents** (split, mock right): "Turn your review instructions into a
   Reviewer". `project-agent-editor-page.tsx`: Edit agent with Details,
   Automation (enabled, its first message and the runtime, mode and workspace
   pills of `agent-automation-fields.tsx`) and Prompt. The body says turning on
   automation with a first message makes assigning the agent a task open a
   thread ready to send. The caption carries the practice from the docs: the
   instructions say how the agent works on any task, and each task's request
   goes in the first message. The section links to Tasks and lists.
4. **Memory and files** (stage plus two cells, OS-2856, OS-2895): "Correct an agent
   once, not in every thread". The body sells memory the agent writes itself
   and says every new thread starts with it, plus the list of its other
   files ([agent-files.md](agent-files.md)). The stage is Reviewer's Memory
   and Files sections from `agent-file-section.tsx`, in the edit page's
   order: the editor at its 296px height with four short entries, its size
   against 16 KB, "Reviewer for Maya Chen", since an agent write is credited
   to the agent for its member, and a disabled Save memory; then
   `checklists/review.md` and `runbooks/release.md` with Add file. The mock
   is `data-shrink`, so under 1168px it narrows and stacks instead of
   cropping the entries. On a phone the descriptions hide and the first entry
   sits above the fade. Cells: the
   thread saving a correction with one shell row, `convoy agent files append
   MEMORY.md`, since the files instructions point the agent at that command;
   then the thread keeping a procedure as a file, `convoy agent files write
   runbooks/release.md`, the runbook the stage lists. Agents have no soul
   (OS-2895), so the page never mentions one.
5. **Skills** (stage plus two cells): "Stop pasting long procedures into
   threads". `skill-form.tsx` for `council` from its Details section (the
   name's `/` addon and the category), then SKILL.md with the opening and
   the steps "1. Prepare" and "2. Spawn", the first step above the fade. On
   a phone the stage starts at SKILL.md. Cells: the Files list with
   `models.md` and Add file, and the thread fixing `models.md` with
   `update_skill` after a run used an old Codex model ID, folded under one
   Worked row because the run is finished. `models.md` maps model names to
   IDs, as the live skill's does.
6. **Prompts** (`diagram`): "Run a team of models from one command". The
   page owner asked for the multi-agent routine our organization prompts run
   (`piar:loop`, `iar:auto`, `crc`, `planc`, `ux:loop`), drawn as threads,
   and for one prompt that shows how a thread starts others. Five numbered
   stages run down a spine: Plan (three new threads on Fable 5.2, GPT-6.2
   Astra and Gemini 4 Neon, merged in your thread, which waits for approval
   if asked), Implement, Review (two new reviewer threads on GPT-6.3 Astra
   and Gemini 4 Neon merged and fixed, then a loop of one reviewer a round
   until a round is clean, 3 rounds at most), UX review (GPT-6.2 Sol and
   Fable 5.2, fixed, looping until every category scores 8 or more, 2 rounds at most,
   as `ux:loop` sets) and Report (a report on the task; no prompt moves the
   task's status). Your thread runs Opus 5.5 at every stage, and the page
   owner chose the parallel models: each group mixes vendors, and Opus never
   reviews its own thread's work. Gemini 4 Neon is the name in council's
   `models.md`, drawn with the product's gemini runtime icon
   (`gemini-color.tsx`), ported to `RuntimeIcon`. Every node is the same
   neutral card; "Your thread" and
   "New thread" labels with their icons say whose thread it is, not color.
   Your thread's nodes share one column; new threads stack to its left,
   joined by a bracket into an arrow, and each loop runs under the lane from
   your thread back into the reviewers, its label under the line. Below
   640px of diagram width each stage stacks under its head, parallel threads
   sit two to a row, and a loop is a line of text with its icon. The prompts
   say GPT-6 Astra; the page writes GPT-6.3 Astra everywhere, as council's
   `models.md` reads after the Skills section's fix. Round 1 of review uses
   two reviewers only on a large or risky change in `iar:auto`; the example
   prompt always does. Under the diagram, the caption says every thread has
   Convoy's tools to start a thread on another model, message it and read
   its reply (`create_thread` with `cliModel`, `send_thread_message`,
   `list_thread_messages`), beside the prompt form (`slash-command-form.tsx`:
   Command key `plan-build-review`, then Content) holding five numbered
   paragraphs trimmed from those prompts, each opening with its stage's name
   in bold. The section never says "workflow", so it isn't read as the
   Workflows feature, and names none of the internal prompts; Multi-agent
   work is still a stub, so it links to the prompts docs.
7. **Templates** (stage, `data-fit`, plus two cells): "Roll it out to every
   project". The body adds that Update keeps the memory each project built.
   The project's Agents section (`project-agents-section.tsx`):
   search, the New agent group, the category nav (All, Docs, Engineering with
   counts) that the product draws once agents have categories, then Docs
   Writer (made in the project, no version), Implementer (edited, a red `v2`),
   Planner (`v3`) and Reviewer (the update hint, `v3`, its menu open on
   Update). On a phone the stage starts at search, so the menu fits. Cells:
   the edited Implementer row, for the fact Reset depends on, then the Skills
   row for an edited, current `/council` with its menu on Reset.
8. **CLI and MCP** (split, mock left): "Script it, or let an agent do it".
   `convoy project-agents --help`, `convoy skills --help`, `convoy prompts
   --help` and `convoy agent files --help` trimmed to their commands and
   descriptions, in one shared column, then the agent-facing MCP tools,
   `list_agent_files`, `read_agent_file` and `edit_agent_files` last. The
   body says an agent edits its own memory and files with `convoy agent
   files`. Details list the agent file caps beside the Skill limits. On a phone only the command names show.

Settings crops take their type sizes from `settings-layout.tsx`, menus their
28px items from `dropdown-menu.tsx`, and user bubbles their padding from
`message.tsx`. A composer input narrower than 333px shows the model pill's
icon only, not a cut label.

Copy follows the product where the outline did not:

- `convoy skills add owner/repo` is in `skills.md` but not in the CLI, so the
  page claims no Git install, and Details lists no source fields.
- Organization agents and skills install as independent project copies, so
  the opening says Convoy keeps instructions in one place, not one copy.
- A prompt is text the thread follows, so the copy says a prompt can tell the
  thread to load a skill or start threads, not that the prompt does it.
- Assigning opens a thread ready to send only with the agent's automation on,
  so the agents body names automation.
- The agent prompt is supplied on every run (`cli-thread-agents.md`), so the
  agent cell says it shapes every reply. Claude Code, Codex, Cursor, OpenCode,
  Antigravity and GitHub Copilot each deliver it, so Details lists them under Runs on.
- Project settings call the section Agents, not AI Agents.

### Multi-agent work

Seven sections. The page sells one thread running others at the top and turns
into a guide: asking for a team in plain words, review loops, workflows, their
steps, recovering a run, and the CLI. The page owner set the structure and the
first section's design, and ruled out Use cases and Best practices sections,
so each practice is a caption beside its capability. One story runs through
it: on NS-142 a coordinator thread on Opus 5.5 starts an implementer (Claude
Code, Opus 5.5), a reviewer (Claude Code, Fable 5.2) and a tester (Codex,
GPT-6.3 Astra), and the same routine is then saved as the "Ship a task"
workflow. Crops live in `product-preview/multi-agent-work/fragments.tsx`,
exported as `crops`, and show on `/playground/multi-agent-work`. The council
skill and handoff, fork and group sharing belong to Agents and skills and
Agent threads, so this page names none of them. The hero has no crop: the
diagram right under it is the page's picture.

1. **Thread groups** (`diagram` with two cells): "See the whole team from one
   thread". The body says what a thread is (one conversation, one model, one
   job) and names the coordinator once, for the rest of the page. The page
   owner's design, half product mock and half diagram: the coordinator drawn
   as a thread (`thread-header.tsx`, the brief, three Create thread rows and a
   Send thread message row as `mcp-tool-part.tsx` draws them, and the
   reviewer's reply in the foreign tint with its `CornerDownLeft` badge), with
   a trunk and a spine joining it to three child cards. Each card has the
   title, the status in `THREAD_STATUS_META`'s words with
   `thread-status-indicator.tsx`'s glyph (a spinner for Working, a muted check
   for Done, an amber dot for Waiting) and the runtime and model, plus a muted
   line on what it is doing. From 760px of diagram width the cards sit right
   of the coordinator; narrower, they stack under it on a spine down the
   left. Cells: the group's tab strip and the implementer's thread with the
   forwarded review, tinted and badged (`cli-thread-agent-sent-messages.md`).
   Tab strips on this page follow `thread-tab-strip.tsx`: each tab has its
   status glyph in its left padding, tabs are never cut, and the ones that
   don't fit go behind a chevron in the last visible tab (`computeVisibleTabCount`).
   At the product's 256px tab width a 520px crop holds two whole tabs, so the
   strip shows the coordinator and the implementer, then the chevron. Only the
   coordinator's tab carries NS-142: `create_thread` doesn't inherit the task,
   and the coordinator's calls pass no `taskId`.
2. **Built-in tools** (split, mock right): "Ask for a team in plain words".
   The new-thread view with NS-142 attached and the coordinator's brief, the
   first message of the thread in section 1. The body keeps the built-in
   tools fact; the caption says what a brief holds: each job, its model, and
   who reads its answer.
3. **Review loops** (`diagram` with two captions): "Pair an implementer with
   a reviewer". The pair talk to each other directly, since any thread can
   `send_thread_message` another of the user's threads in the project
   (`mcp-server.md`), so the body and captions are instructions to the
   reviewer and the implementer, not the coordinator. The page owner's
   design: a zigzag of four thread blocks, the implementer top left, the
   reviewer right, the implementer again left, then the reviewer right. Each
   head has the title left and the CLI icon and model right (Opus 5.5, Fable
   5.2), with no round tags. Each block is a transcript crop of three to
   seven rows. The implementer's Worked for, its confident "All 18 delivery
   tests pass." and a Send thread message row. The reviewer's incoming
   message, a `git diff` row, the two issues the tests miss (the attempt
   count resets on a worker restart, which no test does, and the backoff
   has no jitter), a Get thread row, the line that the implementer is at 91%
   of its context so it sends `/compact` first, then two Send thread message
   rows. A thread can't message itself, so the reviewer compacts the
   implementer, not itself. The implementer's incoming findings, Worked for,
   the fixes with a restart test, and a send. The reviewer's incoming
   request, a `git diff` row and a clean review.
   Every arrow is one call: it leaves a Send thread message row (from section
   1's ring) and ends with an arrowhead on the agent-sent bubble (foreign
   tint, `CornerDownLeft` badge) that call put in the other thread. The
   labels say why: "Asks for a review", "Sends its findings", "Asks for a
   re-review". The bubbles fill their block's width so an arrow always lands
   on one. From 760px of diagram width each block rises beside the one
   before until its bubble's first line is level with that block's last row,
   so each arrow runs straight across the gap; the heights are fixed (44px
   head, 14px padding) so the overlap is a constant. Below 760px the blocks
   stack, indented in turn, and each arrow steps right from its row, drops in
   the next block's right padding, clear of its head, and hooks into the
   bubble's right edge, with its label beside the drop. The captions are the
   two practices, a different model for the review and `/compact` before it.
   Marking the reviewer done moved to Agent threads' Fork and handoff
   section, and the scheduled check-back was dropped, since Agent threads'
   Usage limits mock already shows an agent's scheduled message. The section
   links to Agent threads.
4. **Workflows** (stage, `data-fit`, plus two cells): "Save the routine as a
   workflow". The editor grid (`workflow-grid.tsx`, drawn with
   `workflow-preview.module.css`) on the product's tracks: a 224px Stage
   column, 320px per lane and a filler column. An Engineering Single lane on
   Opus 5.5 and a Parallel Review lane; Plan (a prompt with a Plan override
   and the "Approve the plan" wait), Implement (a prompt) and Verify
   (`pnpm test:once` reporting on failure, beside two reviewers on Fable 5.2
   and GPT-6.3 Astra, each told its own folder). Prompt cards show pills only
   for their overrides, as the product does. From 640px the grid draws at
   95% so the Verify row clears the stage caption; both lanes and the filler
   still fit at 1024. On a phone the Stage column goes, as in the preview,
   both lanes narrow to half the frame each, their selectors keep only their
   icons, and the second review card is hidden. The caption is the payoff of
   a Single lane: the thread that wrote the plan builds it. The cells are the
   Threads page composer with the workflow armed (`workflow-selector.tsx`: its
   name and its color on the icon, through `PreviewComposer`'s `workflow`),
   NS-142 attached, the first prompt edited for this run and the mode set to
   Plan, the first prompt step's override (`use-workflow-run-composer.ts`);
   then the run mid-way in the sidebar's Workflow tab (`ThreadSidebarTabBar`
   with Changes, Tasks and Workflow): Running, the Plan steps checked, Build
   the plan spinning and Verify pending. That crop is top-aligned and fades
   out after Verify's first row.
5. **Gates** (tabs): "Gate each stage before the next". Each tab is a lane
   thread in the run's tabs view, titled as `laneThreadTitle` names it, with
   the step's name ("Ship a task — Review — Review webhooks"). At 256px both
   Review tabs truncate to the same text, as in the product; the thread under
   them tells them apart. Bash step: the script request in the bash card's
   info tint, mono, with the Terminal icon (`thread-message-list.tsx`), then
   the report the engine sends (`scriptReport` in `lifecycle.ts`) with its
   output tail as a code block at message size; the report's script block is
   cropped. Then the agent fixing it. Wait for human: the plan reply and
   `workflow-wait-card.tsx` with Approve; only the Engineering thread exists
   yet, since lane threads start lazily, and it is parked Waiting. Parallel
   lane: a reviewer's thread whose prompt is its grid card's, naming its own
   area, since lanes share one checkout. On a phone the frame fades its lower
   third, so the thread reads from the top, its first paragraph hidden, and
   the composer falls below the crop.
6. **Run view** (two cells): "Recover a run without starting over". The body
   says a failed step stops only its lane. `workflow-run-panel.tsx` with every
   stage, the destructive Needs attention badge, and the Fable 5.2 reviewer
   failed with Retry and Skip beside the finished Bash script and GPT-6.2
   Astra review, then `WorkflowRunCancelDialog`. The caption names no cause:
   the panel shows none, and a runtime missing on the machine fails the step
   before any thread exists. The steps are named ("Build the plan", "Review
   webhooks"), so the panel lists names, not prompt excerpts that a narrow
   cell would cut to a word. All three stages are taller than the cell, so
   this panel draws at 92% and fades out under the last row; the failed row
   sits above the fade. Below 480px of cell width a row keeps only its runtime
   icon, and the toolbar drops the version and Cancel run's label, so step
   titles and the workflow name read whole. Three cells in thirds left the
   panel too narrow to read, so step status and Retry share one panel. Cancel
   stays while the page owner weighs Resume for this section.
7. **CLI and MCP** (split, mock left): "Run the whole team from a shell".
   `convoy threads`, `convoy workflows` and `convoy workflows runs --help`,
   trimmed to the commands the page uses, then the thread MCP tools.
   Workflows have no MCP tools, so the body says agents without a shell get
   the thread tools.

### Checks and evidence

Six sections. The page sells proof at the top and turns into a guide: the
judgment calls a Check can ask for, writing Checks and Checklists, reruns,
pull requests, and the CLI. The page owner set the structure and the
benefit, reviewing proof instead of rereading the whole diff, and left out
"Checks never block anything" and threads without a task. Practices are
captions beside their capability. One story runs through it: NS-142's Bug
fix Checklist (`checks/fixtures.ts` → `bugFix`), answered by Alex Morgan's
Codex thread "Implement retries", then PR #128 from the Pull request
preview's fixtures. Five Checks, so the Checks tab fits its stage whole:
Regression test and All tests pass passed, Schema changes a Warning with
`+1 index`, Mobile layout Failed with two screenshots, Performance impact
pending, which makes 3/5. Crops live in `product-preview/checks/fragments.tsx`,
exported as `crops` beside the homepage's `ChecksPreview`, and show on
`/playground/checks-and-evidence`. Rows follow `CheckRow`
(`check-row.tsx`): one header line, then for the tab and task surfaces a
tinted card split into Description, Attachments and Older result, with the
Reported footer; the transcript and PR cards stack the parts plainly. The
footer shows the time alone for a result from the thread on screen, and
`by <name> in “<thread>”` otherwise. Screenshots are drawn in code as the
gallery's 128px thumbnails: one 390px phone screen of NS's delivery history,
in its own blue-slate palette, shown whole and then zoomed onto the failing
row. Only the latest attempt has "Next retry in 4m", so only its Retry wraps
under the status.

The hero crop is the reply's checks card (`reply-checks.tsx`): "3/5 checks
passed", "Bug fix · 1 failed · 1 warning · 1 pending", and Performance impact
"Not reported". It sits in the hero rather than in a section-1 cell, so the
hero has a crop and section 1 opens on new ground. Mobile layout is drawn
folded by hand: the product opens a row with images on first render.

1. **Checks** (stage, `data-fit`, plus one cell): "See proof, not just
   “done”". The thread page with the sidebar's Checks tab open: the tab row
   with the NS-142 tab, the 41px Checks toolbar with 3/5 and Run checks, and
   the five rows, Mobile layout open as image rows start. The thread is masked
   in from the left: the user's "Fix NS-142, then run the checks.", "Worked
   for 6m", the reply's text, and its checks card cut by the composer after
   its head, so the hero's card does not show whole a second time. The stage
   fits the whole panel, so the pending row shows. The mock is `data-end`, so
   from 640px to about 1140px the stage crops the thread and keeps the Checks
   tab whole. On a phone the mock is as wide as the stage: below 760px of mock
   width the thread drops out, and below 560px the tab row and row times do.
   The cell is the task sidebar's Checks section seen by a
   teammate: the pass-count badge, the Bug fix selector, compact rows, and
   Schema changes open on its note and "Reported 2h ago by Alex Morgan in
   “Implement retries”". Mobile layout is drawn folded, as after a toggle, so
   the cell fits.
2. **Judgment calls** (three `plain` cells): "Ask the questions CI can't
   answer". One open Checks-tab row each, from other NS work: Merge risk
   Failed with `High` and its note, Test cases Passed with `12 cases` and a
   "Signature test cases" artifact pill, UI verified Not performed with "No
   browser in this environment." They are not NS-142's, so its Bug fix
   Checklist leaves them out.
3. **Checklists** (split, mock right, two captions): "Write the questions
   once". Settings → Checks (`checks-settings-section.tsx`): the page header
   with the product's description, the catalog in key order (label, key badge,
   instruction) cut after six rows, so Checks the Checklists name further
   down the list stay out of frame. Performance impact, the last row, fades
   out with its Low, Medium or High instruction. Then Bug fix, Feature and Pull request review with their Bug,
   Feature and Pull requests pills (`checklist-dialog.tsx`) and their Checks
   joined by " · ". The captions carry the docs' advice: phrase a Check as
   the reviewer's question, and ask for levels, not a 0 to 100 score. The
   Pull requests group a PR default adds fades out at the foot.
4. **Run checks** (three steps): "Send back only what failed". The body
   says the agent answers when someone asks, by typing it or from Run checks.
   The Checks
   toolbar with `run-checks-menu.tsx` open under Run checks: Pending and
   failed focused, All checks, Switch checklist with Bug fix checked and
   Default, then Feature and Pull request review in name order. The rows show
   under the menu, as in the product. Then the message Pending and failed
   sends, as the user bubble shows it (`runChecksPrompt`, plain text, so the
   backticks show): its opening line and the `mobile` and `performance`
   lines, cut by a fade in the attach instruction. Then All tests pass open with its Older
   result, a Failed run with its log, and the footer's "1 older result"
   toggle.
5. **Pull requests** (stage, caption, one cell): "Put your questions on every
   pull request". `pull-request-overview.tsx` for PR #128: the Pull request
   checks card unfolded with Run checks, Performance impact Outdated, then
   GitHub checks (Convoy's own runs stay out of it, as in the product), then
   NS-142's task checks card with Fix and its unsettled rows, Commits, and the
   details sidebar. The caption explains Outdated. The cell is Settings → Pull
   requests (`pull-request-checks-settings.tsx`): Default checklist and
   Publish results to the Git host, switched on; its caption says each result
   is its own check run, so branch protection can require "Extra database
   requests". The page
   draws no GitHub UI. The section links to Pull requests.
6. **CLI and MCP** (split, mock left): "Report a Check with one command".
   Two terminals from `apps/cli` `threads/checks.ts` and `threads/attach.ts`:
   `convoy threads checks` with its real output, cut by a fade after two or
   three Checks, then two `convoy threads attach --check` reports with
   `--message-id` and `--session-id`, one with `--value Low`, and their ✓
   lines. Then the MCP tools: `get_checks`, the catalog and Checklist tools,
   and `update_task`. Reporting is CLI only, so the body says agents without
   a shell read the list over MCP, and edit Checks and Checklists there.

Copy follows the product where the outline did not:

- The reply card can't read 4/5 with a Failed row in the tab: the card counts
  this run's answers, warnings as passed, and Not reported as pending. One
  run gives both, so the page shows 3/5.
- The outline's Warning, "adds an index on `tasks`", moved to the NS story's
  `deliveries` table, as the Schema changes value and note.
- "Pending and failed" sends a message through `cli.messages.send`, so the
  body says it waits for the agent's turn, not that it runs at once.

### Watch Tower

Six sections. The page owner set the team benefit first: a project's Watch
Tower shows where every teammate's agent stands, and each person keeps their
own agents moving. It turns into a guide after section 2: the morning queue in
order, then closing it out, then the milestone cost review as a caption beside
its capability. The desktop tray app is left out, since it is not publicly
shipped. A teammate's row shows title, owner, project, status and activity
time, with no conversation link and no actions (`watch-tower.md`, foreign
rows), so section 1 says the conversation stays with its owner, and the copy
says "see where it stands" and never "step in". One story runs through it:
Northstar seen by Alex Morgan, with Maya Chen, Priya Shah and Sam Rivera as
teammates (`watch-tower/fixtures.ts` → `team`, `mine`). Alex's own rows carry
branch, task chip and diff; a teammate's carry the owner's name after the
project, with no separator and "—" for Changes, as `thread-meta.tsx` draws
them. Row words come from `THREAD_STATUS_META` (Working, Waiting, Failed,
Needs review) and times from `formatRelativeTime` ("6m ago", "Yesterday").
Crops live in `product-preview/watch-tower/fragments.tsx`, exported as `crops`
beside the homepage's `WatchTowerPreview`, whose row and board CSS they reuse,
and show on `/playground/watch-tower`.

The hero sentence names Claude Code and Codex, so "thread" needs no
definition. The hero crop is three list sections in team mode, Running,
Waiting for input and Needs review, each with one teammate's row. At 520px it
is under the 640px container break, so rows show the thread cell only, as in
the product below `sm`.

1. **Project Watch Tower** (stage, caption): "Spot the blocked agent, and
   whose it is". `watch-tower-page.tsx` in list layout on All threads, with
   the team section titles and descriptions ("Waiting for the thread owner's
   input."). The hero already shows Running, so the stage starts at the
   blocked sections: Waiting for input with Alex's row beside Maya's, then
   Failed with Priya's, both whole above the fade; Needs review fades out.
   Four one-row sections do not fit the 700px stage above its caption. The
   caption says the owner's name tells you who to nudge.
2. **Only mine** (split, mock right, one caption): "Never be the reason an
   agent waits". Northstar's Watch Tower on Only mine, so every row is one of
   Alex's threads in the project, fading out under the toast `notification-toasts.tsx` raises for
   "Pick a retry limit": the Claude Code icon, "is waiting for your input",
   the thread title and the question, View, and Sonner's close button on the
   top-left corner. Section 6 answers the same question from the terminal.
   Toasts follow the current project (`notifications.md`), so the caption says
   "an agent in the project". The toast sits 24px from the window's corner, and spans it below 480px.
3. **Sections** (three steps): "Clear the queue in order". Steps 1 and 2 are
   Board columns (`thread-board.tsx`, `thread-card.tsx`), so each card shows
   Waiting or Failed in its color: Waiting for your input and Failed, two
   cards each, the first one's title whole at 1440px. Step 3 is Needs your
   review in the narrow list. Step 2 says a failed thread stays in Failed
   after you open it and leaves on a reply or Mark as read
   (`cli-thread-read-state.md`, attention acknowledgment).
4. **Batch actions** (split, mock left): "Close out the morning in one pass".
   The Only mine list with all three Needs your review rows selected, each
   checkbox in place of its icon, and the section header's actions from
   `SectionBulkActions`: "3 selected", Mark as read, Mark as done, Delete and
   ✕; Done fades out below. Below 640px the actions take their own line and
   Mark as read gives way, so the rest fit. The view settings (List or Board,
   All threads or Only mine, hidden sections) are parity, so they are a
   Details row, not a stage.
5. **Usage** (four cells): "Know what the team spends on agents". Spend by
   member, Tokens by model and Most expensive tasks from
   `project-usage-dashboard.tsx`, and the cost chip's popover over the
   composer's top bar (`cost-indicators.tsx`): Task cost and Thread cost with
   their model lines. `PreviewComposer` takes `cost` for the chip's text. Each
   fragment sits in a 272px slot, so all four start 34px under their cell's
   top. The body says the cost is priced at each model's API rate, and calls
   the runtime a coding tool, since "CLI" reads as Convoy's. Token bars scale
   by tokens, as in the product. Below a 600px card the tasks table keeps Task
   and Cost and wraps the names; on a phone it shows the top three without
   refs. Members and models add up to the same $964.60.
6. **CLI and MCP** (split, mock right): "Work your queue from the terminal".
   `convoy threads list`, `send`, `get` and `done`, in section 3's order, with
   their real output, then the four thread MCP tools. `list` shows Alex's nine
   open Northstar threads newest first, the thread group as its
   `[group 3 children needs_attention]` row. A wrapped line continues under
   its indent. `list` returns only the caller's own threads (`listSummaries`),
   so the body says "your open threads" and the section claims no team view.

Copy follows the product where the outline did not:

- The CLI heading was "Check the project from the terminal"; the CLI has no
  team view, so it is about your own queue.
- The outline's "Watch it your way" stage became a Details row (section 4).
- No Watch Tower docs page exists, so the docs link is AI threads.

### Pull requests

Seven sections. The page owner set the arc: it sells reviewing a pull request
together with the agent work behind it, turns into a guide (the list, review
and merge, Fix), then into how teams use it well (pull request watch, then the
CLI). Stacks are a cell in Review and merge, not a section. Practices and use
cases are captions beside their capability: a Guide before a 40-file review,
the task ref in the branch name, and "babysit the PR". One story runs through
it: PR #128 "Retry failed webhook deliveries" from `pull-request/fixtures.ts`,
whose branch is now `ns-142-webhook-retries`, so the Task match the page
claims is true of its own mock. Its two-step Guide (Retry schedule, Delivery
history) is the homepage preview's, written by Sonnet 5.5 on 4f2a91c. A
second NS stack (#131, #132, #133) shows stacks. Crops live in
`product-preview/pull-request/fragments.tsx`, exported as `crops` beside the
homepage's `PullRequestPreview`, and show on `/playground/pull-requests`. The
reader follows `pull-request-reader.tsx`: the 56px header (state icon, title,
Merge status, Submit review, More actions, the sidebar's eye, Refresh, Open on
GitHub) and the 41px tab row with Overview, Guide, Commits and Diff. In a
narrow pane Merge status and Submit review are icons, as in the product.

The hero crop is step 2's notes column (`pull-request-guide.tsx`) under the
reader's tab row with Guide active: 02 / 02, Delivery history, its Product
attention note and its file. The `description` is one sentence: the task,
threads and proof behind a pull request, and a Guide that walks you through it
beside its diffs.

Check cards follow OS-2805's `ChecksCard` (`task-evidence-card.tsx`, see
[Task checks → The PR page's cards](task-checks.md#the-pr-pages-cards)): the
title, counts worst first joined by commas ("1 failed, 3 passed, 1 not run"),
problem rows with their answer and note under the label and the date on the
right, one "N passed" fold row, then Not run rows. The Checks and evidence
page and the homepage preview still draw the older card.

1. **Guides** (stage, caption, two cells): "Read the change in order, not file
   by file". The Guide tab of #128 with the Guide menu's trigger in the corner,
   step 1's notes beside its two diffs, step 2 under the crop. Below 900px of
   mock width a step stacks above its diffs. Below 560px the crop starts at the
   tab row and the step keeps its title and explanation (no attention note,
   file list or question), so the first file and its diff lines sit above the
   fade. The caption is the 40-file use case. The cells are a Follow-up guide
   after the push 7be3d20 ("Since 4f2a91c: 1 updated, 1 unchanged", Only what
   changed on, step 2 Updated with its What changed note and an explanation
   that matches it, no Product note), cut by a fade, and Settings → Pull
   requests' Guide prompt with five short lines that fit unwrapped on a phone.
   Under 600px of cell the follow-up bar drops the Guide trigger.
2. **Tasks, threads and proof** (four cells, two across): "Open the task,
   threads and proof from the pull request", linking to Checks and evidence.
   The Overview's title and branch with the Tasks property (NS-142), the
   Threads property with four threads, the Pull request checks card with Run
   checks (1 warning, 2 passed, 1 not run), and the GitHub checks card folded
   above NS-142's task checks (1 failed, 3 passed, 1 not run) with Fix. The
   first caption is the practice: put the ref in the branch.
3. **Pull request list** (`wide` split): "See every pull request in the
   project". A 540px frame: the reader's left pane (`pull-request-browser.tsx`)
   in its card layout, Open with five rows (Stack badges, a conflict mark),
   Drafts and Closed folded, beside the top of #128's Overview down to its Pull
   request checks card. The filter menu stays closed: open under its button, as
   in the product, it covered the list the section is about. Its options are a
   Details row. Below 700px of mock width the pane fills the frame.
4. **Review and merge** (stage `data-fit data-shrink`, caption, one cell):
   "Review and merge without leaving Convoy". The Diff tab: retry.ts Reviewed
   and folded, sam's comment and your Pending one under line 7 of the test,
   and Merge status open under its button, end-aligned and blocked: Changes
   requested by sam, three checks passed, no conflicts, Squash and merge
   disabled. The stage narrows with the page under 1168px, so both Reviewed
   marks stay in frame at 1024px. The caption says Reviewed marks are shared
   with the Guide. Below 560px the popover is closed, and on a phone the reader
   is 512px tall so the Pending comment reads whole. The cell is the Stack 2/3
   button open on Stack #4's map with #132 current, at the cell's end under its
   button; its caption carries `Shift+K`, `Shift+J` and merging the open Layers
   below. An earlier draft had a Finish your review cell, which is GitHub's own
   flow.
5. **Fix** (two cells): "Turn a red check into a fix". #126, the list's
   conflicting pull request, so Fix doesn't retell the watch: its Overview
   title, the Conflicts card with Fix and Resolve on GitHub, and a failed
   GitHub checks card with Fix. Then the thread with the Conflicts draft sent
   (PR pill, "Rebase #126 on main, resolve the conflicts, and push.") and the
   sidebar's #126 tab. Both mocks are 300px frames, so they share a bottom
   line. From 1280px the thread is 620px wide and the cell crops and fades its
   right edge; narrower, the sent message sits above the sidebar.
6. **Pull request watch** (stage, caption, one cell): "Let the agent babysit
   its pull request". The thread that opened #128: the user's "babysit it"
   message, `convoy threads watch-pr`, the agent ending its turn, then the
   watch's message (the spec's wording, tinted and badged GitHub), and the
   agent's next run above the caption. The sidebar's tab is the eye, "#128",
   and its reader has the eye pressed. Below 560px the first reply drops out,
   so the watch message sits above the caption. The cell is a later watch
   message, bottom first with its top faded: sam's line comment and requested
   changes in `pullRequestWatches.ts`' wording, then the agent's reply and
   `git push`.
7. **CLI and MCP** (split, mock left): "Attach and watch from the shell".
   `threads attach-pr` and `threads watch-pr` with their real output
   (`watch-pr.ts` prints running checks and the "End your turn now." line),
   the five PR commands with their `--help` descriptions, and the three MCP
   tools. The body claims only what ships: attach and watch from the CLI,
   `submit-guide` from the thread that writes the Guide, and MCP for agents
   without a shell. Listing, reviewing, merging, Fix and requesting a Guide
   have no command.

Details: Watch reports (failed checks, passed checks, conflicts, comments,
reviews), state actions, merge methods and list options. The docs link, "Set
up the GitHub integration", goes to the deployment page, the only docs page
that covers pull requests today.

## Menu

`components/features-menu.tsx` is the header's Features item. The panel hangs
below the header across the page's 1200px column, three
rows of three cells, and the list runs across each row.

- Hovering Features with a mouse opens the panel. Features is a button, not a
  link: clicking it leaves the page where it is and keeps the panel open.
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
under its Features link, without taglines. Touch devices wider than that open
the panel on tap.

## Verification

`app/seo.test.mjs` checks that the header has the menu and each page's
canonical, title, description, share card, single `h1` and sitemap entry, and
that no page is a stub.

`components/feature-page/feature-page.test.mjs` reads the same build. For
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

For Agent threads it checks one `h1`, seventeen decorative mocks, the nine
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
here open in the left cell, the "Forked from" thread in the middle one,
the struck fork in the Done menu under its button in the third, no step
markers, each mock and caption inside its column at 1440 and 1024 and
each caption under its mock, the Multi-agent work link,
Read-only and Share with project team, one-line group tabs, the CLI commands
with `unschedule` and `unwatch-pr`, no "Run command" label, the stage's shell
calls and `retry-backoff` worktree, the close links, and at 390px no sideways
scroll, Steer in frame, New worktree visible, the picker's runtime and model
lists in frame, CLI command names without descriptions, and the Done menu
in frame.

For Environments it checks one `h1`, seventeen decorative mocks (the five
split mocks included) with the popup title out of the heading outline, the
nine section titles in order, no visible "Overview" divider, the four
machines and two Set up rows in the menu stage, at 1440 its copy left of
the mock with the hover card in frame and First use's copy on the right, at
1024 and 390 the copy above the mock with every Set up row in frame, the card
in frame at 1024 and hidden at 390, the keys `ns` and
`northstar-ns` and the `/workspace` path, the first-use popup, three steps
with enroll, a blue New worktree in step 3, the sidebar's Connected CLIs with
dev-box's worktrees and the hover card's path and "Worktree of" left of its
copy at 1440, the changes view's tabs, scope switch, Revert all, file tree and
a drawn commit graph with HEAD's commit, the TUI's Project separation,
four use cases with a worktree per agent, `--deployment` and the
`maya-mbp/review` enroll line, no "Existing folder", one Coming soon tag on
Team environments with one decorative diagram (the three teammates, their
NS refs, `build-01` as an isolated Team environment and a worktree branch per
run) reading left to right at 1440 and 1024 and stacked at 390, the TUI on `dev-box / ssh` with `Northstar
(ns)` and its hints inside the stage, the CLI commands with `remote add
--host`, the close links, at 1024px no truncated name in steps 1 and 2 and
New worktree still named, and at 390px no sideways scroll, the Runs list
in frame, no checkout hover card, and the worktree rows and the diff's file
name in frame.

For Agents and skills it checks one `h1`, fourteen decorative mocks, the
seven section titles in order, no Use cases, Best practices or Overview text,
Reviewer in the hero menu and picked in its composer, the `/` menu's
Organization, Project and Skill rows and the stage caption, three unnumbered
nouns on one bottom line with no skill named, Enable automation and the Tasks
and lists link, `models.md`, `update_skill` and a SKILL.md step above the
fade, no GPT-6 Astra label, nouns with no review jargon and one fragment
each, the Prompts diagram's five stages with three, two and two parallel
threads, Opus 5.5 on every node of your thread, the planners and reviewers
from three, two and two vendors, the prompt naming the same planners, two loops, every node labeled with its thread and
drawn as one neutral card, one prompt editor whose numbered paragraphs name
the stages, no setup steps, no "workflow" and no internal prompt name, no
command wrapping, the category nav, Update and Reset,
the three `--help` groups on one description column and three MCP tools with
no `add` command, and the close links. At 1024px every noun composer keeps its
pills inside the bar and its text inside the input, each noun mock is at
least 400px wide, and the planners stack in one column at 1440px and
1024px. At 390px it checks no sideways scroll, the `/` menu in frame, the
SKILL.md step above the fade, and the planners side by side with no node or
loop label clipped.

For Multi-agent work it checks one `h1`, nine decorative mocks, the
seven section titles in order, no Use cases, Best practices, Overview or
council, the Gates label, no cut tab in any strip at 1440 or 390 (hidden tabs
sit behind a chevron in the last visible one), the coordinator's three Create thread rows, Send thread message and
badged reply, the children Working, Done and Waiting on Opus 5.5, Fable 5.2
and GPT-6.3 Astra and right of the coordinator at 1440, the review loop's
four blocks on Opus 5.5 and Fable 5.2 in turn with the model and CLI icon
right of the title and no round tags or coordinator, at least three rows per
block, the confident 18 passing tests, the reviewer's tests-miss finding with
Get thread and `/compact` as code, each later block opening on a badged
agent-sent message, the zigzag at 1440, the three why labels on Send thread
message rows, and each arrow touching both its row and the bubble it lands on
at 1440, 1024 and 390 (where no diagram text is under 12px), the two practice captions with `/compact` as code and never a
keycap, no Mark finished threads done or Check back later cell, and the
Agent threads link, the
grid's three stages and four prompts above the stage caption on the
product's tracks, the armed workflow in Plan mode, the mid-run steps and
Running badge, the three tabs with the script request, the script report,
Approve, step-named lane tabs and the grid card's prompt in the Parallel tab,
every stage in the Run view with the failed row above the fade and no
missing-runtime cause, Retry, Skip and
the cancel dialog, the three `--help` groups and thread MCP tools with no
workflow tool, the close links, and at 390px no sideways scroll and the
children stacked under the coordinator, each reading whole, the loop's
blocks stacked in frame and indented in turn, each keeping its model on the
right, step titles
reading whole, both lane headers inside the page, and at 1024 every lane
header inside the stage.

For Checks and evidence it checks one `h1`, thirteen decorative mocks with
no buttons, the six section titles in order, no Use cases, Best practices,
Overview or "never block", the hero's 3/5 card with one Not reported row, the
stage's open Mobile layout note, its time-only footer and one pending row,
the last row inside the stage frame, Run checks and the open note inside the
frame at 1024 and 768px, the teammate's "by Alex Morgan in
“Implement retries”" footer, three unnumbered judgment rows on one bottom
line with `High`, `12 cases`, the artifact pill and the Not performed note,
two practice captions and the key badges beside Settings, the Run checks
menu's items with Pull request review, the sent message's lines, three
steps on one bottom line, an Older result, the Outdated badge, GitHub checks and the
publish switch, the Pull requests link, the CLI commands and MCP tools, the
docs and neighbour links, and at 390px no sideways scroll with Mobile layout
and its note in frame.

For Watch Tower it checks one `h1`, twelve decorative mocks, the six section
titles in order, no Use cases, Best practices, Overview, "step in", "answer
for them", "sits waiting" or desktop, the hero's three sections and three
teammates, the team stage's blocked sections with owner descriptions and your
own row's branch, ending well above the caption, every row in
Northstar and no cross-project claim, the toast's question, three steps running Waiting for
your input, Failed and Needs your review on one bottom line with the cards'
status words, the batch header's actions, the usage cards and the
`$162.40 / $41.80` chip, the terminal's `list`, `send`, `get`, `done` order and
the thread MCP tools, the docs and neighbour links, and at 1440px and 390px
that no mock paints over a caption: it hit-tests each caption title with the
mocks' `inert` lifted. At 390px it also checks no sideways scroll, a Waiting
row's owner above the stage caption and the toast in frame.

For Pull requests it checks one `h1`, sixteen decorative mocks with no
buttons, the seven section titles in order, no Overview, How to, Use cases or
Best practices label, no check card in the pre-OS-2805 shape, the hero's Guide
tab and step, the four reader tabs and the step's question in the Guides
stage, the follow-up bar inside its cell with its counts whole, the Updated
step's matching explanation, Save prompt and the prompt's last line inside its
box, four context cells with the `ns-142-webhook-retries` branch, NS-142, the
Checks and evidence link, both check cards' counts and two Not run rows, the
list's groups and Closed near the frame's bottom, the Reviewed mark, the Pending
comment, the blocked Merge status under its button, end-aligned and inside the
frame, no review verdicts, the stack map's Layers, end-aligned, and the two
keycaps, Fix twice and Resolve on GitHub on #126, its sent draft, no
`retry.test.ts` in Fix and one bottom line, the watch-pr call, no `gh pr
create`, two GitHub badges, sam's comment in the watch cell, the second run
above the caption, the PR commands and MCP tools, no Reader tabs row, the docs
and neighbour links. At 1024px: both Reviewed marks in frame, the #126 tab in
its cell and the second run above the caption. At 390px: no sideways scroll,
the Reviewed mark in frame, the Pending comment inside the reader, the first
diff lines above the Guides stage's fade, the prompt's last line, the sent Fix
message, a one-line Pull request checks title, the failed check above the watch
stage's caption and the follow-up switch in its cell.

`components/features-menu.test.mjs` drives the built site in Chromium: a pause
on the diagonal to
the first and last column keeps the menu open, a sideways move to Changelog
closes it, and it covers Escape, keyboard focus and choosing a page.
