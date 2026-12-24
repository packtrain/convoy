# Getting started

OS-3228. Setup that a user can continue from inside a project, after or without
the [first-run wizard](onboarding.md). A card in the sidebar and an entry under
Help & resources open the same popup. Set up and Delegate open the relevant page or settings dialog.
Organize opens a walkthrough over the popup.

Code: `components/blocks/getting-started/` (card, popup, project lookup),
`lib/getting-started/actions.ts` (which actions a user gets, and where they
go), `components/blocks/sidebar/help-menu.tsx`. Prototype:
[playground-onboarding.md](playground-onboarding.md), the
Guide design.

## Card

- Sits at the bottom of the expanded sidebar, above Help & resources. The
  collapsed icon rail hides it. On mobile, a single row above Help & resources
  opens the guide. It keeps the dismiss button and omits the harbor and
  description so more projects fit on screen.
- Shows for a user who created at least one project in the organization and
  has not dismissed it. It stays while they switch projects. A member who only
  joined projects opens the popup from Help & resources instead.
- Clicking it opens the popup. Closing the popup leaves the card as it was.
- The X dismisses it. The dismissal is one account preference,
  `userPreferences.gettingStartedDismissedAt`, so it holds on every device and
  in every project and organization. Creating another project does not bring
  the card back.
- The card stays hidden until preferences load, so it never flashes in after a
  dismissal.

## Popup

- Opens at the bottom left, above the mobile nav bar on a phone. A pixel art
  harbor follows the theme (day or night), and its boat moves with the
  selected group.
- It is about the project on screen. Outside a project it uses the last one
  opened, then the first in the list. Archived projects are never used.

### Actions

| Group | Action | Shown when | Opens |
|---|---|---|---|
| Set up | Invite teammates | `PROJECT_MEMBERS_ADD` | Project settings → Members |
| Set up | Connect your machine | `CLI_THREAD`, no CLI profile in the project | Threads, which shows the connect commands |
| Set up | Add another machine | `CLI_THREAD`, a CLI profile exists | User settings → Environments |
| Set up | Connect GitHub | `PROJECT_UPDATE`, no active repository | Project settings → Integrations → GitHub |
| Set up | Link your GitHub account | An active repository, no active linked account | The same page, which has the account row |
| Delegate | Project agents | `AGENTS_MANAGE` | Project settings → Agents |
| Delegate | Automations | `CLI_THREAD` | Project settings → Automations |
| Organize | Task sections | `LIST_MANAGE` | Create a section and change Group by |
| Organize | Board view | Everyone | Group board cards into columns and rows |
| Organize | Recurring tasks | `TASK_UPDATE` | Schedule a task and set up an agent thread |

- GitHub actions are hidden when the deployment has no GitHub App, and once
  the repository and the user's account are both connected.
- A group with no actions is hidden.
- Each Organize row opens a centered animation with sample tasks. Closing it
  returns focus to the row. Watching never navigates or changes project data.
  The examples follow the current theme and start paused with reduced motion.
  Use footage of the desktop app with sample tasks. Crop and zoom to the
  relevant controls. Keep the harbor in the guide only. Load the matching
  light or dark clip when a lesson opens. A theme change keeps the same step.
  Play resumes from a paused position in any step, including the last one.
  Replay appears only when playback finishes. When a control moves or its
  label changes, recapture both clips and check the caption timings.
  The last frame stays visible until the user replays or closes the walkthrough.
  - Task sections shows `#`, Space, a name and Enter in Add task, then the
    new section, View settings and the same tasks grouped by status.
  - Board view switches from List to Board, groups columns by Priority and
    rows by Status, then swaps the two and returns to List.
    See [Board rows](task-board-rows.md).
  - Recurring tasks opens a top-level task and clicks Does not repeat beside Repeat
    to open the schedule editor. It selects days and turns on Start a thread
    for every occurrence. The composer shows a sample CLI profile, working
    directory, Codex with GPT-6.3 Astra selected and a prompt. The clip stops at Make recurring.
- Set up shows skeleton rows until CLI profiles and GitHub status load. Those
  queries run only while the popup is open.
- User settings has no route, so Add another machine opens the dialog in place.

For new recordings, load the Convoy project skill `convoy-walkthroughs`.
It includes the renderer and timelines. The reference clips are
`apps/web/public/walkthroughs/sections-{light,dark}.mp4`.

## Help & resources

- A row above Organization settings in the sidebar, with no divider between
  them, replacing the Keyboard shortcuts row. The mobile menu panel uses the
  same order. The task list header has no help control.
- The menu opens to the right on desktop and upward on mobile: Getting
  started, Keyboard shortcuts, then Documentation, Send feedback and What's new
  in a new tab.
- Getting started works after a dismissal and does not bring the card back. It
  is left out when the organization has no project to set up.
- `?` still opens the shortcuts sheet
  ([keyboard-navigation.md](keyboard-navigation.md)).
- Closing a dialog opened from the menu returns focus to the row.

## CLI

No `convoy` command. The walkthroughs are visual examples. The CLI already covers
the actions behind them that agents need.
