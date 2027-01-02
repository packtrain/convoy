# Convoy Desktop UX guidelines

Read this before changing Desktop or a desktop playground screen. Design for
someone who wants an agent to work on their computer without opening a terminal.
They should be able to tell **which computer is connected, what is running and
which folder the agent can use**.

## Start with the closest screen

| Reference | What to copy |
| --- | --- |
| [Desktop onboarding](../../apps/web/app/playground/desktop-onboarding/page.tsx) at `/playground/desktop-onboarding` | Step layout, agent choices, project setup, folder confirmation and Ready |
| [Desktop Settings](../../apps/web/app/playground/desktop-settings/page.tsx) at `/playground/desktop-settings` | Landscape header, navigation, grouped rows, action placement and recovery |
| [Native menu](src-tauri/src/tray.rs) | Platform menu items, status and shortcuts |

The playground defines the visual direction. The [Desktop spec](../../docs/specs/desktop-app.md)
and [onboarding spec](../../docs/specs/desktop-onboarding.md) distinguish proposals
from shipped behavior. Check the relevant spec before adding an action. Leave
sample accounts, simulated operations, preview toolbars, fake window controls
and the background behind the window in the playground.

## Choose the surface

- **Menu bar or system tray.** Show connection health, active work and anything
  that needs attention. Keep Open Convoy, folder access, Pause or Resume,
  Settings and Quit easy to reach. Use native menus. Update status in place
  so a change never closes the menu under the pointer.
- **Onboarding.** Get one computer ready for its first task. Guide the user
  through decisions in order and show what will happen before they confirm.
- **Settings.** Manage this computer, its agents and the local folders it uses.
  Reopening Settings focuses the existing window. Closing it leaves the
  background service running and releases the webview.
- **Convoy on the web.** Open the relevant project, thread or account directly.
  Keep full conversations, team administration and project management there.
  Leave advanced runner configuration in the CLI.

## Give the landscape a job

Reuse the [onboarding scene](../../apps/web/components/custom/landscape.tsx)
and [Settings panorama](../../apps/web/app/playground/desktop-settings/landscape.tsx).
Keep crisp pixel edges, layered mountains, pines, water and the red cable car.
Use warm daylight in light mode and a moonlit sky in dark mode. Keep the
illustration in the window frame. Use ordinary text, controls and recognizable
agent logos in the work area.

During onboarding the car advances with the step. In Settings it travels slowly
while work runs and rests while idle or paused. A loop conveys activity only.
Never imply a completion percentage. Respect reduced motion, keep the scene
out of the accessibility tree and always write the status in text. Use a
dark fade behind white header text so it stays legible as the car moves.

## Onboarding

Use the wordmark and a short step indicator above one decision. Put Back and
one prominent next action at the bottom. Keep their positions stable across
steps. Preserve edits and folder choices when users go back or retry.

1. **Sign in.** Explain why the browser opens. Name the computer being approved.
   Return to the waiting window after approval. Offer Retry on denial or expiry.
2. **Agent.** Follow the onboarding spec for agent order. Show choices with logo,
   name, provider and a visible selection mark. Put the rest under More agents.
   Offer the official setup guide and a way to check again.
3. **Project.** Ask only for missing details. New users name their organization
   and project. Suggest an editable key and show a sample task ID. Stop
   regenerating the key after a manual edit. Existing users can choose a project
   or connect only the computer and skip the folder step.
4. **Working folder.** Show one folder with its name, full location and Change.
   Explain what the agent can read and edit. Suggest a project folder under
   Documents/Convoy and use the native picker to change it. Confirm access first.
5. **Ready.** Show the confirmed project, folder and agent together with the
   start-at-login switch. Open Convoy goes straight to that project without
   repeating setup. After a skip, confirm the computer connection and explain
   how to connect a project later.

## Settings

Keep the computer name, rename action, connection status, Pause or Resume and
Open Convoy in the header. Below it, use four icon-and-label tabs with an
underline on the active tab. Keep the account and Sign out in a quiet footer.

| Tab | Main group | Separate card below |
| --- | --- | --- |
| Overview | Current task, agent, project, elapsed time, View thread and Stop | Connected projects with Manage leading to Projects |
| Projects | Project names, local paths, status, recovery and row menus. Put Connect project beside the heading | Saved on this Mac, when a saved folder matches no project |
| Agents | Agent logo, name, version, setup status and the next available action | Preferred agent and its scope, “Used for new threads on this computer” |
| Preferences | Threads at once, start at login, notifications, keep awake and appearance | Default location for new workspaces and Change. App version, Diagnostics, View logs, background service version and Update service |

