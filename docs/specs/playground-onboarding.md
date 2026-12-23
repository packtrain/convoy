# Onboarding playground

OS-2927 explores signup at `/playground/onboarding`.
Center the form and preview in one rounded desktop card with the thread
composer’s background and soft border. The card is up to 1240px wide with a
target height of 840px. Allow taller content to scroll on short screens. Center the form in the
left column. On desktop, show a read-only Convoy task table on a
theme surface beside it. Show only task names, task IDs, and status in the table.
Below 1024px show only the centered form. Reflect the
organization in the account footer, the project in the sidebar and header, and
the prefix on example task IDs. Suggest the prefix until the user overrides it or
restores automatic naming.

On the first screen, switch between Alpine, Coast, Valley, Night, Canyon,
Forest, and no header without resetting the form. Keep all art in the form
column and leave the preview plain. The illustration fades to transparent
before the logo. Follow the waves in Coast and the treeline in Forest. Later
steps hide the switcher and repeat only the waves or ridgelines in a 48px strip.
In light mode, both sizes end in crisp layers that follow the landscape into
the white card. Keep the soft fade in dark mode.
Leave at least 24px between the pattern and logo. None hides both kinds of art.
Back restores the selection. A sun/moon button beside the art picker switches
the app between light and dark themes. Keep it on every step without resetting
the form or selected art.

Continue offers Terminal (`convoy login` with browser approval) and TUI
(`convoy tui` with a deployment URL and masked example key). Switching methods
changes the copyable command and restarts the desktop walkthrough. Both demos
start with `cd` into the project folder before installation and registration.
The terminal ends just above the Continue button, with playback controls below it.
Make this the first numbered instruction, with a path the user replaces. Keep
playground disclaimers out of the flow. Click or drag the timeline, or use
the arrow keys, to seek without changing the pause state. Replay starts at zero.
Show the current deployment’s copyable Convex URL beside the instructions on
desktop and mobile. Both walkthroughs paste that same URL at the prompt.
Reduced motion starts at the result. The playground never asks for credentials.
Choose a detected coding agent and describe a goal to preview the first thread.
Show the example tasks directly, without a review gate. Skipping either optional
step ends with an empty project. Back preserves drafts. Mobile shows the result
in the form, without the desktop illustration. Nothing persists or starts a thread.
There is no CLI command for this visual mockup.

## After the wizard

OS-3228. The Guide design shipped: [getting-started.md](getting-started.md).

In the Getting started playground, compare developers who skipped
machine setup, connected a machine or joined a project with GitHub configured.
An illustrated card above the account opens a gallery from the bottom left.
Offer personal GitHub linking in the invited
project. Keep project and task creation out of the gallery. Show editable
templates on the Agents and Automations screens. All changes stay in the
preview until reload. This visual prototype needs no CLI command.

Lead with a wide invitation card for owners. Give recurring tasks a card of
their own. Use Inter and the shared button styles. Draw a distinct subject for each action in its
header. Use the muted palette, layered silhouettes and paper texture of the
first wizard. The launcher shows a compass.
Closing the gallery leaves the illustrated card intact. Only the X on the
card dismisses it for the current preview scenario. Keep appearance
in the Inbox toolbar and omit the gallery footer.

Inside the dialog, cards share one grid with thin dividers. Illustrations
have square corners and meet the cell edges. Only the text and buttons
have padding.
Use a 3.25:1 image above the text or a 2.45:1 image beside it. Keep the
illustrations in color at 85% brightness and restore full brightness on
hover or keyboard focus. Show two groups of tasks for Task sections.

Try board view opens the sample Inbox grouped by status. Switch back to
the list from the toolbar. Both views reflect status changes and recurring
tasks. Keep keyboard shortcuts in the sidebar.

### Guide alternative

The preview toolbar switches between Gallery and Guide without resetting
the project. Guide opens at the bottom left. Group the same actions under
Set up, Delegate and Organize. Show a day or night harbor above them.
The boat moves when the selected group changes. Keep the launcher visible
after closing the guide, with its own dismissal button.
Align each leading icon with the top of its text block, even when the description wraps.

Both designs close when the user chooses an action. Open the destination
in the simulated project. Task sections opens the Inbox with an editable
section heading. Keep forms and back navigation out of the popup.

### Setup panel

Keep Gallery and Guide at their existing address. List the sidebar panel
separately at `/playground/getting-started-setup`. Feature invitations for
new projects and machine setup for invited developers. Group the other
actions by purpose. Each action closes the panel and opens its simulated
destination. Keep the sidebar card visible until the user dismisses it.

### Help & resources

In Gallery and Guide, place Help & resources above the sidebar profile.
On mobile, open the menu upward from the same row in the navigation drawer.
Keep the task header free of help controls. Getting started
reopens the active design even after dismissal. Closing it leaves the card
dismissed for the current preview scenario. Keep Keyboard shortcuts in
the menu alongside links to documentation, feedback and the changelog.
