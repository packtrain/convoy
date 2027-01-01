# CLI Thread Context Selectors Specification

This document defines behavior for thread composer context selectors:

- working directory selector (profile + path)
- CLI selector (includes Claude model submenu)
- mode selector reference links

## Related Specs

- Runtime architecture and ownership: `docs/specs/cli-runtime-architecture.md`
- Draft persistence and resolution: `docs/specs/cli-thread-drafts.md`
- Mode behavior: `docs/specs/cli-thread-modes.md`
- Claude model behavior: `docs/specs/cli-thread-model-selection.md`

## Trigger Interaction Requirements

- Selector triggers must show `cursor-pointer` when enabled.
- Selector triggers must show `cursor-default` when disabled/locked.
- Disabled/locked selectors use muted foreground styling.
- Hovering or focusing the working-directory selector trigger for 500ms opens
  the selected CLI profile's read-only details card without opening the
  dropdown, editable or locked, so the new-thread composer matches the thread
  page (OS-2253). While the dropdown is open the card stays closed, and focus
  returning to the trigger after the dropdown closes does not reopen it.

## Mobile: Selectors Open as Bottom Sheets (OS-2952)

Below 768px, every composer selector opens a bottom sheet (`MobileSheet`)
instead of a dropdown, since dropdowns and fly-out submenus ran off a phone
screen. The trigger is the same; it announces `aria-haspopup="dialog"`.

- The plus button opens the attachment menu in a bottom sheet. It offers the
  same actions as desktop and hides the file shortcut hint. Choosing an action
  closes the sheet and runs the action once.
- Mode, Agent and CLI/model use `SheetMenu`
  (`components/blocks/mobile/mobile-sheet-menu.tsx`). A submenu becomes a
  page with a Back row that names it. Hosts that pass their own Radix items
  (the workflow lane menu) keep the dropdown.
- Working directory, Start in, Base branch and Workflow are cmdk menus built
  on `ModelSelectorDropdown`, which opens its content in the sheet on mobile.
  Rows grow to touch height, and the list scrolls with the sheet instead of
  its own 18rem cap.
- Each selector closes on the same picks as its dropdown. The sheet never
  focuses its search on open, so the phone keyboard stays down.
- The Plan-mode hotkey hint is hidden on mobile.
- No CLI command: this changes how the pickers look, not what they do.

## Highlight on open

Working directory, Start in, Base branch and Workflow open with the selected
row highlighted, so the highlight and the check mark agree. With nothing
selected the first row is highlighted. Hover and arrow keys move it from there.

## Working Directory Selector

Code: `apps/web/components/blocks/thread/working-directory-selector/`. Its
`index.ts` exports the selector and its profile type. `places.ts` holds the
naming and grouping rules below.

The redesign (OS-3341) changes only how the menu shows folders and machines, so
it adds no CLI command.

### Trigger Text Rules

- The folder comes first, then a middle dot and its machine: `web · Sandbox`.
  When the folder needs its parent to tell it apart, the trigger shows that too:
  `web in client · Sandbox`.
- A team machine with several repositories and none selected reads "Choose a
  repository · Build box" (OS-3393). Any other missing folder reads "Select
  working directory".
- The folder label is the same in an editable and a locked selector, so the
  trigger does not change width when sending disables it.
- A thread in a worktree shows its repository. The branch chip next to it names
  the worktree.
- The trigger's title and accessible name are the whole path and the machine's
  full name: `acme / new-app / feat/x on MacBook-Pro.local`, with the load level
  after it when the machine is busy or overloaded.
- When the bar is short of room, the machine name shortens before the folder.
  Both are cut in the middle, so the end stays visible. Worktree labels often
  share a long prefix (`feat/os-2289-…`) and the end is what tells them apart.
  Branch labels in the bar truncate the same way.
- In a narrow composer bar (`@container/composer-bar` below `@lg`), the machine
  is hidden (OS-2144). The trigger is capped at 9rem there, except for the
  two placeholders, which truncate only when the bar is full.

