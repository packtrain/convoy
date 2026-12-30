# First-run setup

OS-2927. A new owner names their organization and first project at
`/onboarding`. Then they either open the empty Inbox or connect a machine and
ask a coding agent to plan three starter tasks. The project works without a
CLI or an agent; both later steps are optional. Setup continues inside the
project through [Getting started](getting-started.md).

Code: `components/blocks/onboarding/` (UI, entry `OnboardingWizard`),
`lib/onboarding/` (prompt text, target and agent lists),
`users.core.{getSetup,linkSetupThread,finishSetup}`.

## Who sees it

- [Desktop enrollment](desktop-onboarding.md#sign-in) calls `users.core.store` at the callback and creates a workspace only after folder confirmation.
- `users.core.onboard` creates the starter organization, owner membership,
  project, project-admin membership and Inbox, and sets
  `users.setupProjectId` to the project. Setup is open while that field is
  set. Existing users never get it.
- `onboard` returns `setupPending`. `/auth/callback` opens `/onboarding` when
  setup is pending and `redirect_url` is missing or only an entry path (`/`,
  `/o`, `/o/`). A deep link (invite, `convoy login` approval, a task URL) wins
  and leaves setup open for the next sign-in. Nothing else redirects to
  `/onboarding`, so settings and CLI authorization pages never loop.
- Accepting an invitation ends setup, also when the user was already a
  member: they joined a team instead.
- `users.core.getSetup` returns the organization (`_id`, `name`, `slug`),
  project (`_id`, `name`, `alias`) and, once linked, the setup thread's
  `threadId`, or null when setup has ended, the project
  is gone, or the user lost `project:update` or `org:update`. `/onboarding`
  sends a null result to `/o/`.
- `users.core.finishSetup` ends setup (clears `setupProjectId` and
  `setupThreadId`) and is a no-op once it has. Skip and Open project now call
  it; a finished run does not.

## Welcome to Convoy

- Prefilled with the stored names (`<name>'s Organization`, `My First Workspace`,
  `MFW`). The prefix follows the project name (`generateAliasFromName`) until
  the user types one; Auto restores the suggestion.
- Continue saves only the fields this tab edited since its last save, so an
  untouched tab never writes back over names another tab saved. It uses the
  regular mutations, alias
  first: `projects.core.updateAlias`, `projects.core.update`,
  `organizations.core.update`. Their validation, permissions and conflict
  messages apply; a refused save shows inline and stays on the step. The
  fields are locked while saving, so the saved names match the drafts. The slug
  never changes. The records are updated in place, never created again.
- The desktop preview shows the organization in the account footer, the
  project in the sidebar and header, and the prefix in sample task IDs. Sample
  rows show only name, ID and status, and are never saved.

## Connect your machine

- Steps: `cd "/path/to/your/project"` (the user replaces the path),
  `npm install -g @useconvoy/cli`, then the method's command and this
  deployment's `NEXT_PUBLIC_CONVEX_URL`. Every value has a copy button. Where
  the clipboard API is missing (a plain-HTTP origin other than localhost), the
  button selects the value and copies the selection with `execCommand`. If that
  fails too, the value stays selected and a toast says to press Ctrl+C. The
  login prompt and the TUI accept only HTTPS, but `convoy login --url` skips the
  prompt's check. So an `http://` URL (the self-hosted default,
  `http://127.0.0.1:3210`) makes the Terminal command `convoy login --url <url>`,
  and the TUI method warns to use Terminal or serve HTTPS. A missing URL gets a
  warning to skip.
- **Terminal** (default): `convoy login` asks for the Convex URL, opens the
  browser for approval, then asks for the project, profile name, profile key
  and folder, saves the profile and connects.
- **TUI**: `convoy tui`, Local → + Add project, the URL and an API key typed
  locally, then link the project, enter the full path of the step 1 folder,
  choose Reuse existing directory and register. The walkthrough types that same
  absolute path; a relative one would resolve to a child folder. The API keys link
  opens user settings in place.
- The walkthrough on the right matches the method; switching restarts it.
  Pause, Replay, timeline click or drag and arrow keys seek. Reduced motion
  starts at the end. Playback never counts as a connection.
