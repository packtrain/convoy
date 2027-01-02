# Playground directory

`/playground` groups demos by topic. Each link shows only the demo name.
Keep active entries newest first in the source list. Recent repeats the first
six entries, and each topic lists its demos alphabetically. Archive stays last.

Search matches titles, topics, route slugs and known task refs, ignoring case.
Hide Recent during search so each match appears once. Clearing the field or
pressing Escape in it restores the directory. This is local navigation only,
so it needs no CLI command.

## Edit approvals

OS-3485, `/playground/edit-approvals`. Compare today’s Claude and Codex cards
with inline diffs for short, long, multi-file and partial changes, including
file creation and deletion. Try opening one file at a time or all at once.
Decisions stay local to the mockup, so it needs no CLI command. "One open" is
the layout that shipped, see
[Edit previews](cli-interactive-approvals.md#edit-previews). "Today" shows the
cards before it.

## Thread error cards

At `/playground/thread-errors`, switch between a timeline, a banner and a
console in the same thread. Compare timeouts, SSH access failures and DNS
failures. Retry simulates setup finishing, Continue sends a mock follow-up,
and Reset restores the failure. Only copying Git output uses the clipboard.
This visual prototype needs no CLI command and leaves the shared callout alone.

## Kanban task covers

OS-3380, `/playground/task-covers`. Select an episode and right-click an
image in Resources or open its menu to set a cover. The task menu removes
the cover and keeps the image. Resources shows each original aspect ratio.
Cards scale the image proportionally and crop from the center to fill
the 16:9 frame without empty bars. A phone
opens the task in a drawer. Reload resets this local UI demo, so it needs
no CLI command.

## Task thread setup

OS-3404. The composer at `/playground/task-thread-setup` accepts a message before
setup. Send opens the New Thread setup instructions in a dialog. Closing
the dialog or completing setup keeps the draft for the user to send.
Comments work independently. Setup and sends are simulated. The shipped behavior
is in [cli-no-profiles-onboarding.md](cli-no-profiles-onboarding.md#task-thread-composer).

## Assistants

OS-3233, `/playground/assistants`. Open a private conversation by picking
an assistant from the searchable list. The [project sidebar](playground-single-project-sidebar.md)
starts as an icon rail. Expand it from the brand button to switch projects.
The header holds the Rows and Cards switch and the create button, followed
by a separate search row. Rows opens by default with 14 px above and below
the content. Cards restores the inset rounded layout and larger avatars.
Switching preserves the selected conversation, drafts and search.
Pinned and Unpinned use the same collapsible sections as the Issues browser.
Search across both groups in one list. On phones the list opens first, with
pinned shortcuts at the top. Back returns from chat to the list.

Each assistant has one conversation. Use the thread message components
and footers with Copy, Side chat and message actions. Side chat opens
under its reply and keeps its own draft, history and next-run model.
There is no Fork command. Open the release note or edit, approve or skip
the proposed question for Maya. Only the question would be shared.

Choose a profile once at creation. The first send locks the provider.
Settings and both composers offer only models from that provider afterward.
Changing the composer model or reasoning effort applies to the next send.
If the first send changes provider, its model becomes the compatible default.
Both chats use the thread composer's input and footer layout. Below the
message, group + and the model picker on the left and put Send on the
right. Choose reasoning effort inside the model picker. The + menu can
attach local files, tasks or pull requests.
The demo keeps attachment names in memory and never uploads files.

The thread sidebar has Tasks and Settings tabs. Tasks uses the shared add row
and a recurring section for scheduled work. Settings has an avatar
button, name field and pin toggle on one line, with full-width separators
between sections. The profile stays read-only. Below model and effort,
use the Prompt and Memory tabs to edit AGENTS.md and MEMORY.md in the shared
Agents editor. Both files update locally as you type. Chat reads and
appends to the same memory document. Expand sits beside the mode switch
in the editor toolbar. It opens a wider dialog on desktop and hides the
other settings on mobile.
Choose from Portraits, Critters and Dev kit. The two pixel collections support
custom colors. Mobile creation and sidebar panels use drawers. Project data
resets on reload. Replies and schedules are simulated. No CLI command.

## Artifact threads

OS-3268, `/playground/artifact-threads`. This local mockup explores opening
a conversation beside a Markdown artifact. The title menu switches threads.
The standard thread composer shows the artifact pill and keeps a draft per
thread. Select document text for Add to chat. Comments opens the existing
artifact comments rail in place of the thread. Send all to thread in its
header appends the review, including replies and resolved comments, to the
active draft and switches back to the thread.

Send "Rewrite the introduction" to simulate an agent editing the document
directly through the CLI or MCP. The conversation has no approval card.
On small screens either rail replaces the document until closed. Reload
resets the demo. No live agent, persistence or new CLI command. The task's
Plan tracks decisions for the shared panel and future task-list host.

## Personal inbox and project navigation

At `/playground/personal-inbox`, Inbox and Assistants span organizations.
The icon rail opens personal tools, organization views and project shortcuts.
The organization menu restores the last view. Collapse the wider panel to
work from the rail. Expand projects independently to reach their lists.
The sun or moon switches the preview theme. The wider sidebar shows messages,
assistants, organization navigation or one project's tools and pinned lists.
Jump to opens with Ctrl+K or Cmd+K. Search across organizations, projects
and lists. Arrow keys move the selection and Enter opens it. The task view
filters by assignee or completion. All projects restores expanded groups.
On phones a menu opens
the rail and navigation together. Replies and task changes reset on reload.
This visual prototype has no CLI or live connections.

## Mobile navigation

At `/playground/mobile-navigation`, a phone opens to Tasks. A wide screen
shows Tasks, Threads and an open conversation sharing the same sample data.
A floating, monochrome toolbar groups Tasks, Threads, Create, Search and
More. Icons have accessible names. A pill marks the current view. Create
offers both a task and a thread. Switch projects by tapping the project name. More
includes Notifications with the project's unread count. Inbox is a separate
planned feature.

Switch lists directly above the task cards. Filters holds Active, Mine and
Done. Task details show Status, Priority, Assignee and List under the title.
More in the divider above the description reveals Type, Label, Due date,
Repeat, Tags and Created. Less hides those rows and keeps any edits.
Due dates appear only in task details to leave room for progress on cards.

Threads has Active, Pinned and Done views. The conversation menu controls
pinning and completion independently of the agent's run status. The composer
names the agent.

On a task, Start a thread stays at the bottom and opens the composer for
that task. The comment button opens a text field in its place. Closing the
field keeps the draft. Sending a comment restores the thread button.

Back returns to the previous screen. Comments and replies keep their drafts
when switching between a task and its thread. Reload resets the demo. This
Playground proposal needs no CLI command and leaves the
[mobile bar](mobile-bottom-nav.md) unchanged.
