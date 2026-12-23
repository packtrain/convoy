# Desktop Onboarding (OS-1238)

Follow the [Desktop UX guidelines](../../apps/desktop/UX-GUIDELINES.md#onboarding) for step layout, copy and interactions.

## Playground proposal

`/playground/desktop-onboarding` previews Convoy Connect. The preview toolbar
switches between new and existing accounts. After browser approval and agent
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
simulates setup without creating real projects or folders. It leaves the
shipped behavior below unchanged.

The Installed menu in the preview toolbar simulates desktop detection.
With fewer than two installed agents, show Claude Code and Codex CLI.
Otherwise show the first two installed agents in catalog order. More agents
lists the remaining choices, installed ones first. Choosing one replaces the
second card and updates the setup guide and subsequent steps. The preview
includes GitHub Copilot so we can try the flow before support ships.

## Current desktop app

First-launch wizard in the desktop app (`apps/desktop`). Shows when
`~/.config/convoy/config.toml` has no profiles, and when Settings is opened with
no profile for Desktop to run (see [desktop-app.md](desktop-app.md#windows)).
Closing the window leaves the wizard; Settings… in the menu opens it again. Visual
direction: dark-first charcoal, hairline borders, quiet buttons (approved
mockup).

## Steps

### 1. Connect

- Input: **Server URL** (Convex deployment URL, same value the CLI setup asks
  for; last value remembered in localStorage).
- Primary: **Continue with browser** — the OS-1137 browser-approve flow,
  identical to `convoy login`: POST `{site}/api/cli/login/start` with a
  SHA-256 verifier hash, open `loginUrl` via the opener plugin, poll
  `{site}/api/cli/login/poll` every 2s until approved/denied/expired (15 min
  local cap). HTTP goes through `tauri-plugin-http` because these routes have
  no CORS headers; the webview cannot call them directly.
- While waiting, the device-code fallback is shown (`deviceUrl` + `userCode`
  from the start response — the code only exists after start, so it cannot be
  offered earlier).
- Secondary (behind "OR"): **Paste an API key**. Accepted as-is; validated
  implicitly when step 3 fetches projects.
- `hostname` sent to login/start is the constant `"Convoy Desktop"` (labels
  the minted key in the web app).

### 2. Install coding agents

Row per agent from the shared catalog (Claude Code `claude`, Codex `codex`,
OpenCode `opencode`, Cursor `cursor-agent`). Detection and installs run in
Rust **through the user's login shell** (`$SHELL -lc`, fallback `/bin/zsh`) —
GUI apps get a minimal PATH without homebrew/nvm otherwise.

Row lifecycle: `missing → installing → (sign-in required | failed) → ready`.

- **Install** runs the real installer (`npm install -g …` / `curl … | bash`)
  in its own process group. Desktop kills the group after five minutes.
  Detection probes time out after ten seconds. Desktop drains both pipes,
  keeping the first 4 KiB per pipe for detection or the last 4 KiB for
  installer diagnostics. An inherited pipe cannot hold the reader open
  indefinitely after the shell exits.
- On failure: inline panel with the manual command (copyable) + numbered
  steps (Terminal → paste → sign in → Scan again). Button becomes Retry.
- On success: amber **Sign-in required** panel with the per-CLI login command
  (`codex login`, `opencode auth login`, `cursor-agent login`, `claude` first
  run). "Check again" marks the row ready — most CLIs have no reliable
  auth-status probe, so the first run surfaces auth errors instead.
- Continue requires ≥ 1 ready agent; already-detected agents count.

### 3. Project & folders

- Projects via `api.projects.core.listAccessible` (Convex WebSocket client
  with the API key — websockets are not CORS-restricted).
- Folders via the native directory picker (`tauri-plugin-dialog`), ≥ 1
  required.

### 4. Save & launch

- `save_profile` writes the standard CLI profile to config.toml via
  `toml_edit` (read-modify-write: preserves other profiles/comments; key
  slugified from the project name, `-2` suffix on collisions with a different
  project; `settings.default_profile` set if absent; 0600 perms).
- `connect_profile` hands the profile to Desktop, which starts it and keeps it
  running ([desktop-app.md](desktop-app.md#connections)). If the CLI is missing
  → "CLI missing" state with fix instructions and Retry. Finish closes the
  window and destroys its webview; the menu takes over.
- Never spawn through an interactive shell (`-i`): without a controlling TTY the
  kernel stops it (SIGTTIN, state `T`), which also rules out resolving `.zshrc`
  aliases.
- **Debug log**: the child's stderr goes to
  `~/.config/convoy/logs/desktop-agent-YYYY-MM-DD.log`. See the [memory guard
  and log limits](desktop-app.md#memory-guard-os-3153).

## Rust commands (src-tauri)

`load_config`, `save_profile`, `detect_agents`, `install_agent`,
`connect_profile`: see `src-tauri/src/{config,agents,lib}.rs`.
Shell safety: only fixed catalog strings and the pattern-validated
(`^[a-z][a-z0-9_-]*$`) profile key are interpolated into shell commands.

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