- Status comes from `cli.profiles.listByProject`: only the signed-in user's
  profiles in this project. Checking; waiting (no online profile with a
  folder); offline (the newest profile's name, last connection and
  `convoy connect --profile <key>`, without `--profile` when the key doesn't
  match the profile-key grammar, so nothing unsafe lands in a shell); connected
  (machine, with the folder in an (i) popover); or a
  choice when several online folders exist, labeled with the host when it
  differs from the machine name. A target is an online profile's configured
  folder (worktrees and detected repos excluded) on its current connection:
  its key includes the hostname and session start, so another host taking
  over the same profile and path is a new target. The waiting state is one
  line. Its (i) popover says to check the terminal: the CLI needs an
  installed, signed-in coding agent before it connects. Continue needs a
  target. Continue records that folder. A sole one was picked for the user, so
  the thread starts at the machine's
  [default working directory](cli-thread-drafts.md#default-working-directory):
  the folder's only repository, if it has just one (OS-3393).
  Skip for now ends setup and opens the project.

## What are you building

- The right side is the real new-thread composer (`ThreadComposer` with
  `useNewThreadComposer` and `useCreateThreadSubmit`, as in the quick-thread
  dialog), inside a "New thread" frame. Every control works: working
  directory, agent, model, mode, worktree, attachments. Entering the step sets
  its working directory to the folder confirmed on Continue.
- The left side mirrors the composer. "Coding agents on <machine>" (the folder
  in an (i) popover) lists the agents the composer's machine reports
  (`availableClis`), limited to `SETUP_CLI_TYPES` in selector order. Picking
  one sets the composer's agent, and the composer's agent selects the radio. A
  sole usable agent is preselected. A
  runtime that reported `login: "signed-out"` is disabled with its login
  command. Separate states for loading, no agents, and the machine going
  offline.
- Goal: 1–500 characters, with Use example. The heading has no subtitle. The
  goal writes `buildSetupThreadPrompt` into the composer. Editing the composer
  replaces the message and locks the goal and Use example while the edit has
  text. Emptying it unlocks them, and the composer follows the goal again.
- **Create tasks with [agent]** submits the composer's message, the same as
  its Send. It needs an online machine, a usable agent and a goal or an edited
  message, and never runs on its own. Below `lg` there is no composer: the
  button sends the prompt built from the goal on the draft's defaults.
- The draft is the thread key `onboarding` in a draft store keyed by the
  organization and project ids, which Continue's renames don't change.

### First thread

- The thread is a regular `cli.threads.core.create` thread: the user's choices
  of mode, model and folder apply. Its title comes from the message.
- After create, `users.core.linkSetupThread({ threadId })` stores it in
  `users.setupThreadId`. It requires open setup with no thread linked yet
  (`SETUP_THREAD_ALREADY_LINKED`), and a thread the caller started in the
  setup project (`SETUP_THREAD_NOT_IN_SETUP`). A second tab's thread stays a
  normal thread; the first link wins.
- The built prompt leads with the ask: create three tasks in the named project
  for the goal, one concrete step each, without implementing them or touching
  files. The CLI steps follow at the bottom: `convoy tasks list --project
  <projectId>` first (on retry, create only missing tasks), then
  `convoy tasks create --project <projectId> --name "<name>"` for each.
  Tasks land in the default List, the Inbox. A failing command's output is
  reported, and the reply lists each task's ref and name. The prompt holds no
  credentials.
- The write path needs no MCP. The bridge puts a `convoy` shim on the agent's
  `PATH` ([cli-thread-agents.md](cli-thread-agents.md#reply-attachment-delivery-os-2091)),
  and the command authenticates with the bridge's saved profile: by
  `CONVOY_PROFILE`, or by matching the working folder. `threadAttributionArgs`
  attributes the tasks to the thread.
- The no-file-change rule is an instruction, not a sandbox.

## Finish and recovery

- While a thread is linked, `/onboarding` shows it: the real thread
  (`ThreadMiniPreview`, messages, approvals and composer) on the right, or
  under the left column below `lg`. The left says the agent is planning, and
  **Open workspace now** ends setup and opens the Inbox. A refresh, or the next
  sign-in, comes back to the thread.
- When the thread reaches `completed`, the left says "Your tasks are ready".
  The wizard never redirects on its own: **Open workspace now** ends setup and
  opens the Inbox. `waiting_input` (the agent asked the user something) and an
  approval mid-run (still `streaming`) keep the planning copy.
- A failed run (`failed`) keeps setup open and the tasks it created. The left
  says so; a reply in the thread retries.
- Back keeps every draft. A refresh keeps the saved names and restarts at the
  first step unless a thread is linked. After skip or finish, `/onboarding`
  redirects away.

## Layout

One centered card, up to 1240px wide with a target height of 840px, composer
background and soft border; it scrolls on short screens. Form on the left,
live preview on the right. Below 1024px only the form renders. Both themes,
keyboard only. No laptop frame, coach marks or tour.

Pick one of Alpine, Coast, Valley, Night, Canyon or Forest at random per page
load. Show the landscape above the welcome form and its 48px pattern above
every later step, including a resumed thread. Leave at least 24px above the
logo on those steps. Back, edits, live updates and theme changes keep the same
scene. Light mode uses crisp contour layers and dark mode a soft fade into
the current surface. Keep the preview plain. No art picker or theme switcher.

## CLI

No `convoy` command: this is a browser first-run flow. CLI users get the same
result from `convoy login` and `convoy tasks create`.

## Error messages

| Constant | Message |
|---|---|
| `SETUP_NOT_OPEN` | Setup is already finished. Open your project to continue. |
| `SETUP_THREAD_ALREADY_LINKED` | Setup already has a thread. Open it to continue. |
| `SETUP_THREAD_NOT_IN_SETUP` | This thread isn't yours or isn't in your setup project. |