### One Row per Place

A place is one folder or repository on one machine. Each has one line: status
dot, folder, check mark if it is selected, and the machine at the right edge.

- Selectable profiles are always scoped to the authenticated user. Teammates'
  profiles, machines, paths, and runtime metadata are not returned by the
  project profile query and never appear in composer selectors.
- **Groups.** "Your machines", then "Team machines", then offline folders. A menu
  with a single row has no heading.
- **Offline.** Folders on offline machines sit under an "Offline (N)" row at the
  bottom. N counts its rows: folders, and offline machines not set up here. It
  starts closed, and open when the selected folder is offline or nothing is
  online. Search looks in it either way.
- **Machine name.** An environment's name, else the profile's. A container whose
  name is only its ID shows its profile key. A trailing `.local` or `.mynet` is
  left out unless two machines would then read the same. The machine shortens
  before the folder does, and every row ends at the same right edge. The hover
  card has the full name.
- **Same folder name twice on one machine.** Each row adds the shortest parent
  path that tells it apart: `web in client`, `web in internal`. Two containers
  can hold the same path, so those rows show their profile keys instead.
- **Repositories.** See [Picking a repo](cli-multi-repo-projects.md#picking-a-repo).
- **The selected place always has a row**, even when the menu would not offer it,
  such as a folder that has only one repository. Threads, drafts, defaults and
  recurring tasks that point at it keep their folder until the user picks
  another. Picking the row that is already checked changes nothing, so it keeps
  a thread in its worktree.
- Worktree path entries (`kind: "worktree"`) are never listed. They are selected
  through the base-ref selector (see `docs/specs/cli-worktrees.md`).
- **Overloaded** shows in red before the machine name. The row stays selectable.
  Numbers are in the hover card, and in the row's accessible description.
- **Machines not set up here** are rows with the machine's name on the left and
  "Set up", "Setting up…", "Waiting" or "Setup failed" at the right edge. Two
  machines with one name show the last five characters of their environment IDs.
  A machine with a setup under way stays in its group while it is offline.
- **Hover card.** Hovering a row for 500ms opens a read-only profile details card
  with connection status and timing, hostname and profile key, created and
  last-connected timestamps, detected agent runtimes, configured working
  directories and load. Offline runtime data is labeled as last detected.

In the task thread composer, a project with no CLI profile opens the
[setup dialog](cli-no-profiles-onboarding.md#task-thread-composer) from this
button instead of the menu.

### Search and Keys

- Search matches folder, path, machine name, hostname and profile key, and "team"
  for team machines. Several words must all match. With no match, the menu says
  "No folders or machines found" and offers **Clear search**.
- The selector filters the rows itself and turns cmdk's filter off, since cmdk
  reorders groups by score.
- The arrow keys move the highlight, Enter picks, Escape closes and returns focus
  to the trigger. Tab reaches the (?) button and **Manage machines**. The
  selected row says "selected" to screen readers.
- In the phone drawer every row is 40px high.

### Manage Machines

**Manage machines**, below the list, opens personal settings on
[Environments](cli-user-environments.md#settings), where an environment is
renamed or deleted. One project's profile is renamed or deleted in
[CLI profiles](user-settings-profiles.md), which Environments links to. The menu
has no Rename or Delete of its own. The dialog loads on first use, because
settings imports the composer.

### Sending Without a Working Directory

A new thread needs a connection and one of its folders. When either is
missing, Send keeps the message in the composer and shows an error toast
that says how to fix it:

- No connection selected: "Pick a connection to send this message."
- The connection has no folders: "This connection has no folder to work in.
  On its machine, run `convoy connect --repo <folder>`, then send again."
- The connection has folders but the selected one is gone: "Pick a folder
  in the connection menu, then send again."
- A team machine has repositories and none is selected: "Choose a repository,
  then send again." The menu opens too, on that machine's rows (OS-3393). An
  older draft that points at the folder holding the repositories gets the same
  message instead of the server's refusal. Starting a workflow does the same.

The composer stays editable without a folder. Only a missing connection
disables it.

While a machine is being set up, see
[Managed setup](cli-user-environments.md#managed-setup). When a setup started
from the menu ends, its machine is selected at the
[default working directory](cli-thread-drafts.md#default-working-directory), and
again once the repositories arrive, unless the user picked another folder. A
computer that could be set up never replaces "Choose a repository" on the
trigger.

### Profile Rename Rules

Rename and Delete are in personal settings → CLI profiles. Rename is also in the
sidebar's Connected CLIs.

- Rename opens a popup dialog for the selected profile.
- Saving a non-empty name stores the trimmed value.
- Saving an empty name resets using fallback order:
  1. profile hostname
  2. profile key
- If both hostname and profile key are unavailable, save is rejected with a user-facing error.

### Profile Delete Rules

- Delete opens a destructive confirm dialog for the selected profile.
- Confirming delete soft-deletes the profile and removes it from active profile/path selectors.
- Delete does not remove existing threads or messages.
- Existing thread detail can continue rendering a deleted profile name/path from thread-scoped reads and existing thread path snapshots.
- Deleted profiles are not returned in the normal selectable profile list APIs.

## Composer Context Bar (wide composers, OS-1218)

Every composer surface renders the **same single layout** (decided 2026-07-24,
OS-1377 follow-up): there are no compact/wide variants, no per-surface layout
props, and no viewport-conditional placement. `ThreadComposer` is the one
shared component; only content availability varies (e.g. no meters on a
new-thread composer, no agent selector on follow-ups).

- Context bar **above** the input (a muted wrapping strip visually attached to
  the input's top edge), in order: working directory selector, split
  environment + branch selectors (`WorkspaceSelectors`, see
  `docs/specs/cli-worktrees.md`), the read-only workspace summary
  (worktree/non-git paths), and the persona selector (or read-only persona
  chip on existing threads). The usage/cost/context-window meters render
  right-aligned in the same bar. The bar never wraps: chips shrink and
  truncate, and in a narrow bar (`@container/composer-bar` below `@2xl`,
  672px) the environment selector, workspace summary, persona selector, and
  workflow selector collapse to icon-only dropdowns, with the label kept in the
  accessible name and title. Below `@2xl` five labelled pills don't fit: the
  task sidebar's and a pull request's Activity composers truncated every label
  to a few letters. The 768px `/threads` composer keeps its labels. The persona
  selector on `No agent` and the workflow selector with no workflow picked are
  icon-only at every width. A picked
  agent or workflow keeps its name down to `@md` (448px inside the bar's padding), so a pick from the
  [`@@` menu](cli-composer-file-mentions.md#thread-settings-os-3446) shows.
- Neither the bar nor the footer may widen the composer's host. Both carry
  `[contain:inline-size]`, so a long label truncates instead of pushing the
  thread column past a phone viewport (OS-2144).
- The bar is an inset muted strip stacked flush above the input in normal
  flow — no negative-margin overlap behind the input (its background is
  translucent, so anything tucked behind it shows through).
- Read-only chips in the bar (workspace summary, branch chip) use the same
  text size as `size="sm"` button triggers (`text-[0.8rem] leading-4`).
- Started threads keep separate read-only environment and branch chips
  (OS-1988). Local checkouts retain the laptop icon and `Work locally` label;
  worktrees show the folder-git icon and `Worktree` label. The branch chip uses
  the detail query's canonical execution branch and updates when it changes.
  Clicking the branch chip copies the branch name to the clipboard.
  Creation seeds the local thread's branch from the draft scan, so sending
  the first message does not hide an already-known branch while the CLI starts.
  The first execution report replaces or clears that snapshot.
  Missing profile paths do not discard known thread metadata. See the
  workspace UI section of `cli-worktrees.md` for unknown-branch behavior.
- On the New thread page, the composer stays within the available width. Long
  links wrap in the editor so the send button stays visible on mobile.
- Footer toolbar keeps: attachment tools, `extraSelectorTools`, the labeled
  CLI type (model/effort) and mode selectors, and the send/stop control. The
  CLI type label truncates when the footer is too narrow for it. On mobile the edit-last-message
  composer passes `compact`, which renders both selectors icon-only (OS-2151). The footer
  never hosts the working directory, agent, base-ref, or meters.
- The top bar is suppressed when `hideWorkingDirectory` is set and nothing
  else would render in it (config editors).
- The queued-messages strip and interaction-request cards render in normal
  flow above the whole composer block; the context bar must stay in flow so
  they stack (no absolute positioning / upward overlap).

## Base-Ref Selection

- Every composer: the split environment + branch selectors in the context
  bar. Both edit the same `BaseRefSelection` value; the
  `baseRef`/`onBaseRefChange` props travel through `selectorsProps`.
- Shown only in new-thread composers (surfaces that pass `onBaseRefChange`)
  and only when the selected path has a `gitRemoteUrl`.
- Full behavior (rows, badges, rescan, remove action, footer controls, the
  disabled Cloud preview) is specified in `docs/specs/cli-worktrees.md`.

## CLI Type Selector

- Trigger label/icon reflect the currently selected CLI type.
- For `claude-code`, the trigger label is:
  - `Claude Code` when the selected model is `default`
  - the selected model label otherwise
- Claude model options are nested under a `Claude Code` submenu in the CLI selector.
- Claude submenu items do not show provider/model icons.
- When the selected online Claude profile exposes Claude provider metadata, the submenu uses provider-aware labels from the backend Claude runtime metadata in `apps/web/convex/cli/lib/runtimes/claudeCode/` and frontend selector metadata in `apps/web/lib/cli-runtime-ui/`.
- When runtime model metadata is missing, the submenu falls back to generic slot labels.
- The `Default` Claude submenu item shows an adjacent info affordance with tooltip copy explaining that it uses the user's Claude Code CLI default.
- Cursor rules match the shared trigger interaction requirements.
- A runtime the selected machine does not advertise in `availableClis` is disabled. A CLI build that doesn't know a runtime leaves its thread pending with no error, so this matters most for a new runtime such as Antigravity. Its favorites are disabled too (OS-3362). An empty list means the runtimes are unknown, and every runtime stays enabled.
- In locked thread-detail contexts, the CLI selector remains interactive so model/effort options stay reachable.
- In locked thread-detail contexts, the selector does not list CLI types at all: started threads cannot switch CLI, so opening the selector shows the active runtime's model/effort options directly as the top-level menu.
- If the locked runtime exposes no model or effort options, the selector does not open.
- In locked thread-detail contexts, the mode selector remains interactive for the next outgoing message.

## QA Checklist

- Enabled working directory trigger has pointer cursor.
- Disabled working directory trigger has default cursor.
- Enabled CLI type trigger has pointer cursor.
- Disabled CLI type trigger has default cursor.
- A runtime the selected machine doesn't advertise is disabled in the CLI type list.
- Claude trigger shows the selected model label when non-default.
- Claude submenu can render provider-aware labels like `Sonnet 4.6 (1M)` when the selected online profile reports them.
- Locked thread-detail selector opens the active runtime's model/effort menu directly and lists no other CLI types.
- Locked thread-detail keeps the mode selector editable.
- Every working-directory row, set up or not, ends at the same right edge.
- Two machines with a folder of the same name, and two same-named machines not
  set up yet, can be told apart.
- An offline machine is never first while another is online. "Offline (N)" opens
  by itself when the selected folder is offline.
- The "All N repositories" explanation opens on hover, with the arrow keys and
  from its (?), and covers no row and no link.
- A thread that points at a folder the menu no longer offers still shows it as
  selected.
- Working-directory trigger hover/focus opens the selected profile's details
  card without opening the selector, editable or locked.
- On a team machine with several repositories, a new thread asks for one: the
  trigger says so, Send opens the menu and the message stays.
- Single-option triggers show folder and machine, editable or locked.