Use the same project row in Overview and Projects. Group related rows inside
one bordered card with hairline dividers. Give the independent setting below
the list its own full-width card. Match its outer edges, text inset, icon
column and control alignment to the list above. Keep one consistent gap between
cards. Avoid loose controls on the window background.

Give every project the same menu, whether Desktop, the web or the CLI connected
it. Put a separator before its last item, and color Disconnect and Remove as
destructive. Don't say in the row where a project was set up.

Align the right edges of **Working**, **Ready** and **Locate** before a fixed
overflow button column. Account for the button's internal padding. In the
missing-folder row, show a warning icon, “Folder missing” and an underlined
Locate action, all in that same right-hand column. Keep recovery visible even
when other actions move into the menu.

### Keep rows short

People scan these rows. Check every new string and state against this list:

- **A row never grows.** It holds a name, one line under it (a path or a short
  sentence), a status and its actions. Only a long path in a narrow window or an
  error may add a line. Nothing opens inside a row: no question, form or text.
  Thread titles in Activity are the exception: they wrap, and the icon and
  buttons stay at the top, where they sit in a two-line row.
- **Ask in a dialog.** The title names the action and the thing: “Change folder
  for Billing API”. Show values as labeled lines, never inside a sentence.
  “Current folder” and “New folder” each get their own line, with Choose… beside
  the new one so it's clear where that folder came from. Add at most two short
  lines of text below. Keep errors in the dialog.
- **Put explanations behind an (i) beside the label.** If a sentence tells how
  something works and people can act without it, it goes in the popover. If the
  choice has a result they wouldn't expect, one short sentence stays visible.
- **The status keeps its place.** Every state, problems too, shows at the right
  of the row, in two or three words. The reason goes behind an (i) next to it.
- **Leave out what the status already says.** Show a thread count only above
  zero, as in “Working · 1 thread”. A missing folder runs nothing, so it says
  “Folder missing” and no more.

## Visual reference

Use these measurements from the mockups as starting points at normal scale.
Let content grow with text size and platform controls. Reuse Desktop's local
components and theme tokens. Keep web-only imports in the playground.

| Element | Reference |
| --- | --- |
| Onboarding | 900 × 600 px, 40% landscape at left, 48–64 px horizontal form padding, 48 px primary action |
| Settings | 880 px wide, 176 px panorama, 32 px content gutters, 24 px vertical padding |
| Cards and rows | 16 px corner radius and card gap, 16 px horizontal and 14 px vertical row padding, 32 px compact actions |
| Type | Inter, semibold headings, 32 px setup title, 29 px computer name, 17 px section heading, 14 px labels, 13 px secondary text |
| Surfaces | Warm off-white with white cards by day, charcoal with slightly lighter cards by night. Use subtle borders and reserve the broad shadow for the window |
| Actions | Dark filled primary in light mode, light filled primary in dark mode. Use quiet outlined secondary buttons. Reserve red for destructive actions and failures |

At narrow widths, move the onboarding landscape above the form. Keep Settings
actions beside the computer name down to 720 px. Truncate long names. Let action groups
wrap inside their card. Keep status and recovery readable. If a list truncates
a path, make the full path available by keyboard as well as pointer before
the user confirms a change.

## State, language and recovery

- Describe the affected thing in plain language. Say “Choose a working folder”
  and “Show in Finder” or “Show in File Explorer”. Keep profile IDs, heartbeat
  details and raw errors in diagnostics.
- Separate computer health, task activity and project access. An online computer
  can be idle or have a missing folder. An installed agent may still need sign-in.
  Show Ready only when verified. Show unknown status and Check again when a
  check fails.
- Keep errors beside the affected row or field until resolved. Offer Locate
  for a moved folder and the system permissions action for denied access.
  Show a pending state during work and prevent duplicate submissions.
- Distinguish Pause for the computer, Stop for a task, Disconnect for a project
  and Sign out for the account. Name the affected work and explain what happens
  to local files before confirmation. Changing the default folder affects future
  projects only.
- Use native keyboard behavior, visible focus and accessible names for icon
  buttons. Return focus to the trigger after dismissing a dialog. Pair color
  with text or a symbol for every state.

## Before handing off

Compare the screen with the relevant playground reference in both themes.
Check a narrow window, long names and paths, keyboard navigation and reduced
motion. Exercise the states affected by the change, including empty, busy,
paused and recovery paths. Open every question and compare each row's height and
status position with its neighbors. For native work, verify that reopening the window
shows current state and closing it leaves no webview running. Follow the
[UI verification guide](../../docs/agents/ui-verification.md) for screenshots.
