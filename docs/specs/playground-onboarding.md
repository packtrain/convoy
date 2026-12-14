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
