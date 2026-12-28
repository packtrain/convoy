# CLI No-Profiles Onboarding Specification

This specification defines the thread-page empty state shown when a project has no connected CLI profiles,
and the dialog with the same instructions that the task thread composer opens.

## Trigger

Show this state when `hasProfiles` is false in the thread layout **and the
route is not already pointing at a thread**. `hasProfiles` is based only on
profiles owned by the authenticated user; a teammate's saved or connected
profile does not suppress onboarding.

A user whose computer Convoy Desktop connected sees the composer instead, and
sets the computer up from there
([Managed setup](cli-user-environments.md#managed-setup)).

The route check exists for read-only sharing (`cli-thread-sharing.md`): a
teammate opening a shared-thread link has no profile of their own in that
project, and onboarding would replace the thread they were sent. On a thread
route with no profiles the workspace renders full-width and the **sidebar is
suppressed** — its list is empty and its New-thread affordance cannot work
without a profile.

## Task thread composer

OS-3404. `TaskThreadComposer` (task Activity, the Runs popover, and the pull
request, issue and artifact composers) stays usable with no CLI profile, so the
user can write the first message right away. There is no setup hint above it.

- Send opens a dialog with the guidance blocks below, the same component the
  thread page renders. Nothing is sent. This applies to a selected workflow too.
- **Select working directory** opens the same dialog instead of its menu, which
  would have nothing to pick.
- When a computer Convoy Desktop connected is offered, the working-directory
  button keeps its menu, and Send opens that computer's setup popup instead and
  sends once it is ready
  ([Managed setup](cli-user-environments.md#managed-setup)).
- The dialog closes when the user dismisses it or when their first profile in
  the project registers. Either way the text and attachments stay in the
  composer, which takes focus. The user presses Send again.
- Add comment stays visible and works throughout. In Activity the composer's
  context bar normally slides over the mode buttons and stays there while a
  draft exists ([task-timeline.md](task-timeline.md#the-composer)). With no
  profile it sits below them instead, until the composer is next opened.

Quick thread still disables its composer
([quick-thread-composer.md](quick-thread-composer.md#composer)).

There is no `convoy` command: the dialog only shows the existing setup commands.

## Goal

Help users get connected quickly with clear first-time setup paths:
- start interactive immediately, or
- create a project-prefilled profile, then connect by profile key.

## Required Guidance Blocks

The thread page and the dialog show one primary command block, then a collapsed "Other ways
to connect" section holding the other two. The section starts closed and opens
with a chevron toggle.

1. **Interactive mode** (primary, always shown)
   `npx @useconvoy/cli connect`

   Below it, still above the fold, a **Backend URL** block shows this
   deployment's Convex URL (`NEXT_PUBLIC_CONVEX_URL`) with its own copy
   button, because interactive connect asks for the deployment URL.

2. **Create profile** (under "Other ways to connect")
   Includes:
   - `--url`
   - `--project <project_id>`
   - `--profile <project_name>`
   - `--profile-key <derived_key>`
   - No `--api-key`; the CLI offers browser login (default) or pasting a key
     (see `cli-browser-login.md`; `convoy login` forces the browser flow).
   - No `--path`; the CLI prompts for the workspace folder.

3. **Connect using the saved profile** (under "Other ways to connect")
   `npx @useconvoy/cli connect --profile <derived_key>`

Every command block has a copy button that is always visible, not only on
hover. Long commands wrap inside the box instead of running past its edge.

The primary command lives once, as `INTERACTIVE_CONNECT_COMMAND` in
`lib/threads/setup-commands.ts`. Every surface that shows it imports that
constant.

User settings → Profiles shows the same primary command block in its "No CLI
profiles" empty state, followed by the same Backend URL block
(`BackendUrlBlock`). It has no project context, so it shows only the
interactive command and the URL.

The thread sidebar's Connected CLIs section (see
[cli-thread-list.md](cli-thread-list.md#connected-clis-os-1993)) lists only the
user's own CLIs. Profiles that aren't online, and a project with no profiles, get rows
the size of a CLI row:

- If the authenticated user has no saved CLI profiles for the project and nothing is online, one "No CLI set up" row with a dashed placeholder avatar and the no-API-key setup command from block 2 as its second line. Clicking the row copies the command. Copy and `?` (connect docs) icons show on hover at the end of the title line.
- Each saved CLI profile with no online CLI gets one dimmed row below the online CLIs (sorted like them), showing "Offline" and when it last connected. A "..." button on the title line, shown on hover, opens a menu with **Copy connect command** (`npx @useconvoy/cli connect --profile <key>`) and **Delete profile**. Delete opens the same confirm dialog as user settings (`DeleteProfileDialog`, `cli.profiles.remove`), for a machine that will never come back. Online rows have no delete; that stays in settings. The row itself has no click action and no tooltip. The **Show offline CLIs** switch in the thread-list settings hides these rows.

## Prefill Rules

- `projectId` should come from current project context.
- `projectName` should come from current project context and is used for `--profile`.
- `projectAlias` should come from current project context.
- Suggested profile key is derived from alias using a lowercase-safe slug and must start with a letter.
- When values are unavailable, show placeholders (`<project_id>`, `<convex_url>`) and fallback profile/key (`default`).

## Compatibility

- This is guidance text only; it does not change backend/session behavior.
- Existing interactive onboarding remains available and is presented as the default path.
