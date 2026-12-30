# Project pins

A signed-in user pins the projects they use often. The pins show as a grid of
tiles under the [project switcher](app-sidebar.md#project-switcher), one click
away, while the rest of the sidebar stays on the current project (OS-3416).
Pins belong to the user, not to a project or an organization, and keep one order
across organizations.

There is no `convoy` command or MCP tool. Pins only rearrange one person's
navigation in the web app, and the CLI already takes a project on every command
that needs one.

## Grid

- The grid sits under the switcher in the desktop sidebar and in the mobile
  menu, and scrolls with the rows below it. The first avatar lines up with the
  switcher's avatar and the icons of the rows below, and a full row ends the same
  distance from the right edge. 20 px separate it from Add task. With no pins,
  the grid and its spacing are gone.
- As many whole tiles as fit the width share each row. The next row starts at the
  left edge and keeps the columns of the first. In the icon rail the grid is one
  column.
- The current project's tile has the background of a selected sidebar row. The
  colored square has no border. Tiles show no unread state.
- Hovering or focusing a tile shows the project and organization names. The
  tile's accessible name is the same.

## Pinning

- Each project row in the switcher has a pin button, in the current
  organization's list and in another organization's submenu. The button keeps the
  menu and the page open. A new pin goes last.
- Hovering or focusing either part of the row highlights all of it. In the
  dropdown the arrow keys reach the button as an item of its own.
- A user can have 50 pins (`MAX_PINNED_PROJECTS`). At the limit, a new pin first
  drops the pins the user can no longer see, because they have no way to remove
  those.

## Opening a pin

- A tile links to the last page visited in that project in this browser, its
  query included. Without one it links to the project's tasks in the
  [default view list](task-lists.md#default-lists) and that List's view.
- When the page turns out to be gone, `NotFoundState` replaces it with the
  project's tasks. This happens only for the page a pin opened: following a dead
  link still shows "not found". The pin's link says so in its hash, which works
  in a new tab and after confirming to leave unsaved edits. On arrival the mark
  moves from the URL to the history entry, so it lasts for that visit only.
- Last pages are kept in `localStorage` under the auth user ID, one per project
  ID, without the organization slug and alias. A renamed project keeps its page,
  and a project that takes over an alias doesn't get the old one's. A stored page
  that leads outside the project counts as missing. A settings page is kept without its query, which can carry a half-finished
  sign-in. [Change requests](connectors.md#approvals) are not kept, since they
  expire.
- Projects picked in the switcher still follow
  [Switching projects](app-sidebar.md#switching-projects).

## Reordering

- Dragging a tile lifts it and shows a dashed slot where it would land, across
  rows too. Dropping saves the order once and opens nothing.
- Escape, or a drop more than 24 px outside the grid, restores the order.
- On touch, a long press lifts the tile, as on the Board, so a swipe still
  scrolls the menu.
- With a tile focused, `Alt+←` and `Alt+→` move it one place. A live region
  announces the new position, or the old one when saving fails.
- Tiles shown from the cache open their project, but can't be moved, pinned or
  unpinned until the order has loaded.

## Storage and loading

- `userPreferences.pinnedProjectIds` holds the ordered project IDs.
  `api.users.preferences.get` returns them, and the sidebar already subscribes to
  it, so a user without pins costs no extra read.
- `api.projects.pinned.list` resolves the tiles in one subscription, skipped
  while the user has no pins. It leaves out archived, deleted and inaccessible
  projects. Their IDs stay stored, so a project that comes back returns to its
  place.
- `pin`, `unpin` and `move` change the list. `move` takes the pin to land in
  front of, not an index, so hidden pins and changes from another tab keep their
  place. All three apply at once and roll back with a toast when saving fails.
- The last tiles and their order are cached in `localStorage` with the auth user
  ID. They show while the live result loads, then the live result replaces them,
  even when it is empty. The cache never grants access: the page behind a tile
  checks it.
- The tiles appear together with the switcher and the rows below. Until the
  current project has loaded, and in the organization's loading shell, each known
  pin is a placeholder in its place, even when the tiles are ready sooner.
- The placeholders are in the first paint, so the rows below don't move. The
  browser stores how many pins it showed last under a key without the user's ID,
  because the ID is known only once the auth provider has loaded. The server
  can't read that count. It sends every possible placeholder hidden, and an
  inline script shows the right number while the browser parses the page.
- Nothing is cached while a change is saving, so the cache holds only what the
  server confirmed. Damaged entries are skipped.
- Signing out clears the cache, the count and the last pages.

## Code

`components/blocks/sidebar/pinned-projects/` is the feature. Its `index.ts`
exports the grid, mounted in the sidebar and the mobile menu, and the pin button,
mounted in the switcher's rows. `lib/routing/last-page.ts` keeps the last pages.

`convex/projects/pinned.ts` has the functions. The order is a field on
`userPreferences`, which would normally put them in `users/preferences.ts`. They
return projects and check access to them, so they sit in the projects domain and
write through `userPreferencesRepo.ts`.
