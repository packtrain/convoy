# Desktop Onboarding (OS-1238)

Follow the [Desktop UX guidelines](../../apps/desktop/UX-GUIDELINES.md#onboarding) for step layout, copy and interactions.

## Playground

`/playground/desktop-onboarding` previews Convoy Connect. Welcome asks for the Convex
deployment URL. Continue in browser handles both sign-in and signup.
The preview validates the URL locally and simulates approval without contacting
the deployment. The preview toolbar switches between account types, and between a fresh Mac
and one [the CLI connected](#a-mac-the-cli-connected). After browser approval and agent
selection, new users name their organization and first project. The project
key follows the project name until edited. Existing users can select a
project or connect just the computer, skipping the folder step.

For a selected project, confirm the suggested `~/Documents/Convoy/<project>`
or use Change to pick a sample folder. Ready shows the project, folder and
agent. Open Convoy previews the configured project without another setup
prompt. With no project, Ready explains how to connect one later and Open
Convoy opens the app home. Folder choices persist per project until restart.
Start at login defaults to on. Only provider guides and the app home link
leave the preview. This playground change adds no CLI command because it
simulates setup without creating real projects or folders. The simulated browser lets you approve or deny the named Mac and return to Desktop.

The Installed menu in the preview toolbar simulates desktop detection.
With fewer than two installed agents, show Claude Code and Codex CLI.
Otherwise show the first two installed agents in catalog order. More agents
lists the remaining choices, installed ones first. Choosing one replaces the
second card and updates the setup guide and subsequent steps.

## Mac setup (OS-3154)

Desktop and the playground share the five screens in `SetupPanel`. Desktop uses
the dark theme, native title bar and folder picker. The playground adds the
window frame and simulation controls.

While a step is working, its main button shows what it is doing, such as
Connecting, with a spinner in place of the arrow.

Desktop opens setup on a fresh Mac. Closing the window destroys its webview.
Settings opens setup again until Desktop has a saved enrollment or a legacy
connection. See [Desktop](desktop-app.md) for the native menu and legacy profiles.

### Opening setup during development

Quit any running Desktop instance. From the worktree root, run
`CONVOY_DESKTOP_ONBOARDING=1 pnpm desktop:dev`. Tauri starts Vite and opens
setup even when Desktop already has profiles. This debug-only override
keeps saved connections running. If Desktop already has an enrollment,
setup stops before browser approval to protect that enrollment. Otherwise
setup uses the real CLI and can create a connection. Debug builds run
`environment desktop` through the checkout’s CLI for setup and resume.
Use `CONVOY_DESKTOP_CLI=convoy` to test the installed CLI instead.
Restart without `CONVOY_DESKTOP_ONBOARDING` to use Settings again.
Use the playground for a simulated walkthrough.
Return to Convoy Desktop in the browser does nothing for a `desktop:dev`
build, or opens an installed Convoy instead: macOS learns the `convoy-desktop`
link from an app bundle, which `desktop:dev` doesn't make.

### Sign in

Convoy has no hosted default. Welcome starts with a blank Convex deployment
URL unless the build supplies `VITE_CONVEX_URL`. Users can edit it before
sign-in or signup. Copy the CLI / Convex URL from Settings → API keys in
Convoy or use the deployment URL from the Convex dashboard. Accept bare
domains over HTTPS, `.convex.cloud` URLs and self-hosted HTTP(S) origins.
Keep the URL on Back and retry. Both browser forms let users switch between
signup and sign-in.

The user supplies only the Convex client URL. Keep it for enrollment, queries
and mutations. On submit, Desktop asks that deployment for its HTTP actions
origin through `appVersion.core.siteUrl` (`CONVEX_SITE_URL`). Use the same
origin for login start and poll. The CLI uses the same discovery for agent registration and MCP.
If discovery fails, Desktop can infer the HTTP address for a standard
`.convex.cloud` host or a self-hosted deployment on port 3210. For other
hosts it stops and suggests the original Convex URL. Only an explicit
discovery response can select the same custom host for both services.

Welcome has one Continue in browser action. Show Connecting until the
browser opens. Users can switch from sign-in to signup there without losing
the pending approval. Workspace membership determines the project step.

Login start returns a `loginUrl` built from the deployment's
`NEXT_PUBLIC_APP_URL`. Use its origin for sign-in, signup and the final project
link. Changing a custom domain requires no Desktop or CLI release. The
playground simulates discovery without contacting the entered host.

Desktop asks `convoy environment desktop` to check the local environment and
get the hostname before opening the browser. It leaves an isolated environment
alone. When this Mac already has a connection to that server, it stops and points
to Add to this app. Projects the CLI service runs with an API key are no
obstacle: they keep their key.

Start a shared Environment challenge with the existing verifier and polling
protocol in [CLI browser login](cli-browser-login.md). The auth redirect
carries the challenge and `desktop=1` through either form. The callback stores
the identity and opens approval. It leaves workspace creation to Desktop.
The browser shows the computer name and asks for explicit approval. Denial
or expiry lets the user try again. Polling resumes Desktop automatically.
“I’ve approved this computer” requests an immediate check of the same challenge.
The optional `convoy-desktop://return` link focuses the open window and
carries no credentials. Ordinary CLI approvals keep their terminal copy.

After successful polling, Desktop saves the approved environment key, server
and app origin in `~/.config/convoy/desktop-approval.json` (owner-only, 0600).
Reopening unfinished setup starts at Agent and checks installed agents again.
Back from Agent discards the approval so the user can change account or server.
Completing the connection removes this temporary copy. The CLI owns completed
enrollments. This window state needs no separate CLI command.

### A Mac the CLI connected

OS-3412, CLI 0.286.0. `convoy environment enroll` saves the same private record
Desktop does. When Desktop has no connection of its own and finds one, Welcome
says "Convoy already runs on this Mac" and names the computer. Add to this app
takes it over and opens [Settings](desktop-app.md#settings), without the browser
or the other setup steps: the user approved this computer when the CLI connected
it. With several connections the user picks one, and each shows its server. Use a
different Convoy server opens the URL form, and Back returns.

A Mac with `convoy connect` profiles gets the same question at launch, plus Not
now. Those projects work without it, so Not now opens Settings and Desktop
doesn't ask again. The offer stays on Settings → Overview. On a Mac whose
profiles Desktop doesn't run, Not now closes the window. Desktop saves the
answer by environment ID in `~/.config/convoy/desktop-declined.json`, so a
connection made later is asked about once too. Closing the window isn't an
answer. When the CLI can't list the connections, for example before 0.286.0,
Desktop opens Settings without the question and tries again at the next launch.

Without a saved connection, Overview has a Connect button that opens the URL
form, and Back returns to Settings. That is also the way to connect again after
signing out on such a Mac. Only one takeover runs at a time, also when the window
was closed and opened again meanwhile.

The texts name no CLI, profile or server unless the user has to choose between
servers. Settings lists projects that came from the CLI like any other.

- **Only this user's shared connections** are offered. Team and isolated
  environments aren't.
- **Taking over** asks the server for the computer's name and the address of
  the web app, then saves the connection as Desktop's and tells the service to
  allow [managed setup](cli-user-environments.md#managed-setup). It creates no
  key and registers no project. It doesn't turn on Launch at login, which is in
  Preferences.
- **Projects** the CLI added keep their profile, folder and key, and `convoy`
  commands keep working on them. [Settings](desktop-app.md#project-list) lists and
  manages them like Desktop's own. After a new browser approval, choosing one of them in
  setup skips the Folder step, registers nothing and shows its folder on Ready.
- **Deleted on the web.** Desktop says "This connection was removed in Convoy.
  Connect this Mac again." and opens the URL form with that server filled in. The
  saved record stays until a new approval replaces it, also when the user stops
  there. Without the record the service would run the projects on
  [their own keys](cli-user-environments.md#deleting). `check` and `connect` ask
  the server again and replace only a record it calls deleted.
- **An older server** doesn't send its web address. Desktop asks the user to
  update Convoy there.

The key stays with the CLI: the list and the answer contain the server,
environment ID and name. There is no new `convoy` command, because the CLI made
this connection and already has the commands to manage it.

### Agent

Check Claude Code, Codex CLI, OpenCode and Cursor CLI through the login shell.
Use the preview’s card order and More agents menu with these four choices.
“I’ve set up” checks the selected agent again before loading projects. Link to each
provider's official setup page and let the user check again. Continue with
an installed agent. Provider credentials and sign-in stay with the provider.

### Project

Desktop checks `appVersion.core.get` for `desktopSetup`. Older deployments
support connecting an existing project or skipping without clearing the web
wizard. If they have no active projects, Desktop checks organization membership
before offering Skip. Users with no memberships must first set up a project
in the web app and retry.

On updated deployments, use the personal environment key to read membership. Without a membership,
ask for the organization, project and key. Names have two non-space characters
at minimum and at most 60 characters. Suggest the web project's alias until
the user edits it. Keys have two to five uppercase letters or digits and
start with a letter. Recheck membership inside the creation transaction so
accepting an invitation cannot create a second workspace.

Members with multiple organizations choose an organization first, then one
of its active projects. Start with the first accessible project's organization.
Hide the organization picker for a single membership. Switching organizations
selects its first active project or disables Continue if there are none.
Both lists scroll within a fixed maximum height without scroll buttons.
Members choose an accessible active project or skip to Ready. Skip registers
only the Mac. It creates no project, profile or folder. Completing setup clears
any open web wizard.

### Folder

Suggest `~/Documents/Convoy/<project>`. Change opens the native directory
picker. Keep each choice when going back. Use the same compact card, border and spacing on Folder and Ready. Only Folder
has a Change button. Ready shows the agent icon instead. Keep the path
on one line with an ellipsis in the middle. Show the full path on hover and
pass it unchanged to the CLI. The CLI checks access and refuses
traversal, symlinks and nonempty suggestions. To use existing files the user
must pick the folder explicitly. A working directory does not isolate files.

### Ready

The CLI accepts JSON on stdin for `check`, `enrollments`, `adopt`, `folder`,
`connect`, `registered` and `resume`. `registered` answers with the folder of a
project the CLI added.
It stores the key in the standard private enrollment record and asks the
existing service to reconcile. It starts a background service only when
none is listening. A project uses shared registration with a stable profile
key derived from the server, environment ID and project ID. Wait for the
service to report an accepted heartbeat and, for a project, that it can run:
its worker is online, or sleeps until the first thread
([on-demand projects](cli-user-environments.md#on-demand-projects)).
No repository or terminal is required. Release builds expect Convoy CLI 0.273.0
or later on the login shell's PATH. Bundling it belongs to installer work.
With 0.277.0 or later, `connect` and `resume` also let the web app set up more
projects on this computer with one confirmation. That covers a skipped project
step and every later project. See
[Managed setup](cli-user-environments.md#managed-setup).

Back from Ready reviews the connected folder without registering it again.
After a skip, Back returns to project selection.

Desktop saves the computer, agent and optional project mapping without
credentials in `~/.config/convoy/desktop-enrollment.json`. Start at login
defaults to on and uses the app's LaunchAgent. On launch Desktop resumes
the matching enrollment through the same service. The native menu reads
the service's hello and status replies over the local socket, including
when the Mac has zero projects. Open Convoy opens the selected project or
the organization picker on the approval site's origin, then closes setup.

## Frontend

Real shadcn setup on the **base-rhea** preset (`shadcn init --preset b27GcrRo`;
radix-ui primitives, Inter Variable via fontsource, `tw-animate-css`). The app
is dark-only: `index.html` sets `class="dark"` and the approved charcoal
tokens live on `:root` in `src/index.css` (plus custom tokens `border-strong`,
`success`, `warning`, `faint`, `code`; `--radius: 0.5625rem`).

- `src/components/ui/` — shadcn-owned components. `button`, `input`, `label`,
  `switch` carry local edits for the approved design (charcoal `default`,
  added `quiet` variant + `pill`/`block` sizes, hairline bordered input,
  stacked label, success-green checked switch — `bg-primary` is a surface
  color here); re-adding them via `shadcn add` will clobber those edits —
  re-apply.
- `src/components/`: building blocks shared by onboarding and Settings, such as
  `drag-strip` (every screen needs one at the top) and `agents-manager`.
- Wizard under `src/onboarding/`; Settings under `src/settings/`.
