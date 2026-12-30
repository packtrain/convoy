# App Sidebar

## Header

- The expanded desktop sidebar header starts with a brand row.
- The brand row shows the Convoy text logo on the left and a Notifications bell
  beside the sidebar toggle on the right. The bell shows a red dot for unread
  notifications and gives the count on hover and to screen readers. It appears
  only with a current project in the expanded sidebar. Both icon rails hide
  the bell. G then I still opens the inbox.
- The brand row keeps the same fixed height in expanded and icon-collapsed
  states so the main navigation does not shift vertically during sidebar
  collapse or expand.
- The [project switcher](#project-switcher) sits under the brand row and stays in
  place while the rows below it scroll.
- Page-level headers and secondary sidebars do not render duplicate sidebar
  collapse or expand buttons. The app sidebar brand row is the canonical
  visible control.

## Current project

The sidebar shows one project (OS-3305, mockup:
[playground-single-project-sidebar.md](playground-single-project-sidebar.md)).
`useCurrentProject` (`lib/routing/use-current-project.ts`) picks it: the page's
project, else the last one opened in this organization, else the first in the
[canonical order](project-sidebar-sorting.md). An archived project is current
only on its own pages. The route's alias matches in any case, as the page
itself does. While a tab shows no project, opening one in another tab moves its
sidebar there too.

The mobile menu, the bottom nav bar, Getting started, notifications and the G
chords use the same hook, so they always agree with the sidebar.

There is no `convoy` command for this. It only rearranges navigation in the web
app, and the CLI already takes a project on every command that needs one.

## Project navigation

The user's [pinned projects](project-pins.md) come first, across organizations.
Everything below them is the current project's. From the top:

1. **Add task**, **Watch Tower**, **Threads**, **Artifacts** with the
   [pinned artifacts](project-artifacts.md#pins) under it.
2. **Settings** opens General. The hover and active highlights span the full row,
   including the two icon links on the right. Hovering an icon changes only
   its color. The shortcuts are
   Automations for people with thread access and Invite members for people
   who can add members. Invite members opens Members settings. The icon rail
   keeps only the Settings gear.
3. **Developer**: Pull Requests while the project has an active repository,
   Issues once an admin [turns them on](github-issues.md#turning-issues-on).
   The group is left out when it would be empty.
4. **Lists** shows the [pinned Lists](project-sidebar-pinned-lists.md).

- Rows follow the caller's project role
  ([read-only-viewer-ux.md](read-only-viewer-ux.md)).
- The mockup's Inbox and Assistants pages don't exist yet. Add task and Watch
  Tower take their place.
- Watch Tower is the project's. The organization route
  (`/o/{organizationSlug}/watch-tower`) still works but nothing links to it.
- Archiving and deleting a project live in its settings, under Danger zone. The
  project row and its `...` menu are gone.
- While projects load, placeholder rows hold each group's place. Without a
  project the sidebar shows only the header, the user's
  [pinned projects](project-pins.md) and the profile menu. The
  organization home (`/o/{organizationSlug}`) then shows the "No workspaces yet"
  centered panel with a primary "Create workspace" button, which needs the org
  `project:create` permission. Once a project exists the page redirects to it.

## Project switcher

- The trigger shows the current project's tile and name, or the organization's
  when there is no project. The icon rail shows the tile alone. While projects
  load, a placeholder tile and line hold their place.
- The menu opens below the trigger. From the top: the organization's name with
  Organization settings, its projects with a check on the current one, New
  project, the other organizations, New organization.
- Each other organization is a submenu of its projects. They are read when the
  submenu opens, so opening the menu costs one read per organization looked at.
  An organization without projects links to its home.
- Each project row has a [pin button](project-pins.md#pinning).
- Creating a project opens it.

### Switching projects

Picking a project opens the page on screen in that project
(`projectSwitchTarget`): Threads, Watch Tower, Artifacts, Pull Requests, Issues
or the same settings section. A page about one thing (a thread, an artifact)
opens its list. Task views, task pages, and pages the project lacks or the
caller can't open there go to the project's tasks in its default view list and view.
A settings section the caller can't open there falls back to General, as its
route does everywhere.

## Profile menu

- The footer trigger shows the avatar, the user's name, and the organization
  below it. The menu opens to the right of the trigger.
- From the top: the name and email, the user settings sections,
  [Help & resources](getting-started.md#help--resources), Log out.
- The settings sections are rows of the menu itself, in three groups:
  Preferences, Agent setup, Connections & development. A row opens the user
  settings dialog on that section.
- The dialog's own navigation has the same groups, order and names. Both read
  `USER_SETTINGS_GROUPS`
  (`components/blocks/user/settings/user-settings-navigation.ts`).

### Both menus

- On a phone each is a bottom drawer with the same rows (`NavMenu`). A submenu
  opens as the drawer's next page, with a Back row.
- Picking a dialog closes the menu first, then opens the dialog. Closing the
  dialog returns focus to the trigger. On a phone, closing the
  [user settings](mobile-bottom-nav.md#per-page-mobile-chrome-moved-out-of-the-bar)
  closes the app menu too.

## Environment Notice

- Non-production environments show a compact notice near the bottom of the
  expanded sidebar, above the profile menu.
- The notice uses a filled rounded card treatment without a visible border.
- The notice includes an icon-only dismiss button.
- Dismissing the notice only affects the current mounted session. The dismissed
  state is not persisted to local storage, cookies, or backend state.
- The notice is hidden in icon-collapsed sidebar mode.

## Getting started

The footer shows the Getting started card above the profile menu. See
[getting-started.md](getting-started.md).

## Sub-Sidebar Navigation

- Desktop routes may opt into a split sidebar mode with a temporary icon rail
  on the left and a wider sub-sidebar on the right.
- The temporary icon rail shows the same rows as icons, with their tooltips,
  whatever the persisted app-sidebar state.
- Split mode does not mutate the persisted app-sidebar collapsed state.
- The split layout uses the normal expanded sidebar footprint so page content
  does not shift when a sub-sidebar route is active.
- The Notifications inbox (`docs/specs/notifications.md`) reuses the same
  split layout but is state-driven, not route-driven: the header bell
  opens it without navigating, its back button only closes
  the panel, and while open it takes precedence over a settings sub-sidebar.
  Outside-click and navigation dismissal follow `docs/specs/notifications.md`.
  Sidebar controls stay mounted when split mode changes so a menu or dialog
  opened from the rail survives inbox dismissal.
  On mobile, the mobile menu's bell opens the inbox in the shared bottom
  drawer instead.
- Organization settings is the first sub-sidebar route group:
  `/o/{organizationSlug}/settings/general` and
  `/o/{organizationSlug}/settings/members`.
- The Settings sub-sidebar Back action links to `/o/{organizationSlug}/`.
- If the client has a remembered last project for the organization, Settings
  Back actions link directly to that project (avoiding the org-root redirect
  loader), resolving the project's stored default view the same way the
  project switcher does: List opens `/o/{organizationSlug}/{projectAlias}`, Board
  opens the kanban route. Until the project's settings have loaded, Back falls
  back to the bare `/o/{organizationSlug}/{projectAlias}` route.
- Clicking the Settings sub-sidebar Back action immediately exits split sidebar
  mode while the route transition finishes.
- The main sidebar's Settings row is active on the project's settings routes.
  Organization settings opens from the project switcher.
- The organization settings nav includes active sections for `General`,
  `Members`, `Projects`, `Prompts`, `Agents`, and `Skills`.
- Under [`Show unfinished items`](user-settings-developer-section.md#unfinished-items), the
  organization settings nav also shows disabled future sections: `Workflows`,
  `Task Templates`, and `Project Templates`. They do not render as links, and
  are hidden while the toggle is off.
- Mobile does not render the split sub-sidebar panel. Organization settings in
  the project switcher opens General, and the page's header switches sections.
- Mobile organization settings pages render the global bottom nav bar (fixed
  Tasks / Threads / + / Search / Menu slots; see
  `docs/specs/mobile-bottom-nav.md`). Section switching is a mobile-only
  header dropdown on the section title with the same section links and
  disabled future sections; there is no dedicated Back slot.
- Organization settings content is rendered by the routed settings pages. The
  old organization settings popup and footer popup launch buttons are not
  rendered.
- The General settings page includes the Danger Zone content below the general
  organization form.
- The General settings page uses a two-section settings layout: section title
  and description on the left, controls on the right, with the save action in
  the first section.

## Collapsed State

- In icon-collapsed desktop mode, the brand row shows the Convoy mark, with the
  current project's tile under it.
- Every row stays as an icon with a tooltip, Lists and project pins included, and the rail
  scrolls when they don't fit. Pinned artifacts,
  group labels and the unread count are hidden.
- Hovering anywhere over the collapsed sidebar fades the mark into the expand
  sidebar button.
- The collapsed brand row remains an accessible button for expanding the
  sidebar.
- Clicking collapsed sidebar background space expands the sidebar. Clicks on
  buttons, links, inputs, or other interactive controls keep their own behavior.
