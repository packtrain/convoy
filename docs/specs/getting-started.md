# Getting started

OS-3228. Setup that a user can continue from inside a project, after or without
the [first-run wizard](onboarding.md). A card in the sidebar and an entry under
Help & resources open the same popup. Each of its actions closes the popup and
opens the page where the user completes it. The popup itself has no forms or
nested screens.

Code: `components/blocks/getting-started/` (card, popup, project lookup),
`lib/getting-started/actions.ts` (which actions a user gets, and where they
go), `components/blocks/sidebar/help-menu.tsx`. Prototype:
[playground-onboarding.md](playground-onboarding.md), the
Guide design.

## Card

- Sits at the bottom of the expanded sidebar, above Organization settings. The
  collapsed icon rail hides it. On mobile it is at the bottom of the menu
  panel.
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
| Organize | Task sections | `LIST_MANAGE` | The List grouped by section, with its "Add section..." row |
| Organize | Board view | Everyone | The List as a board |
| Organize | Recurring tasks | `TASK_UPDATE` | The List; Repeat is set on a task |

- GitHub actions are hidden when the deployment has no GitHub App, and once
  the repository and the user's account are both connected.
- A group with no actions is hidden.
- The three Organize actions keep the List on screen. The archived page opens
  the default List.
- Set up shows skeleton rows until CLI profiles and GitHub status load. Those
  queries run only while the popup is open.
- User settings has no route, so Add another machine opens the dialog in place.

## Help & resources

- A row above the profile in the sidebar, replacing the Keyboard shortcuts
  row, and the same row in the mobile menu panel. The task list header has no
  help control.
- The menu opens to the right on desktop and upward on mobile: Getting
  started, Keyboard shortcuts, then Documentation, Send feedback and What's new
  in a new tab.
- Getting started works after a dismissal and does not bring the card back. It
  is left out when the organization has no project to set up.
- `?` still opens the shortcuts sheet
  ([keyboard-navigation.md](keyboard-navigation.md)).
- Closing a dialog opened from the menu returns focus to the row.

## CLI

No `convoy` command. The popup only links to pages, and the CLI already covers
the actions behind them that agents need.
