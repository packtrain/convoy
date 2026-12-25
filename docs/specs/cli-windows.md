# CLI on native Windows

OS-2665, slices 01 (OS-2982, CLI 0.236.0), 02 (OS-2780, CLI 0.237.0), 03
(OS-2983, CLI 0.239.0), 04 (OS-2984, CLI 0.240.0), 05 (OS-2781, CLI
0.241.0), 06 (OS-2985, CLI 0.242.0), 07 (OS-2986), 08
(OS-2782), 09 (OS-2783) and 10 (OS-2784), all four in CLI 0.260.0, and 11
(OS-2785) and 12 (OS-2987), both in CLI 0.275.0. Their
verification records name the packed builds tested before release.
Convoy runs on native Windows, not WSL, as a standard user in shared mode
only. This spec covers what each slice has verified. It claims nothing beyond
that. Later slices extend it.

## Scope

- Supported: the published npm package and foreground commands on this
  account. From slice 07 the owner can start, inspect, attach to, stop and
  restart a private shared service (`service start [-b]`, `service status`,
  `service logs`, `convoy attach`, `service stop`). From slice 08 the owner
  enrolls the machine as a personal shared environment
  (`convoy environment enroll`), registers projects (`project add`, or setup
  from the web) and runs web threads in the service; see
  [Enrollment](#enrollment). From slice 09 `service enable` starts the
  service at each sign-in; see
  [Start at login on Windows](cli-shared-environments.md#start-at-login-on-windows).
  From slice 10 the owner adds, assigns, rotates and removes managed provider
  keys (`convoy keys`) and applies them with `service reload`; see
  [Managed keys](#managed-keys). From slice 11 `convoy tui` manages Local
  too, apart from start at sign-in; see [Local in the TUI](#local-in-the-tui).
- Runtimes: Codex installed with npm, on the app-server transport (slice 02)
  and on the exec transport, `convoy connect --codex-exec` (slice 03). Claude
  Code installed with npm or the native installer, on x64 (slice 04).
  Cursor, OpenCode and
  Antigravity share the executable resolution and Stop below, but no slice
  has run them on Windows, so they are not claimed. Antigravity's per-run
  folder needs symlinks, so without Developer Mode it runs without Convoy's
  MCP server.
- Worktree threads with Git for Windows or MinGit, without Bash (slice 05).
  Worktree setup scripts and Workflow Bash steps run in Git Bash, which only
  Git for Windows has (slice 06).
- Linux SSH targets managed from a Windows client, with `convoy remote`,
  `--remote` and `convoy tui` (slice 12); see
  [Linux SSH targets](#linux-ssh-targets).
- Refused: local isolation, team hosting, managed Docker. There is no silent
  downgrade to shared mode.
- Out of scope: Windows as a Convoy SSH target.

## Install

Users install the published package with npm:

```powershell
npm install -g @useconvoy/cli
convoy --version
```

npm writes real folders and `.cmd`/`.ps1` shims, with no junctions or
symlinks, and works without admin rights or Developer Mode. Slice 01 verified
the packed candidate this way on Windows 11 26H2 (build 26300) x64, Node
24.24.0, npm 11, as a standard user, into a prefix with spaces.

### Contributor checkouts

A source checkout is a separate path from the package:

- **Symlinks.** Git for Windows checks out symlinks as text files holding the
  link target (`core.symlinks=false`). The CLI keeps no symlinks: its
  generated Convex declarations, `apps/cli/src/convex/_generated/*.d.ts`, are
  plain files. They are deliberately loose (`AnyApi`, string table names),
  like the symlinks they replace, which never resolved the web modules. Other
  symlinks (`CLAUDE.md`, agent skill links, the desktop app's `_generated`)
  are not needed to build or test the CLI.
- **Junctions.** pnpm's default layout links packages with directory
  junctions. Windows can refuse to traverse junctions a standard user created
  ("The path cannot be traversed because it contains an untrusted mount
  point"; Node reports `UNKNOWN: unknown error, open …`). Slice 01 hit this in
  every process under OpenSSH 9.5p2, even for a junction made with
  `mklink /J`. Interactive desktop sessions are unverified, and so is
  GitHub's `windows-latest` runner, an administrator account. The CI job
  uses the default layout, so its first run will show which it is.
- When junctions are refused, install with
  `pnpm install --frozen-lockfile --config.node-linker=hoisted`. It uses the
  same lockfile, needs no edits and no admin rights. Slice 01 verified it on a
  fresh clone, and verified `pnpm cli:build` and the CLI tests on that install.
  It is verified for the CLI only, not the web or desktop apps. That layout
  gives `react-reconciler` its own copy of React, so every TUI renderer test
  fails with "Invalid hook call" until only one copy is left: delete
  `apps\cli\node_modules\react` and `node_modules\react-reconciler\node_modules\react`,
  with the CLI's React version in `node_modules\react`. The npm package isn't
  affected. Use
  `pnpm exec tsc`, not `npx tsc`: under the hoisted layout `npx` resolved a
  wrong path.
- On current `main` the hoisted install ends with an error on
  `apps\web\node_modules\@convoy\integrations`, a workspace package pnpm still
  links with a junction. Slice 12 installed with
  `--filter @useconvoy/cli` added: pnpm prints the same error, but the CLI's
  packages are in place, and its build and tests run.

## Refused before side effects

Each refusal exits 1 before any file, Docker or network side effect, with
the message `… is unsupported on Windows. There, Convoy runs every project as
this account (convoy connect, or an enrolled environment); use a Linux machine
for isolation or managed Docker.`

Command-line requests, checked by a root `preAction` hook
(`windowsRefusal`). It runs after the remote hook, so `--remote` and a
`--target` naming an SSH remote still forward to Linux, and before the
managed Docker hook. For `connect --json` it turns on the event stream first,
so the supervisor still gets its `failed` event:

| Request | Example |
|---|---|
| Bare `run`, which defaults to Docker | `convoy run` |
| Any managed environment command, `env` alias included, except `enroll` and `unenroll` without `--env` | `convoy env status --env demo`, `convoy environment unenroll --env demo` |
| A delegated `--env`/`--environment` flag, even an empty one, or `--target` naming a managed environment | `convoy attach --env demo` |
| The `--isolated` sandbox, root or `connect` | `convoy --isolated connect` |
| `--mode isolated` outside `remote` | `convoy project add . --mode isolated` |
| `tui --package`, which only builds managed environments | `convoy tui --package cli.tgz` |

Saved state, checked by `refuseSavedOnWindows` in `runConnect`, so every
connect path refuses it, including bare `convoy` and setup's auto-connect:

- a profile with `isolated = true`;
- a profile with an isolated project registration.

The same check runs earlier where a command would otherwise get further:

- `setup` and `login` with a known `--profile-key` check it before browser
  login or any backend call. A key chosen at the prompt is checked once
  chosen, after sign-in.
- `connect` and bare `convoy` check a chosen profile before adding the
  current folder to it.
- The config writer checks it again under the config lock, so `setProfile`
  and `addPathToProfile` never rewrite a profile that another process saved
  with `isolated = true` in the meantime. Rewriting would drop the setting.
  `config delete` stays allowed and is the way out.

Windows is always shared, so `environmentMode` returns `shared` there without
reading the machine record, `~/.convoy/environment.json`: sign-in, `connect`
and each worker start never read it. Only what reads enrollments does
(`readLocalEnvironment`: enroll, unenroll, `service start` and the service's
heartbeat), and a record saved as `isolated` refuses there, before unenroll
deletes anything: "Delete <path>, then enroll again." `chooseEnvironmentMode`
saves nothing, so only an enrollment writes the record, always `shared`. Its
rules are in [Private records](#private-records).

The service's rules are in [Service](#service), enrollment's in
[Enrollment](#enrollment) and the TUI's in
[Local in the TUI](#local-in-the-tui).

## Runtime executables

Slice 02. `resolveExecutable` (`apps/cli/src/agent/sdk/adapters/executable-resolution.ts`)
returns a command and a fixed argv prefix. Codex, Cursor, OpenCode and
Antigravity spawn `command ...args ...ownArgs` for their version and help
probes, detection and launch. Codex's login status check
(`sharedRuntimeStates`) and its shared sign-in (`project login`) resolve
through the same function, so the override counts there too, and the sign-in
reaches the Codex the status check found. Slice 04 does the same for Claude
Code: `resolveClaudeExecutablePath` (`claudeCode/detect.ts`, override
`CONVOY_CLAUDE_EXECUTABLE`) serves detection's `--version`, the login status
and subscription probes, `project login`, and the SDK launch. The order
stays: the executable override (`CONVOY_CODEX_EXECUTABLE` and the others),
then a bundled binary, then `PATH`. Every candidate is made absolute first, so
a relative override or `PATH` entry never resolves against a thread's folder.

On Windows, `PATH` is searched for `.exe`, `.com`, `.cmd` and `.bat`, in that
order in each folder:

- `.exe` and `.com` run as they are.
- A `.cmd` or `.bat` runs only if it is an npm command shim. The text is
  compared, never run: it must equal npm 11's whole template, line for line,
  with the script path as the only variable. A Node shim runs the script with
  the `node.exe` beside the shim, else the bridge's own Node. A native shim
  runs its `.exe`. Node refuses a batch file without `shell: true`, and
  Convoy never sets it.
- Any other batch file, including an edited npm shim, is refused with guidance
  (reinstall with npm, or point the override at the native `.exe`). A later
  match on `PATH` still wins. The script or `.exe` path is read verbatim from
  the shim; only the template around it is normalized.
- The extensionless shell script and the `.ps1` npm writes beside the shim are
  skipped on `PATH`. An override pointing at one, or at any file that exists
  but can't run without a shell, is refused rather than replaced by `PATH`.
- Detection reports a refused runtime as not installed, so each refusal is
  also printed once to the connect output.

On macOS and Linux the prefix is always empty.

## Agent convoy

Slice 02. A connect bridge puts its own build first on its agents' `PATH`
([cli-thread-agents.md](cli-thread-agents.md#reply-attachment-delivery-os-2091)).
On Windows it writes `convoy.cmd`:

```bat
@echo off
if not defined CONVOY_SELF_COMMAND (echo convoy: CONVOY_SELF_COMMAND is not set in this shell. 1>&2 & exit /b 1)
%CONVOY_SELF_COMMAND% %*
```

`CONVOY_SELF_COMMAND` holds the bridge's Node path, Node flags and entry
script, each in double quotes, and agents inherit it. The paths are not written
into the file because cmd decodes a batch file in the console code page. On the
VM, a UTF-8 `.cmd` naming a folder with `ü日` failed, while the same path in
the environment worked. cmd expands `%CONVOY_SELF_COMMAND%` once, so a `%` in
a path is not expanded again. `& | ^ < >` stay literal because every part is
quoted. A part holding a `"` would end its quoting early, so the bridge then
writes no shim, warns, and agents run whatever `convoy` is installed.

Ceiling: a shell that keeps `PATH` but drops the rest of the environment
(Codex's `shell_environment_policy.inherit = "core"`,
`Start-Process -UseNewEnvironment`) finds the shim and gets "not set", even
when an installed `convoy` is further down `PATH`.

Arguments with spaces, Unicode and `& | ^` reach the CLI literally. A `%NAME%`
in an argument is expanded by the caller's cmd before any `.cmd` runs, so
neither this shim nor npm's own `convoy.cmd` can keep it literal.

## Stop

Slice 02. `signalProcessTree` and `killProcessGroup`
(`apps/cli/src/agent/sdk/runtime/process-group.ts`) are the shared kill for
Codex, Cursor, OpenCode, Antigravity, Claude Code, setup scripts and status
probes. On Windows any signal terminates, so both end the whole tree:

- `taskkill /T` and WMI (`Get-CimInstance Win32_Process`) both returned
  "Access denied" to the standard user over SSH, even for its own processes.
- Instead, one Windows PowerShell process compiles a small helper. It lists
  every process with `NtQuerySystemInformation`, which returns each one's PID,
  parent PID and creation time in a single call. It collects the run's
  descendants, terminates each with `TerminateProcess`, then waits until every
  one has exited (10 s in all). It runs up to five passes, to catch children
  started during the kill.
- PID reuse is checked four ways. A child that already exited is never
  signalled. The helper gets the time of the kill request and stops if the root
  PID now names a process created after it. A descendant counts only if it is
  newer than its parent, and its parent PID still names that parent. In a
  later pass a parent missing from the listing still counts only while the
  helper holds its handle, because Windows never reuses a PID while a handle
  is open; a process whose open failed or didn't match is dropped from the
  tree. Each process is terminated through a handle whose creation time
  equals the listed one.
- The helper exits non-zero when the listing fails or a process it found
  can't be opened, read, ended or waited for (one that is gone counts as
  ended). The CLI then warns "may still run" and kills the root directly. A
  root that ended on its own while the helper compiled (exit 3) is not a
  warning: on the VM's packed smoke, a bridge's `cmd.exe` did that and left
  nothing running. Its descendants are the ceiling below. Each Codex run kills its tree once: Stop's force timer, the
  idle watchdog and run end share that one kill, and shutdown waits for it,
  not only for the wrapper's exit.
- On POSIX, a leader that already exited is never signalled by its own PID,
  but its process group still is: a script's background child must not
  outlive the script's timeout.
- Codex Stop first sends `turn/interrupt` over the app-server RPC. When the run
  ends, the runner kills the tree. The exec transport has no RPC: on POSIX it
  sends SIGTERM to the group, then SIGKILL after 5 s; on Windows, where no
  signal is graceful, Stop is the tree kill at once. On POSIX exec also
  SIGKILLs the group when a run ends cleanly, so a tool call's descendants
  don't outlive it.
- Ceilings: compiling the helper takes about 2 s per kill, at every
  app-server run end as well as on Stop, because the app-server doesn't exit
  by itself. An exec run that ended on its own costs nothing: a root that has
  exited is never passed to the helper, so its leftover descendants are the
  orphan ceiling below. A
  process whose parent exited before the snapshot is not found; on POSIX the
  thread sweep covers that case, and Windows has no sweep. Under PowerShell
  Constrained Language Mode the helper can't compile, so only the root process
  is killed. Endpoint protection may flag the helper's pattern
  (`-EncodedCommand`, `Add-Type`, `TerminateProcess`).
- When a Node process exits, libuv's job object ends only the direct children
  it spawned without `detached`, not their descendants. npm's Node wrapper
  therefore takes `codex.exe` down with it. On the VM, terminating the bridge
  during a Codex shell command also ended `codex.exe` and the command; a
  runtime that leaves its own children outside a job could orphan them. For
  the same reason OpenCode's exit hook can't run the tree kill on Windows.

## Claude Code

Slice 04. What actually launches:

- The runner always passes `pathToClaudeCodeExecutable`, the resolved
  command, and a `spawnClaudeCodeProcess` hook. The Agent SDK (0.3.295)
  therefore never runs the native binary from its own optional packages
  (`@anthropic-ai/claude-agent-sdk-win32-x64` and `-win32-arm64`). Those
  packages are installed with the CLI but not used.
- `npm install -g @anthropic-ai/claude-code` (2.1.x) installs a native
  `claude.exe` behind npm's native `.cmd` shim. The resolver reads the shim
  and runs that `.exe` directly. The native installer's
  `%USERPROFILE%\.local\bin\claude.exe` runs as it is. On the VM that
  installer removed the npm install and did not add its folder to `PATH`, so
  `convoy connect` found no Claude Code until the folder was on `PATH`.
- Without Git Bash, Claude Code runs shell commands with its PowerShell tool.
- Given a path that isn't a `.js`-like script, the SDK spawns it with its own
  arguments. The hook puts a Node shim's script first, then spawns without a
  shell, hidden, and not detached on Windows. On POSIX it is detached, so the
  runtime gets its own process group.
- Stop interrupts the turn over the control protocol when the input is open,
  and falls back to a hard abort after 5 s. A hard abort starts the tree kill
  (`killProcessGroup`, [Stop](#stop)). The SDK spawns the runtime with its
  abort signal, and EOF on its input ends it too. So on Windows the runner
  aborts, ends the input and closes the query only after the kill has listed
  and ended the tree. Otherwise the root would end first and leave its
  descendants unfound. A run starts one kill: a repeated abort, the
  iterator's teardown and `shutdown` all wait for that one. An interactive
  or steered run interrupts first. If the processor returns the run before
  the interrupt ends it, the teardown starts the hard kill and waits for it.
  A steered result that arrives after a Stop leaves the input to the
  teardown, so EOF never comes before the kill. On POSIX the group
  signal goes out first, so it aborts at once.
- A turn's process stops being Stop's target when the turn ends. The
  processor runs queued turns on one runner, so a Stop during the next turn's
  preparation never reaches the last turn's process while it exits. Any Stop
  or shutdown after `execute` starts and before launch fails the turn before
  the SDK starts, with or without settings files.
- `convoy init` still runs `claude mcp add` by name, not through the
  resolver. npm's `claude.cmd` doesn't start that way, so on Windows
  `convoy init` finds only a native `claude.exe` on `PATH`. That is not part
  of running threads.
- `convoy init skill --scope project` copies the skill folder into
  `.claude\skills` on Windows. It used to link it with a junction to
  `.agents\skills`, which Windows 11 26H2 refuses to open for a standard user, so
  it said "installed" and Claude Code found nothing. Running it again
  replaces such a junction. Elsewhere it stays a symlink. The copy doesn't
  follow later edits in `.agents\skills`; run the command again after an
  update.
- Only x64 is verified. ARM64 Windows has not been run, and x64 results say
  nothing about it.

## Private settings

Slice 04. Each Claude run writes its provider env (`--settings`) and the
Convoy MCP server's key (`--mcp-config`) to files, never argv
([cli-provider-keys.md](cli-provider-keys.md)). `makePrivateTempDir`
(`apps/cli/src/lib/paths.ts`) creates their folder. Slice 07 reuses its
checks for the service's files.

- The temp folder (`TMP`/`TEMP` on Windows, `TMPDIR` on POSIX) is resolved to
  its real path on every call, so links and 8.3 short names are resolved and
  the check reads the folder Windows will write to. Its ancestors are not
  checked: an account that can rename a folder above it could swap it, which
  the default temp folders, under root- or user-owned parents, don't allow.
- Windows has no UIDs: Node reports 0 for every file, so a UID test proves
  nothing. After `mkdtemp` creates `convoy-claude-settings-<pid>-<6 chars>`, one
  PowerShell call (`runPowerShell` in `process-group.ts`) reads the
  account's SID (`WindowsIdentity`) and the descriptors of the temp folder
  and the new folder. It parses `Get-Acl`'s descriptor with
  `RawSecurityDescriptor`, so the owner and every DACL entry arrive as full
  SIDs with their entry type, not SDDL aliases such as `LA` or `BA`. Paths
  travel on stdin as base64 UTF-8 JSON, never in the script, so quotes,
  typographic apostrophes and non-ASCII names neither break it nor change it.
  PowerShell is found by absolute path, and `PSModulePath` is dropped, so a
  PowerShell 7 parent's modules don't break 5.1's `Get-Acl`.
- `windowsAccessProblem` checks each descriptor. The owner must be this
  account, SYSTEM or Administrators. Every allow entry, inherit-only ones
  included, must name one of those or the owner placeholders (creator owner,
  owner rights). Deny entries are ignored. A null DACL, or an entry of any
  other type (object or conditional), counts as unsafe. So does a group entry
  such as Users or Everyone, since it admits other accounts. Checking the new
  folder itself covers a temp folder whose rules don't reach its children.
- The new folder must also hold an entry that files inherit (object
  inherit). Windows gives a new file the folder's inheritable entries, or,
  when there are none, the account token's default DACL, which nothing
  checked. A temp folder whose rules reach only subfolders, or only direct
  children (no-propagate), leaves the new folder with none and is refused:
  "passes no access rules to the files in it". The flags arrive in the same
  PowerShell call, so this costs nothing extra.
- On POSIX the temp folder must be owned by root or this account, and must
  not be writable by others unless it is sticky (`/tmp`). The new folder must
  be owned by this account with no group or other bits. On Linux those bits
  include a POSIX ACL's mask. macOS mode bits don't reflect its extended
  ACLs, so there `ls -lde` reads the temp folder's and the new folder's, and
  an allow entry for any principal but this user refuses the run ("has an
  access rule for another account"). Deny entries pass. That costs two
  short `ls` runs per Claude run on macOS, and macOS has not been run. Before slice 04 any `TMPDIR` was used; a group-writable
  one, such as a folder made under umask 002, now refuses every Claude run.
- When a check fails, the new folder is removed if it is still empty, never
  recursively: in a shared temp folder another account may have put something
  else at that name. The run fails before
  anything is written or launched: "Convoy can't keep Claude Code's settings
  private: <folder> grants access to Users (S-1-5-32-545). Set TMP and TEMP to a
  folder only your account can open. They hold keys, so the run did not
  start." When the check can't run (PowerShell missing, Constrained Language
  Mode blocking `RawSecurityDescriptor`), the reason says Windows PowerShell
  5.1 in Full Language mode is needed.
- A Stop or shutdown while the check runs launches nothing: the run fails
  before the SDK starts and removes the folder, and `shutdown` waits for it.
- The files are written with `wx`, so an existing file or a link in their
  place fails the write. On Windows `mode` is ignored, and the files inherit
  the folder's checked rules.
- The run removes its folder when it ends. If Claude Code still holds a file
  open there, which blocks deletion on Windows, the folder is removed after
  Claude Code exits. `shutdown` waits for that removal, so a foreground
  `connect` that exits right after it leaves no key files. `shutdown` also
  removes the folder of a turn whose iterator was never returned. The
  processor counts a thread's worker as active until its runner has shut
  down, so its own shutdown waits for that too.
- Each Claude run creates its runner, which sweeps folders left by a CLI that
  died mid-run. It takes only folders whose whole name is one `mkdtemp`
  gives, with a PID that no longer exists, that are real folders (never a
  link) owned by this account, SYSTEM or Administrators (the SDDL owner on
  Windows, the UID on POSIX), and that hold nothing but regular
  `settings.json` and `mcp.json` files. Anything else is left whole. Folders
  of live processes stay, including other CLIs' concurrent runs. On Windows
  one PowerShell call reads the temp folder's and every candidate's
  descriptor; a candidate it can't read is skipped, not the whole sweep.
- The sweep claims a folder before it empties it. It renames the folder
  into a new private folder in the temp folder, then checks that it is
  still the folder it listed (same device and inode, a real folder) and that
  it holds only those files. Otherwise it renames it back. Two sweeps can
  overlap, and once one removed a folder another account could put a link
  at the freed name, even in a sticky folder. A rename moves the link
  itself, so the check catches it. A sweep killed mid-way can leave a
  `.convoy-sweep-*` folder behind; nothing reclaims it.
- The sweep removes nothing from a temp folder that creation would refuse:
  on POSIX one others can write to that isn't sticky, on Windows one that
  fails the access check. There another account could swap a folder for a
  link between the checks and the removal, and the removal would follow it.
- Cost: on Windows each Claude run waits for one PowerShell call before it
  launches, 1.1 s on the VM. Each sweep lists the temp folder and calls
  PowerShell only when stale folders exist.

## Worktrees

Slice 05. Worktree threads need only `git`: MinGit is enough. They create,
reuse, list, diff and remove worktrees and capture checkpoints, as on POSIX
([cli-worktrees.md](cli-worktrees.md)). A repo whose setup script is
approved needs Git Bash ([Scripts](#scripts)).

- **One spelling per path.** Git for Windows prints `C:/a/b`, with the case
  on disk, and `process.cwd()` keeps the case typed at `cd`. The server keys
  worktree entries by the exact string, so a new worktree saved under the
  typed spelling would be pruned by the next scan and its thread would lose
  its path. The CLI converts every path Git prints to native separators
  (`nativeGitPath`). Git for Windows ends lines with LF as on POSIX (checked
  on the VM), so only `\n` is stripped and a `\r` stays part of a POSIX
  folder name. `createWorktree` returns the new folder's realpath, which
  Node reads from Windows with the on-disk case, as Git prints it. The same applied on POSIX to a parent
  reached through a symlink, since Git prints the resolved path.
- **Conflicts.** A branch whose default folder is another branch's worktree
  is refused. The check compares Git's listing with the folder's realpath,
  so case and drive-letter aliases count.
- **Removal** goes through `git worktree remove` in the parent, which refuses
  the main checkout and any folder that isn't one of that repo's worktrees,
  whatever the spelling. When another process has the folder open (a shell
  `cd`'d into it, an editor), Windows lets Git delete the files and
  unregister the worktree but not the folder, and Git exits with
  "Permission denied". Seen on the VM; a retry then got "is not a working
  tree". The CLI counts that as removed when Git no longer has the
  worktree registered under the requested or the on-disk spelling, even
  with its folder gone (a locked one stays an error), and the folder is
  empty. A link at that name doesn't count as an empty folder. The empty folder stays until that
  process lets go.
- **Folders are registered in the same spelling.** `convoy setup`,
  `paths add`, `project add` and `connect` (its default folder and "Add folder to
  existing profile") save a folder by its native realpath (`canonicalPath`,
  `src/lib/paths.ts`). The server links a worktree to its multi-repo folder
  by prefix (`relativePathInside`, case-sensitive), so a folder typed in
  another case, or reached through a symlink on POSIX, would cost a worktree
  run's card each repo's diff and revert links. Profile matching compares
  the typed and saved paths each in its own and its on-disk spelling, and
  the profile whose folder is fewest levels above the target wins (the first
  one on a tie). An older entry, a typed alias and the real path all find the
  folder's own profile before an ancestor's, however long the ancestor's
  path. `paths add` skips a folder already saved under
  another spelling, and `paths remove` takes the saved spelling or any
  spelling of exactly one saved folder. Connect never rewrites a saved
  profile, so a folder registered before 0.241.0 keeps its spelling. A saved
  folder on an offline drive is compared as saved. Known gap: a `subst` or
  mapped network drive, where Node and Git may resolve different spellings.
- **Line endings.** Git for Windows sets `core.autocrlf=true` system-wide.
  Checkpoints and their diffs follow the repo's config: a CRLF file edited by
  a run shows only its changed lines, and Undo restores it as CRLF. Undo
  writes files the way `git checkout` would, so with `core.autocrlf=true` a
  file that had LF endings comes back with CRLF.
- **Junctions.** Windows 11 26H2 refuses to traverse a junction that a
  standard user created ("untrusted mount point"), so neither Git nor Node
  can open a repo through one. Those aliases are not tested.
- **Repo-relative paths** stay `/`-separated on the wire
  (`repoRelativePath`).

## Scripts

Slice 06. Worktree setup scripts and Workflow Bash steps both go through
`createScriptRunner` (`apps/cli/src/agent/app/script-runner.ts`). On Windows
it runs them with Git for Windows' Bash, and nothing else needs Bash.

- **Which Bash.** `findGitBash` asks the `git` on `PATH` for
  `git --exec-path` (`<root>\ucrt64\libexec\git-core`, or `mingw64` or
  `clangarm64`) and takes `<root>\bin\bash.exe` if it exists. That wrapper
  puts Git's `usr\bin` on the script's `PATH`, so `cp`, `sed` and the rest
  resolve. `usr\bin\bash.exe` alone would not. The CLI never runs `bash`
  from `PATH`: `C:\Windows\System32\bash.exe` is WSL's launcher, and a
  script there would run in Linux against a translated folder. The lookup
  runs on each script, about 300 ms on the VM, so Git Bash installed later
  needs no restart unless `PATH` changed.
- **No command from the working directory.** Windows looks for a bare
  command name in the working directory before `PATH`, so a branch holding
  `git.exe` would run as the bridge on the next Git call and could name its
  own `bash.exe`. Reproduced on the VM. `convoy` and the service set
  `NoDefaultCurrentDirectoryInExePath=1` at start
  (`ignoreWorkingDirectoryInCommandSearch`, `src/lib/paths.ts`), which libuv
  and `cmd.exe` read through `NeedCurrentDirectoryForExePathW`. It covers
  every spawn by name, and children inherit it: a `cmd.exe` they start
  needs `.\tool` for a tool in its folder. `GIT_EXEC_PATH` from the user's
  own environment is honored, as Git honors it.
- **Without Git Bash** (MinGit has `usr\bin\sh.exe`, which is dash, but no
  `bash.exe`), the run fails before anything starts: "Scripts run in Git
  Bash on Windows, and the Git on PATH has none (MinGit has no Bash).
  Install Git for Windows from https://git-scm.com/download/win, make its
  git the first on PATH, then restart convoy connect in a new terminal." A
  worktree is already created by then; Retry runs the setup in it.
- **Line endings.** On Windows `\r\n` in the script becomes `\n`, so a
  script saved from a `core.autocrlf=true` checkout runs. A lone `\r`
  stays. POSIX keeps the script as written.
- **Paths and encoding.** `CONVOY_PARENT_PATH` and `CONVOY_WORKTREE_PATH`
  are native (`C:\Users\…`; the parent went through `nativeGitPath`, as Git
  prints `C:/Users/…`). Git Bash accepts them quoted (`cd
  "$CONVOY_WORKTREE_PATH"`). `pwd` prints `/c/Users/…`, or `/tmp/…` under
  the temp folder, which Git Bash mounts there; `pwd -W` prints
  `C:/Users/…`. Git Bash passes UTF-8 through; a native program's output is
  in its own code page.
- **Stop and timeout.** The tree kill in [Stop](#stop) alone misses most of
  a script. When Git Bash runs an MSYS command (`sleep`, `cp`, a second
  `bash`), it forks a bash and that fork execs the command as a new Windows
  process and exits, so the command's Windows parent is already gone. Seen
  on the VM: `sleep.exe`'s parent PID named no process, while a native
  `node.exe` kept a live bash as its parent. So each Windows script runs
  with a unique `CONVOY_SCRIPT_RUN` in its environment, and a kill has two
  steps:
  1. The tree kill, first, while native parents still link their native
     children (a `node.exe` and what it spawned), which MSYS doesn't list.
  2. A second Git Bash walks MSYS's `/proc`, reads each process's
     environment and `kill -9`s every one carrying that value, native
     programs included. It repeats until a pass finds none, up to five
     passes 0.2 s apart, and warns if one survives. Builtins only, except
     `sleep`: each MSYS spawn costs about 100 ms. It runs with `bash -p`, so
     no `BASH_ENV` file and no function from the environment runs, and
     without `CONVOY_API_KEY`.

  A background child of a script that already exited is found too. A
  process that clears its environment (`env -i`) escapes, and so does a
  native grandchild whose native parent was an MSYS orphan. Other runs
  carry other values and keep going. Abort, timeout and shutdown share one
  kill per run, and both `execute` and the runner's `shutdown()` return only
  after it has finished. A stopped worktree setup fails its run once that
  kill ends (about 2 s on Windows, at once on POSIX): `prepareWorktree`
  stops waiting at the Stop, so the thread processor awaits the setup
  runner's `shutdown()`. Without it, a foreground `convoy connect` would
  exit before the MSYS sweep. The child is spawned hidden, without a
  console window.
- **Stop before start.** A Stop is latched for the runner's life and checked
  before and after the Git Bash lookup. One that lands before the first
  read, during the lookup (also when the lookup then fails), or while a
  setup waits behind another Lane ends the run with "Stopped before the
  script started", on every platform. Shutdown aborts only the runners
  registered when it starts, so the thread processor also stops after the
  pending-messages query and aborts a setup runner registered after
  shutdown began. The spawn and its listeners happen in one turn, so a
  failed spawn is reported as "Script could not start". Install guidance is
  only for a missing `git` or one without Bash; any other failure of the
  lookup (a missing folder, a timeout) reads "Script could not start:
  <reason>". Both are `launchFailed`, so the thread processor's one-time
  workspace recovery applies, as for an agent that couldn't launch.
- **Command-line limit.** The script goes to `bash -c` as one argument.
  Windows caps a command line at 32,767 characters, and Node escapes each
  `"` and the backslashes before it, so a Workflow step near its
  32,000-character limit with many quotes fails to start. Not handled.

## Service

Slice 07. `convoy service start [-b]` runs the shared service as the account
that started it. Only that account can reach it; a second standard account can
neither control it nor stand in for it.

Before anything is written, `startService` refuses:

- a registration (`project_mode` or `project_isolation`) in a profile that
  `refuseSavedOnWindows` rejects: an isolated registration, or one saved with
  `isolated = true`;
- an isolated machine record, and a machine record or a `config.toml` holding
  registrations that fails its check (see [Private records](#private-records));
- `--mode isolated` and `--env`, through the root hook.

Windows writes no mode record: `chooseEnvironmentMode` and `startService`
read the mode without saving it, and it is always shared. The POSIX root
refusal stays; Windows has no `getuid`, and its absence no longer
reads as root. After the state check it refreshes an existing sign-in job
(slice 09), never the Run value.

`startService` spawns the entrypoint with `windowsHide`, in the private
service folder as its working folder, with an allowlist of the environment,
never all of it: `HOME`, `USERPROFILE`, `HOMEDRIVE`, `HOMEPATH`, `USERNAME`,
`USERDOMAIN`, `COMPUTERNAME`, `APPDATA`, `LOCALAPPDATA`, `ProgramData`,
`ALLUSERSPROFILE`, `PUBLIC`, `SystemRoot`, `SystemDrive`, `windir`, the
`ProgramFiles` and `CommonProgramFiles` variables, `PROCESSOR_ARCHITECTURE`,
`NUMBER_OF_PROCESSORS`, `OS`, `TEMP`, `TMP`, `ComSpec`, `PATH`, `PATHEXT`,
`NoDefaultCurrentDirectoryInExePath`, and the runtime overrides of
[Execution](cli-shared-environments.md#execution). Shared workers get the
same list and the profile as their working folder, so nothing they create
lands in the checked service folder. Provider variables do not pass, as on
POSIX.

Registrations live in `config.toml`, outside the service folders, and supply
worker keys, backend URLs and folders. So `readRegistrationConfig` checks
`config.toml` before it is parsed (slice 08, [Private records](#private-records)):
`startService` before it creates any folder, the entrypoint at startup, and
reconciliation (a failed check is an invalid configuration that keeps the
running state). `project add` checks before the backend and again before it
saves.

Readiness waits up to 60 s on Windows (15 s on POSIX): the state check runs
through PowerShell in both the CLI and the entrypoint, and `-b` compiles its
helper. Ctrl+C on a foreground start before `ready` ends the start ("Service
start cancelled.") and kills only the starting service's tree; a `ready` line
that arrives meanwhile is ignored, and the endpoint record, which may still
name another service, is not used. After `ready` it opens one authenticated
connection, asks for the status, and sends `stop` on that connection only if
the status PID is the child's. A replacement at the endpoint is never stopped.
The stop is joined after the child's exit, in either order: a stop the service
rejects ("Worker cleanup could not be confirmed") is the start's error, and a
pipe the exiting service closed is not. If the service hasn't exited 40 s
later and its tree kill fails, the command ends with "The service (PID n)
could not be stopped. End it in Task Manager." and lets go of the child, as
it does when the tree kill of a cancelled start fails.

### Background start

Windows OpenSSH runs a session's processes in a job object that kills
them when the session closes (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; on the VM
the flags were `0x2800`, which also allow breakaway). libuv's `detached`
doesn't leave the job, so a service started that way died with the SSH
session. `service start -b` therefore starts the entrypoint through
`spawnOutsideJob` (`process-group.ts`): one Windows PowerShell 5.1 call
compiles a `CreateProcessW` helper (about 2 s, uncached, like slice 02's tree
kill) and creates the service with `CREATE_BREAKAWAY_FROM_JOB`,
`CREATE_NEW_PROCESS_GROUP` and `CREATE_NO_WINDOW`, the allowlisted
environment block and the service folder as its working folder. The
command, environment and folder travel on stdin as base64 JSON; the command
line is quoted by `windowsCommandLine` as `CommandLineToArgvW` reads it.

The service inherits exactly two handles, through
`PROC_THREAD_ATTRIBUTE_HANDLE_LIST`: `NUL` as stdin and stderr, and the
helper's stdout, so its `ready` line reaches `startService` as before.
Nothing else the helper holds reaches the service. The helper prints the
service's PID on its stderr, which `startService` uses to kill the service's
tree on a startup timeout or an invalid readiness line; the service's end
shows as stdout closing, since it isn't the CLI's child. The PID counts as
soon as the helper prints it, also if the helper then exits abnormally. Until
it arrives, only the helper is the CLI's to stop: a timeout kills the helper,
waits for its output to end (it has PowerShell's 30 s limit), then kills the
tree of the PID it printed. If it printed none, the service may exist without
the CLI knowing it, and start warns to check `convoy service status`. A tree
kill that fails warns that the PID may still run. After a failure the CLI
releases the helper's pipes, which the service may still hold. When the service's output closes before `ready`, the helper's own
error is shown first. An entrypoint that printed its failure ("Service
already running") gets 2 s to exit before its tree is killed. If the
service is ready but the helper's report is lost, start succeeds and warns
that it could not confirm the service left the job. A job that forbids
breakaway gets the service started inside it, and `service start -b` warns:
"This terminal's job doesn't let a process leave it, so the service stops
when the terminal closes." Foreground `service start` stays an ordinary
child that ends with its terminal.

### Service state

`servicePaths` checks the state once per process and HOME, remembered only
after a check that found all three folders and passed every folder and file
in them (a refused folder stays on disk and is refused again, and a folder
that appears after an incomplete check is checked when it is used), with one
PowerShell call that reads every descriptor (`readWindowsSecuritySync`, the reader slice 04 uses,
which now also returns each entry's access mask):

- Every folder above the profile, and the profile itself, must be owned by
  this account, SYSTEM, Administrators or TrustedInstaller (which owns
  `C:\`). No allow entry that applies to the folder itself may give another
  account `DELETE`, `WRITE_DAC`, `WRITE_OWNER`, `GENERIC_ALL` or
  `FILE_DELETE_CHILD`, the rights to rename, replace or re-permission it or
  what is in it (`windowsWriteProblem`). The profile also must not let
  another account create in it (`FILE_ADD_FILE`, `FILE_ADD_SUBDIRECTORY`,
  `GENERIC_WRITE`). Reading and traversing stay allowed: `C:\Users` lets
  Everyone list it, `C:\` lets Authenticated Users create folders, and the
  profile carries an app container's read rule.
- `.convoy`, `.convoy\service` and `leases` must pass slice 04's private
  rule (`windowsAccessProblem`): only this account, SYSTEM and
  Administrators, inherited rules included, and a rule files inherit.
- Each of those folders and the profile is a real folder (no junction or
  link; a junction above it shows as a different native path), and each entry
  in the service folder and `leases` is a regular file with one link, whose
  own rules pass the private rule.
- Anything else, or a descriptor that can't be read, refuses: "Unsafe service
  state: <path> grants access to Users (S-1-5-32-545). Allow only your account,
  SYSTEM and Administrators to open it. Help: <docs link>" For the profile and what is above it,
  the end reads "to change it". Everyone, Authenticated Users and Users get their
  name; any other account shows its SID. A folder that isn't real names itself and its native path; a stray entry names itself.

What exists is checked before anything is created. `create` then makes each
missing folder, `leases` included, and checks the whole state again, the
contents of every folder too, so no lease path is handed out before its
folder was checked. A concurrent start may create a folder first, even while
the first batch is read, and put a file in it: `EEXIST` is no failure, and
the second check reads it all, whoever made it. A folder whose native path can't be
resolved is refused. A created folder inherits
its parent's checked rules and is checked again. A
read-only lookup (`service status`, any client) checks nothing when the
service folder doesn't exist. `validatePrivateFile` and `leasePath` then
check only the file type, links and link count on Windows: a file created in
a checked folder inherits its rules. Windows refuses to follow a junction a
standard user made, so presence is read with `lstat`, not `existsSync`.

A process remembers a complete HOME it checked, so `service logs --follow`,
`attach` reconnects, the TUI and `keys` don't pay again; a missing folder
makes the next call check again. The cost of that: a long-running process doesn't
see rules another administrator changes after its check. Cost: one
PowerShell call, about 1 s on the VM, per process that opens the service,
plus one when `service start` creates folders. Measured on the VM:
`service status` 3.6 s against 2.4 s for `--version`; `service start -b`
7.2 s.

### Service control

There is no Unix socket. The service listens on a named pipe,
`\\.\pipe\convoy-service-<32 random hex>`, renamed at each start, and writes
its private endpoint record `~/.convoy/service/control.json` (`{ pipe, key }`,
a random 256-bit key) after it listens, by a rename. `servicePaths` returns
the record's path as `socket`, so every client takes the same route:
`ServiceClient.open` and `serviceRequest` (status, logs, stop, attach, runs,
project and key commands, the TUI) read the record, connect, and run
`pipeHandshake` (`parsers.ts`) before any service frame. Each handshake line
is at most 512 bytes, however the reads split it; a service frame that shares
the proof's read is handed on once. `service bridge`
refuses on Windows: it is a Linux SSH target's end of the transport.

1. The client sends a 256-bit nonce.
2. The service answers with its own nonce and an HMAC-SHA256 under the key
   of both nonces and its role.
3. The client checks it, then sends the HMAC of both nonces and the client
   role. The service checks it.

Each side compares in constant time and sends nothing private before the
other proved the key. A pipe that fails gets only the client's nonce, and the
client fails with "The service pipe failed authentication, so nothing was
sent to it. Another account may hold its name; restart the service with
convoy service start -b." That and an invalid record are a
`ServiceEndpointError`, which `attach` shows and stops on instead of
retrying, as is unsafe or unreadable state found when the endpoint is looked
up. A missing record or pipe stays "Service unavailable", which `attach`
retries. An abort ends a pending open at once, while it connects or
authenticates: `attach` aborts its open on Ctrl+C, and the TUI passes its own
signal. A pipe that doesn't accept the connection within 10 s is busy, not
stopped: the error says the service didn't answer, the TUI keeps retrying, `attach`
stops unless it was connected before, and
`keys` and `project` don't change files behind a running service. A connection that fails the client step is closed unanswered. A predictable name is no proof: any account can list pipe names,
and another account can create a pipe at a name the service doesn't hold,
for example once it stopped. It still can't read the key. While the service
holds the name, no other account can add an instance of it: libuv creates
the first instance with `FILE_FLAG_FIRST_PIPE_INSTANCE`. A fresh name at
each start means a pipe another account squats on a stale name can't stop a
new start.

The default pipe rules (`D:(A;;FR;;;WD)(A;;FR;;;AN)…`) let Everyone and
Anonymous open the pipe to read. Such a handle gets nothing, but it held one
of the 64 connection slots for the 10 s handshake deadline. So once it
listens, and before it writes the record, the service replaces the rules,
protected from inheritance, with `D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;<this
account>)` (`restrictWindowsPipe`, `lib/paths.ts`): one PowerShell call, about
1 s, opens the pipe with `ChangePermissions` through .NET's
`NamedPipeClientStream`, with no compile. The rules hold for the instances
libuv creates later; on the VM a second account then got `EPERM` even to
read. Its one connection fails the handshake and is dropped.

Remote clients are not refused at the pipe. Windows' way,
`PIPE_REJECT_REMOTE_CLIENTS`, is a flag when the pipe is created, which libuv
doesn't expose. A deny rule for the NETWORK SID is no substitute: an SSH
logon carries it, so the owner's own SSH session and the service started in
it were refused on the VM. A network client therefore has to be this account
(or SYSTEM, or an administrator) and hold the key from the private profile.
The VM runs no SMB server, so this was not tried over the network. Creating
the pipe natively with the flag is a follow-up task.

On stop the service removes the record if it still names its pipe. A
crashed service leaves it, and the next client gets "Service unavailable":
the pipe is gone. The POSIX check for an older service's socket is skipped:
no older service ran on Windows.

### Stop

`service stop` asks over the pipe: the service closes each worker's stdin and
waits, as on POSIX. Windows has no `SIGTERM`, and a kill ends a process but
not its children, so `endWorker`, which both `stop` and `halt` (remove,
reload or pause with `--interrupt`) use, has one forced step on Windows: the
slice 02 tree kill of the worker at 75% of the 35 s deadline, unless the
worker already exited: then a child still holds its output, and its PID may
be another process's, so only its close ends the wait. The worker counts as
ended only when it closed and the kill succeeded (or found the
worker already gone); a kill that fails or never ends fails the stop, though
the worker closed. One deadline covers both, `max(35 s + 1 s, 75% + 10 s)`,
36.25 s, which gives the 2 s helper room and ends before the client's 40 s
request timeout and the foreground wrapper's 40 s, so "Worker cleanup could
not be confirmed" reaches them. A foreground `service start` asks the service to
stop over the pipe on Ctrl+C after `ready`, killing its tree only after 40 s.

### Locks

On Windows `acquireLock` opens the lock file with libuv's
`UV_FS_O_EXLOCK` (`0x10000000`), a handle that shares nothing: no other
process can open, read or delete the file while it is held. The kernel
closes the handle when its process ends, however it ends, so there is no
stale lock to take over and a reused PID never holds one; the `ps` start time
and the link-and-reclaim steps are POSIX only. The role is written to
`<lock>.holder` beside it, since no one else can read the lock. The file
stays after release: deleting it after the close could delete the next
holder's; release empties `.holder` first. Another program's brief open,
such as a virus scanner or the indexer reading a file just written, also
refuses the exclusive open. So a busy file whose `.holder` names a live
process is reported held after five tries 25 ms apart, and one whose
`.holder` is empty or names a dead PID is retried for 2 s, then reported held
by "unknown". `lockHolder` opens the file to read: busy with a live role
means held; busy without one is another program, and reads as free. The
flag is libuv's, not a documented Node one; the cross-process lock tests fail
if a Node upgrade drops it. Leases use the same lock, so a foreground `connect --profile`
and a service worker never both own a project.

## Enrollment

Slice 08. `convoy environment enroll`, without `--env`, enrolls this machine
as a personal shared environment, as on macOS and Linux
([user environments](cli-user-environments.md#enrollment)). The owner approves
the code in a browser, enroll starts the service with `-b`, and Settings shows
the environment Online. Windows is always shared, so there is no mode choice.
The CLI has no team enrollment, so no request can be downgraded to a personal
one. Before Docker, approval or any write, these refuse:

- through the root hook: `--env`/`--environment` on enroll, unenroll,
  `service`, `attach`, `project` and `keys`, the other `environment`
  commands, `--mode isolated` and bare `convoy run`
  ([Refused before side effects](#refused-before-side-effects));
- where they are read: a profile saved with `isolated = true`, an isolated
  registration, and an isolated machine record. `project add` and the service
  snapshot refuse a shared registration saved with `isolated = true`, so
  neither add nor reconcile launches a worker for it.

Enroll checks before the browser step what it would write and start. First
the reads, which write nothing (`windowsServiceMode`): `config.toml` and its
registrations, the managed credential store the service reads at startup,
and the machine record. Then it creates `.convoy` if missing (what a new
folder inherits is only known once it exists) and checks it
(`verifyPrivateRecord`), then the service state (`servicePaths`). A refusal
there mints no key.

`--remote` and an SSH `--target` still forward to Linux.

### Private records

Two records hold keys outside the service folders: `~/.convoy/environment.json`
(each enrollment's environment key) and `~/.config/convoy/config.toml` (each
registration's key, backend URL and folder). On Windows `verifyPrivateRecord`
(`service/paths.ts`) applies the [service state](#service-state) rules to
them, in one PowerShell call:

- HOME and every folder above it: the ancestor and profile rules.
- Each folder between HOME and the record (`.convoy`; `.config` and
  `.config\convoy`): the private rule, and a real folder, not a junction.
- The record, when it exists: a regular file with one link that passes the
  private rule.

The chain's file IDs are read again after the call. If a folder or the record
appeared or was replaced meanwhile, the check runs again, up to three times,
then refuses with "… kept changing while Convoy checked it".

`mutateConfig`, which every `config.toml` writer goes through, runs it under
the lock when the copy it read there holds a registration: a rewrite carries every
registration into a new file that inherits the folder's rules, so without it a
settings change (`project set`) would turn a refused file into an accepted
one. This covers `project remove` too, so a file refused for its permissions
is repaired (remove the grant) or deleted before anything rewrites it;
`project remove` still removes an isolated registration from a file that
passes. `readLocalEnvironment` runs it first, so only a record that is really absent
reads as "not enrolled"; a denied lookup or a dangling link refuses. `updateEnrollment`,
`saveLocalEnvironment` and the isolated claim run it after creating `.convoy`
and before writing. `readRegistrationConfig` runs it on `config.toml` before
parsing, for every reader that runs or opens a registration: the service
entrypoint and each reconcile, `service start`, `project add` (before the
backend or a clone), `project list`, `shell`, `login`, `check` and account
status. `sharedServiceSnapshot` itself reads nothing. The shared registration
writer (`saveProjectRegistration`, used by `project add` and the service's
`project.add`) creates `.config\convoy` and checks it and `config.toml` before
it takes the config lock, so the first registration never writes its key
into a folder nobody checked. `project shell`, `login`, `check` and account
status also refuse the selected registration if it was saved with
`isolated = true` or is an isolated registration, before anything spawns or
the backend is probed; `project list` and `remove` stay available. Other `config.toml`
readers (`connect`, `setup`, `project remove`, `keys`) don't run it, and
their writes check only a file holding registrations: the file is the owner's, and only the code that runs a registration's
folder with its key needs the proof. A failure names the path and the account
it found ("Unsafe service state: … grants access to Users (S-1-5-32-545) …"); a
hard-linked record reads "Unsafe file …: it must be a regular file with one
link. Delete the extra link, or recreate the file."

A process remembers each path that passed with the file ID it had (`lstat`
`ino`), shared by both records, so HOME and its ancestors are read once. A path
whose ID changed, such as a folder removed and recreated or a record renamed
into place, is read again; one that is missing is never remembered. Enroll and
the config writer create each replacement in the checked folder, so it
inherits the folder's rules, and the next reader checks it once. Each record's
failed check is kept for a minute, apart from the other record's, so the
service's 2-second reconcile and 1-second status reads don't rerun
PowerShell; a changed file ID is checked at once. Reconcile logs the reason
once ("Invalid configuration; keeping last valid workers. Unsafe service
state: …", cut to the log protocol's 256 characters) and keeps its running
workers, except a worker whose enrollment the heartbeat found deleted or in
use elsewhere: that one stops, whatever the config. The monitor keeps the last
enrollments it read, so a confirmed deletion still counts while the record
can't be read.
An enrollment record that can't be read does the same: the service never
treats it as "not enrolled", which would move registrations to their own
keys.

Each private file is written to a temp file and renamed into place. Windows
refuses the rename (`EPERM`, `EACCES` or `EBUSY`) while another program, such
as a virus scanner or the search indexer, holds either file without delete
sharing. `replaceFile` (`lib/paths.ts`) then tries again for about 1.3 seconds
and fails if the file is still held; the previous file stays. The two records,
the credentials store, `remotes.json`, the service's `control.json` and the
sign-in launcher's files use it, most through `publishFile`, which also deletes
the temp file after a failure. If that delete is refused too, the temp file stays in
the same private folder, the error names the failed write, and no lock is kept.

The enrollment record and `remotes.json` get about 5.1 seconds instead
(`COMMAND_FILE_WAIT`): only commands replace them, and their lock waits longer
than that. The other files keep 1.3 seconds, because the wait blocks the process
and the running service writes most of them:

- A client gives up on a new connection after 10 seconds. A save can wait 5
  seconds for the config lock first, so 5.1 more would pass that limit before any
  access check. Measured: with the service blocked for 7.3 seconds a client
  connects; at 10.4 seconds it reports a failed pipe authentication.
- The config lock is held during the save, and other commands wait 5 seconds for
  it. A save that takes longer makes them fail with "Config is locked".

Before giving another file the longer wait, check that the service never writes it.

The wait must not overwrite a newer save. `config.toml` and the credentials store
already hold a lock from the read to the rename. On every platform the enrollment
record and `remotes.json` do as well (`withRecordLock`, waiting up to 10 seconds
for another command); the lock ends with its process. On Windows the empty
`<file>.lock` and `<file>.lock.holder` stay beside the record, as a lease's do.
The mode record is only ever created, by a link that never replaces a file, under
the same lock. The login job has no lock: it is rebuilt from the installed CLI, not
merged with what was read, and without the Run value a recreated one starts nothing.

`readImageRecord` reads nothing off Linux. There `/etc/convoy-environment.json`
resolves to `C:\etc\…`, which any authenticated account can create, and a
planted record would move the setup root to `/workspace`.

### Projects

`project add`, the TUI's Add project and setup requests from the web register
shared projects as on POSIX
([Registration](cli-shared-environments.md#registration)). On Windows:

- Overlap checks between profile folders ignore case, so `C:\Users\me\Demo`
  and `c:\users\me\demo\sub` overlap. The folder is saved in its on-disk case
  (`canonicalPath`).
- Workers get the allowlisted environment and the profile as their working
  folder ([Service](#service)). Provider variables pass through neither hop,
  start to service or service to worker.
- `project shell` opens `ComSpec` (else `cmd.exe`) in the project folder, not
  `$SHELL`.
- `project login` runs Codex, Claude Code and Antigravity's own login through
  the executable their status check resolved; slice 08 didn't run these on
  Windows. Cursor and OpenCode log in through `/bin/sh -c 'exec /usr/bin/env …'`
  on POSIX, which Windows lacks, so there they refuse before spawning
  anything: "Signing in to OpenCode from Convoy is unsupported on Windows. Run
  opencode auth login yourself on this account."
- `project check` runs in-process, as on POSIX.
- A shared setup from the web needs a folder of `~/` and plain names: no
  leading separator, no `.` or `..` part, no drive (`:`). The same `join` the
  setup then uses must resolve inside the profile with links followed
  through the deepest existing ancestor, then `relative`. A part that exists
  but can't be resolved (a dangling link, a folder Convoy can't open) refuses,
  since it proves nothing about where the folder lands. A leading `/` would land on the drive root, where Authenticated
  Users may create folders, so another account could prepare or later change
  the checkout. The setup fails with "On Windows, the project folder must
  start with ~/, inside your profile." `project add <folder>` takes any folder
  the owner names; Convoy doesn't check a project folder's rules.

### Revoking

As on POSIX ([Deleting](cli-user-environments.md#deleting)). Delete in
Settings deletes the environment key; the service's next heartbeat gets
`unauthorized` and halts that backend's workers through `endWorker`, Windows
tree kill included. After a restart the first heartbeat gets the same answer,
so those registrations never start on the deleted key.

`unenroll` deletes the key and drops the enrollment at once, before any
heartbeat. That backend's registrations then run on their own saved keys, as
on POSIX: one set up from the web saved the environment key, which is now
deleted, so it fails after its retries; one added by hand with its own key
resumes. Enrolling again creates a new environment.

### Managed keys

Slice 10. `convoy keys` manages the store, `credentials-v1.json` beside
`config.toml`, as in any shared environment
([Credentials](cli-shared-environments.md#credentials)). Keys go in through a
masked prompt, `--stdin` or `--from-env`. `keys use <name> --runtime <runtime>
--profile <profile>` binds a registration. `unassign` disables the runtime, and
only `--native-login` returns it to the account's own login. `rotate`,
`rollback`, `disable`, `remove` and `status` work too. A running service
applies a change through `credentials.mutate`. The project's worker picks it
up after `service reload --profile <profile> --interrupt`. Windows is always
shared, so `remove` refuses while a binding or an extra Claude Code key names
the entry, and leases don't count. A running project keeps a removed key until
it reloads.

The store's POSIX checks (owner uid, mode bits, an `O_DIRECTORY` sync) can't
pass on Windows. There `CredentialStore` uses the [private
record](#private-records) rules instead:

- Each write, under the writer lock, and each read where the store or its
  marker exists, runs `verifyPrivateRecord` on `credentials-v1.json`. The
  write's check reads every descriptor afresh (`fresh`): a grant added to the
  folder since the process cached its check keeps the folder's file ID, and
  the service runs for days. Under the lock no other writer replaces the
  store mid-check, so concurrent writers don't refuse each other with "kept
  changing". The empty lock folder may be made before the check; a refusal
  removes it, and nothing else is written. `keys` takes the config lock first,
  which writes into the same folder, so `mutateCredentials` checks and makes
  the folder before taking it (`prepare`): a missing folder as far as it
  exists, an existing one by its native path, which shows a junction above it
  without a PowerShell call. Off Windows `prepare` does nothing, and the
  config lock makes the folder as before.
- A failed check withdraws what its batch approved earlier, so a read or a
  launch in the same process refuses the file too, not just the write that
  found the grant. The next write's fresh check passes once the rules are
  repaired. That covers HOME and its
  ancestors, `.config` and `.config\convoy` (private, real folders), and the
  store (a regular file with one link that passes the private rule). A missing
  folder is checked as far as it exists, created, and checked again. A
  junction above it is named, not followed. When neither file exists, the read
  checks nothing and returns no bindings, so `connect` and `keys list` pay
  nothing; slice 08 keeps `connect` unchecked for `config.toml` too.
- One lookup decides. A lookup that fails with anything but "not found" runs
  the check, so it is never read as "no store"; that covers a junction Windows
  won't follow or a folder Convoy can't open. The check returns the store's
  file ID, and the handle the read opens must have that ID. A store that
  appears after the lookup, or is replaced after the check, is refused with
  the generic "Cannot read managed credentials" error.
- A refusal names the path and the account. It is a `ServiceStartupError`
  outside the read's generic error, since it holds no secret, so startup and
  reconcile log it, and a request through the service (`credentials.mutate`)
  returns it: the service passes startup errors through by type, cut to the
  protocol's 512 characters.
- The lock folder, the temp file and the `.enabled` marker are created in the
  checked folder and inherit its rules. The private rule requires the folder
  to pass a rule to new files, and every entry in it, inherit-only ones too,
  to name only this account, SYSTEM or Administrators. An existing marker is
  checked for type and link count; the lock is a folder `mkdir` has just
  created, so it needs no check.
- Each replacement is checked on its first read, the writer's own too. With
  the write's fresh check, a key change costs two PowerShell calls.
- Atomic replacement, the `mkdir` writer lock, the file `fsync` and redaction
  work as on POSIX. The folder `fsync` is skipped, as in `toml.ts`, because
  Windows can't open a folder for it.

A writer that stops before its rename leaves its temp file,
`credentials-v1.json.<uuid>`, so readers and the next writer use the previous
store. A first write killed after it made the `.enabled` marker leaves no
previous store, and reads and writes then fail closed as for a lost store.
Remove the marker only if no store was ever written: the leftover temp file
is the first write's, and no backup holds a store. Otherwise restore the store
from a backup. The temp file holds the whole new store, keys included; delete it. A
writer killed while it holds its locks leaves `config.toml.lock` (`keys` takes
it first) and `credentials-v1.json.lock`. The next writer refuses with "Config
is locked…" or "Managed credentials are locked…" until the owner, having
checked that no writer runs, removes both, as on POSIX. The rename waits out
another program as in [Private records](#private-records). If that program
holds the store longer, the change fails, the previous store stays, and a
retry works.

## Local in the TUI

Slice 11. `convoy tui` manages the Local service as on macOS: start it while
offline, reconnect, stop it, enroll and unenroll, add a project, pause,
reload, check, remove it, set its concurrency, open its shell, sign in and
manage keys. Each action runs the code its command runs, so its refusals are
the ones above.

- Local's row reads `pipe`. Its endpoint is the private record
  `~\.convoy\service\control.json`: the pipe's name changes at each start.
- Hidden, because nothing on Windows can run them: Add environment (the
  sidebar row, `E`, its key hints), which creates managed Docker, and
  managed Docker records in `~/.convoy/environments`, without a warning. The
  choice between shared and isolated never opens. An SSH target keeps its own
  actions: what a target offers follows the target, not the client
  ([Linux SSH targets](#linux-ssh-targets)).
- A service that isn't running, a stale record and a dropped connection retry
  every 3 s. A `ServiceEndpointError` (unsafe state, an invalid record, a pipe
  that failed the handshake) retries every 30 s, and `f` retries at once: each
  try can run PowerShell, which blocks the screen for about a second. macOS
  and Linux use the same interval.
- Start runs `service start -b`. What it warns about, such as a job the
  service can't leave, joins the action's result. Printed, it would tear the
  frame. After a detach there is no frame: once the shell's screen is back, it
  reads "Finishing the service start…", then the result: "Service started.",
  with a warning after it if there is one, or the failure. The
  same on macOS and Linux.
- Update CLI is offered as on macOS and Linux
  ([Local service restart](cli-update-notice.md#local-service-restart-os-3299)).
  `update.json` is saved like the other settings files, with a retry while
  another program holds it. Updating a running service has not been tried live
  on Windows.
- Project shell, sign-in, enroll and unenroll take over the terminal. Ctrl+C
  there reaches the program that has it, not the TUI, which redraws when that
  program ends.
- The TUI uses the alternate screen only in Windows Terminal (`WT_SESSION` set
  and `TERM_PROGRAM` not `vscode`, since VS Code started from Windows Terminal
  inherits the first). Elsewhere, such as an SSH session, Windows' own
  `conhost.exe` hosts the console. Build 26100.10248 crashed with an access
  violation on every quit or handoff that left the alternate screen, and took
  the shell with it. There the TUI draws on the normal screen instead: before it
  draws it scrolls what is there into scrollback, such as a handoff's output, and
  it clears its own frame when it leaves. Small Ink apps and plain escape sequences didn't
  reproduce the crash, so its exact trigger is unknown.
- The "Update available" prompt before the TUI keeps raw mode on until its
  reader has stopped. Node's readline does it the other way round, and Windows
  then can't cancel a later console read: every quit after that prompt waited
  for Enter. Seen on Node 24.24.0, over SSH and in Windows Terminal. Ink does the
  same when the TUI hands the terminal to a project shell or a sign-in, so that
  handoff keeps raw mode on as well (slice 12, `keepRawMode`).
- A connection error shows up to eight lines, on every platform, so a refusal
  fits whole at 80 columns: the path, who has access, who may have it, the docs link, then
  "Checking every 30 s." Credentials and Agent runtimes need the rows, so an
  error above three lines shows two and "[d] Details has the full message". The error and the stale marker stay while you switch
  between Local's views, until the new connection's first snapshot is in, and `f` replaces an
  attempt that hangs before that, except in Credentials and Agent runtimes, where
  it refreshes their own list (Credentials on an SSH target that failed to connect
  retries the connection). The snapshot
  also clears "Service disconnected" from an inspection made while offline.
- A project's shell reads "Project shell", not "Private project shell", on every
  shared target, SSH ones included: it runs as this account, with its logins.
- Cursor's sign-in note leaves out the `NO_OPEN_BROWSER=1` prefix, which
  neither cmd.exe nor PowerShell can run.

## Linux SSH targets

Slice 12. A Windows client adds, lists and manages Linux targets as macOS and
Linux do ([cli-remote.md](cli-remote.md)). Windows is never the target:
`service bridge` refuses there.

- **Saved targets.** `~\.convoy\remotes.json` names the host ssh connects to
  and the command it runs, so it gets a
  [private record's](#private-records) check instead of mode bits:
  `verifyPrivateRecord` before each read, and again, uncached, before each save in the folder the
  new copy inherits its rules from. A missing file reads as "no targets"
  without PowerShell. A check costs about a second, once per process. The TUI
  shows a refusal as a warning and still opens Local.
- **ssh.** `spawn("ssh")` finds the first `ssh.exe` on `PATH`, normally
  Windows' own OpenSSH client. The working folder is never searched
  (`NoDefaultCurrentDirectoryInExePath`). Node quotes the arguments and ssh
  passes the remote command on as one string, so POSIX paths and the target's
  own quoting arrive unchanged.
- **Overlapped pipes.** `ssh.exe` 9.5p2 hangs on the pipes Node makes by
  default (`stdio: "pipe"`): with an open one as stdin it never connects, with
  one as stdout and no console it never exits, and with one as stderr it
  doesn't exit once the connection drops. So the bridge and captured
  commands use Node's `"overlapped"` pipes, which are the same as `"pipe"` on
  macOS and Linux. A forwarded command gives ssh the terminal itself. Whichever
  of its stdin, stdout and stderr isn't a terminal, such as a pipe from an agent
  or a script, is relayed through an overlapped pipe, on Windows only. An input
  that stays open doesn't keep the command running. When the reader of a relayed output
  goes away (`convoy service logs --remote vm | head`), or a relayed stream
  fails, Convoy ends ssh and the command fails.
- **No multiplexing.** Windows' OpenSSH can't share a connection between
  processes. With `ControlMaster auto` and a `ControlPath` in the account's
  config it prints "getsockname failed: Not a socket" and hangs without
  running the command. So on Windows every call adds `ControlMaster=no` and
  `ControlPath=none`. Convoy itself never relied on sharing. Elsewhere the account's setting stays.
- **Refusals follow the target.** `--remote`, and `--target` naming an SSH
  remote, skip the [Windows refusals](#refused-before-side-effects), so
  `remote add --mode isolated` and isolated projects work on a Linux target
  that supports them. Local still refuses them.
- **Failures.** A missing `ssh.exe`, a login that would need a prompt and a
  dropped connection end with ssh's own error. A command whose connection
  drops fails (exit 255; `ssh.exe` itself ends with -1) even if the target had already printed its success line, and a
  bridge request that got no answer names its request ID.

## Test suite

`src/__tests__/setup.ts` gives every test file a disposable profile: `HOME`,
`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, the XDG folders, `TMP` and `TEMP`
point into one private folder, removed after the file. `TMP`/`TEMP` matter on
Windows only, where the temp folder sits inside the profile. `TMPDIR` stays,
so POSIX socket paths keep their length. On macOS the folder is under `/tmp`
for the same reason, spelled `/private/tmp`: every platform builds it from the
canonical path, since private-state checks refuse a HOME under a link
(slice 10). On Windows, `os.homedir()` also follows a test's `HOME`
stub.

`writeNodeCommand` (`src/__tests__/test-helpers.ts`) writes a fake runtime
that runs anywhere, with only its own folder on `PATH` too: a shebang file
naming the test's Node on POSIX, and on Windows a `.js` file with npm's real
`.cmd` shim text. The fakes for every runtime but OpenCode, whose tests fake
`spawn`, use it, so they also exercise the shim parsing. Tests against a real runtime are separate and gated
(`REAL_CODEX_TEST`, `REAL_CLAUDE_TEST`), because a fixture proves only
Convoy's side. The real exec test points Codex at a local Responses
server through a throwaway `CODEX_HOME`, so it needs no credentials and no
model request leaves the machine; `NO_PROXY` keeps an inherited proxy out of
the loopback requests. That profile also turns off the plugin and
app features, which otherwise clone `github.com/openai/plugins` (110 MiB) at
startup. Other startup traffic Codex may send is not ruled out.

The other fake commands are `/bin/sh` scripts. `fakeCommandPath`
(`src/__tests__/test-helpers.ts`) puts their folder first on `PATH` and throws
unless each fake resolves there, so a broken fake never runs the real command.
Tests whose fakes stand in for `npm`, `gh`, `docker` or the
devcontainer CLI skip on Windows (`POSIX_FAKES`), because Windows runs neither
the scripts nor their shebangs. The SSH tests' fake is a Node script
(`remote/__tests__/fake-ssh.mjs`) that the mocked `spawn` runs in place of `ssh`,
so they never reach a real host and run on Windows too. There it decodes the
remote command and joins the test's service itself, because the Linux target's
`sh` is missing. Git hooks are `/bin/sh` scripts too, and MinGit
has no `sh`, so the checkpoint tests whose hooks slow Git down skip there. Each slice builds the Windows fixture for the
commands it delivers: Codex app-server in 02, Codex exec and Claude Code in
03–04, Git in 05, Bash in 06, and SSH in 12. Managed Docker stays refused, so
its fakes stay POSIX-only.

Git tests run the real `git`. On Windows the setup builds its folder from the
native realpath of the temp folder, since CI's `TEMP` is an 8.3 name that
Git prints long; the thread processor's Git fixtures resolve their own root,
for a symlinked `TMPDIR`. The setup also sets `core.autocrlf=false` through
`GIT_CONFIG_COUNT`, so fixtures are byte-exact everywhere; one checkpoint test
turns it back on to cover CRLF. Every spawn costs about 300 ms on the VM, so
on Windows the test and hook timeouts are 90 s (`vitest.config.ts`),
`vi.waitFor` (`setup.ts`) and `expect.poll` wait 30 s by default instead of
1 s, and history fixtures write their 50-commit chains with one `git fast-import`. A test that times out while
Git still runs in its folder fails its teardown with `EBUSY`, so that error
usually points at the timeout. Skipped on Windows, with reasons: symlink
reads (Developer Mode), an unreadable folder (mode bits). Script runner and
setup-script tests need Git Bash and skip with MinGit alone; `findGitBash`
and the missing-Bash refusal run everywhere (the refusal on Windows only), on
a fake install through `GIT_EXEC_PATH`. In Git Bash `$!` is an MSYS PID, so
tests read the Windows one from `/proc/<pid>/winpid`. Git Bash takes about a
second to print one, so timeouts that must land after it are 1.5 s there.
The thread processor's teardown retries a folder a stopped setup's kill
still holds. The Copilot runner's does too: the tree kill at run end takes about
2 s, and Copilot's working folder can't be deleted before that.
The keys and credential tests keep their stores in the test profile, because a
Windows store must sit under HOME. Their link cases use junctions and hard
links, which need no Developer Mode. Their mode-bit cases, the file symlink
case and isolated direct connects skip on Windows (slice 10).
The TUI's service fixtures listen on a named pipe on Windows
(`src/__tests__/test-service.ts`, without a Vitest import, because the renderer
drivers run under `tsx`). Skipped there: the PTY tests (Linux only) and managed
Docker records.

### Skipped on Windows

What a full run skips there, by category. Each skip sits next to its reason
in the test:

| Skipped | Why | What covers Windows |
|---|---|---|
| Managed Docker: `environment/workflow.test.ts`, `docker.test.ts`, host folder mounts, managed records in `shell.test.ts` and `remote/command.test.ts`, the runtime probe in `environment/resolution.test.ts` | Refused on Windows | The refusals: `resolution-windows.test.ts`, `environment/command.test.ts`, `service/command.test.ts` |
| Isolated projects: `project/launcher.test.ts`, `launcher-credentials.test.ts`, the isolated parts of `project/workflow.test.ts`, `connect.test.ts` and `environment/resolution.test.ts` | Refused; they need the Linux launcher and accounts | The same refusals; `service/workflow-shared.test.ts` and the shared parts of the same files, and all of `project/worker.test.ts` |
| Team environments: isolated records in `enroll.test.ts` and `enrollments.test.ts`, the Space's Git helper | Team workspaces need isolation | Shared enrollment in the same files |
| Mode bits, POSIX ownership, unreadable folders | Windows uses ACLs. `convoy init`'s Antigravity config has no Windows check: it keeps the rules of the user's `~\.gemini` | `paths-windows.test.ts`, the Windows cases in `paths.test.ts` and `store.test.ts` |
| File symlinks in the store, Git and private-state tests | Need Developer Mode | Junction and hard-link cases |
| Folder links: Antigravity's per-run `--gemini-dir`, the MCP config scan through a link | Need Developer Mode, or a junction Windows won't open | Nothing; no slice claims Antigravity |
| A file name that isn't UTF-8 (`worktrees.test.ts`) | Windows file names are UTF-16 | Nothing to cover |
| The kernel singleton lock and its supervisor (`service/lifecycle.test.ts`) | Linux only: they need `flock` | The holder-death and contention tests in `service/paths.test.ts` |
| Takeover of a dead owner's lock (`service/paths-lock.test.ts`) | Windows has no takeover: the kernel frees a dead holder's handle | The same tests |
| A folder name ending in a carriage return (`worktrees.test.ts`) | Windows file names can't hold one | Nothing to cover |
| A process that ignores `TERM` (`precheck-op-processor.test.ts`), the sweep of a thread's escaped processes and the OOM priority (`process-group.test.ts`) | POSIX signals and process groups; the priority is Linux only | The Windows tree-kill cases in `process-group.test.ts` and the hard abort in `claudeCode/sdk.test.ts`; Windows has no OOM priority |
| PTY tests | Need Linux's `script` | Manual runs in the [verification record](#verification-record) |
| Fake `npm`, `gh`, `docker`, devcontainer CLI, slow Git hooks | `/bin/sh` scripts | Nothing on Windows; the code is shared |
| The bridge (`bridge.test.ts`) and the target's `sh` launcher in `ssh.test.ts` | They run on the Linux target | Nothing to cover |
| Cursor's sign-in through `/bin/sh`; OpenCode's server start and stop | Refused; no slice claims OpenCode | The refusal in `launcher-shared.test.ts`; `process-group.test.ts` for the tree kill |
| Copilot: `convoy acp` (`acp/command.test.ts`), its file and terminal requests, process groups and a temp folder linked into the workspace (`acp/runner.test.ts`) | `/bin/sh` fakes, POSIX process groups and symlinks | Nothing: Copilot on Windows is unverified ([cli-acp-runtime.md](cli-acp-runtime.md)). Its other runner tests run there |
| The devcontainer's firewall script and container setup | Run in a Linux container | Nothing to cover |

Three groups can run on Windows but need a switch, so a plain run skips them:
the real Codex tests (`REAL_CODEX_TEST=1`) and the real Claude Code test
(`REAL_CLAUDE_TEST=1`), which CI runs in their own steps, and the launcher's
registry round trip (`TEST_WINDOWS_HKCU=1`). The last one writes the account's
real `HKCU` Run key, so CI leaves it off. It ran on the VM's test account
([verification record](#verification-record), OS-2783).

## Native CI

The `cli-windows` job in `.github/workflows/ci.yml` runs on `windows-latest`
for every pull request. As of slice 12 it is not in `ci.yml` on `main` and has
not run: agents' push tokens can't change workflow files, so a maintainer has
to add it. The same change makes the Linux `cli` job run the packed smoke.
Steps, all required:

1. `pnpm install --frozen-lockfile` on a default checkout.
2. A snapshot of the runner's profile, minus `AppData\Local`,
   `AppData\Roaming\Microsoft` and the registry hive (`ntuser*` in the
   profile's root). A folder it can't read is listed as unreadable and raises
   a job warning.
3. Build typecheck and `npm pack`.
4. `scripts/packed-smoke.mjs`. It installs the tarball with npm into folders
   with spaces and a throwaway profile, with npm's cache inside it. Then it
   checks `--version`, the refusals above and that nothing was written. On
   Windows it then seeds a profile with `isolated = true`. `setup --force`
   and `connect --json` must refuse it with no backend request, one `failed`
   event and the file unchanged. Last, it signs in against a fake backend:
   `setup` with an API key, an authenticated `projects list`, then
   `config delete`. A read after that exits 1 with "No Convex URL
   configured", and no later request carries the key. Before signing out,
   it runs `convoy connect` twice, from the installed package and through
   `npx --package <tarball>`, with no global Convoy on `PATH`. A fake Codex,
   installed by npm so Windows gets npm's real `.cmd` shim, runs during
   detection. It records which `convoy` its shell finds and what that
   `convoy --version` prints: the bridge's own shim, and the bridge's version.
   The same npm package shadows every other runtime name with a decoy that
   exits 1, and the bridges get no provider credentials, so the smoke never
   starts an agent installed on the machine. Claude Code detection resolves
   `claude` like the launch does, so it finds the decoy first too.
   The packed `killProcessGroup` then stops each bridge. The fake is a minimal
   Convex sync WebSocket that answers `projects/core:listAccessible` only for
   its key. A timeout or a signal fails the smoke; on Windows a timeout kills
   the whole process tree.
5. The whole CLI suite. Vitest also fails it on an unhandled error. It only
   prints a message for a worker or a run that won't close, so this step and
   the next two look for that message and fail. What skips, and why, is in
   [Skipped on Windows](#skipped-on-windows). The runner's Git for Windows
   has Git Bash, and the step sets `VITEST_REQUIRE_GIT_BASH`, so a lookup
   that stops finding it fails the step instead of skipping the script
   tests. The JSON report is uploaded.
6. A real Codex from npm: the gated app-server test resolves npm's shim, gets
   the real server's answers up to `account/read` (the test profile has no
   login), and leaves no `codex` process. The gated exec test detects the
   version, streams an answer from the local Responses server, resumes that
   session, then stops a turn the server holds open, and leaves no `codex`
   process. The step fails unless both ran.
7. A real Claude Code from npm (`@anthropic-ai/claude-code`, pinned): the
   gated test (`REAL_CLAUDE_TEST`) detects the version through npm's native
   shim. A local Messages server answers through the private `--settings`
   file (`ANTHROPIC_BASE_URL`, a fake key, a throwaway `CLAUDE_CONFIG_DIR`,
   nonessential traffic off). The throwaway config's own `settings.json`
   points at a second local server that answers 400. The run's key is in its
   environment too, so only that decoy shows whether Claude Code read the
   file: without `--settings` the run fails in under a second. The test
   resumes that session, stops a turn the server holds open, and leaves no
   `claude` process. The step fails unless it ran.
8. Fails on a surviving `node`, `ssh`, `gh`, `docker`, `codex` or `claude`
   process, and on any change in the profile snapshot.

There is no failure allowance and no diagnostic run: a test that can't run on
Windows skips with its reason, and anything else must pass.

## Verification record

Slice 01, 2026-12-15, Synology VM, Windows 11 26H2 (build 26300) x64,
standard account, Node 24.24.0, npm 11.21.3, pnpm 10.13.1, MinGit 2.56.1,
over SSH, no WSL:

| Check | Result |
|---|---|
| Fresh clone, `pnpm install --frozen-lockfile` | Fails: untrusted junction (above) |
| Fresh clone, hoisted install | Passes |
| `pnpm cli:build` on the hoisted install | Passes |
| Packed 0.236.0 smoke: install, refusals, no profile writes, sign in with a key, read, sign out | Passes |
| Real profile before and after the full suite | Unchanged |
| Full suite (diagnostic) | 1902 passed, 950 failed, 57 skipped, 115 unhandled errors |
| Browser sign-in approval | Not verified: needs a person to approve it |
| `cli-windows` CI job | Not run yet |

Slice 02, 2026-12-15, same VM and account, over SSH, no WSL, in folders with
spaces. Codex CLI 0.177.4 from `npm install -g`, packed CLI 0.237.0:

| Check | Result |
|---|---|
| `taskkill /PID <own pid> /T /F`, `Get-CimInstance Win32_Process` | Both "Access denied" |
| `executable-resolution`, `process-group` tests: a real wrapper, child and grandchild exit; a concurrent tree survives; the next run starts and stops | Pass |
| Codex app-server runner tests on the npm-shim fixture | 148 of 148 pass |
| Agent `convoy` tests (spaces, `ü日`, `& \| ^` in the folder and arguments) | Pass |
| Packed smoke, including connect from the install and from `npx` | Pass; npx took 208 s on a cold cache |
| Real Codex, test profile without login: answers through npm's shim, no `codex` left | Pass |
| Real Codex turn on Bedrock (`global.openai.gpt-6-astra`) through the built runner: app-server events, a shell command, the answer | Pass, 37 s |
| Stop during that turn's 2-minute shell command | 3 processes (wrapper, `codex.exe`, the command's `node`) before Stop, 0 after |
| The bridge terminated (no exit handlers) during the same kind of command | 3 before, 0 after |
| A kill requested before a tree started (the reused-PID case) | The tree survived |
| `convoy setup` with an API key, `convoy connect` in a Git repo named `demo repo ü`, Codex on Bedrock from `~/.codex/config.toml` | Connected; the web showed the path intact and `codex@0.177.4` |
| A thread started from Convoy: the agent ran `convoy --version` (0.237.0, the bridge's shim; no global Convoy on `PATH`), wrote `hello from windows ü.txt` and attached it | App-server events only, no exec; the CLI printed "Attached 1 file to the reply" |
| Stop from Convoy during a 5-minute shell command | Codex, its npm wrapper, the agent's PowerShell and the command's `node` exited; the bridge stayed |
| A second run on the stopped thread, Stop again while another thread's run kept going | The second run started; Stop left the other run's 3 processes running, then stopped them too |
| Browser sign-in approval | Not verified: needs a person to approve it |
| `cli-windows` CI job | Not run yet |

Slice 03, 2026-12-15, same VM and account, over SSH, no WSL, in folders with
spaces. Codex CLI 0.177.4 from `npm install -g`, packed CLI 0.239.0. The repo
folder's non-ASCII name was `demo repo ├╝`: the setup script was decoded in the
console code page.

| Check | Result |
|---|---|
| Codex exec and app-server runner, process-tree and resolver tests on the npm-shim fixture | 212 pass, 5 gated or POSIX-only skips |
| Real Codex exec against a local Responses server: version, an answer, resume, Stop of a held turn, no `codex` left | Pass, 25 s |
| Real Codex app-server test (slice 02), in the same serialized step | Pass |
| Packed smoke, including connect from the install and from `npx` | Pass on a quiet VM. A run alongside npm installs and Codex tests failed at `npx`: the fake Codex's `convoy --version` outran detection's 10 s timeout |
| `convoy connect --codex-exec` in a Git repo, Codex on Bedrock from `~/.codex/config.toml` | Connected; `codex=exec`, `codex@0.177.4` |
| A thread started from Convoy: `convoy --version`, a file written and attached | 0.239.0 from the bridge's `convoy.cmd`, no global Convoy; "Attached" |
| A second message on that thread | Resumed the session: it named the file from the first turn |
| Stop during a 5-minute `node` command with a child, while a second thread ran the same | The stopped run's wrapper, `codex.exe`, shells, command and child exited; the other run's wrapper, `codex.exe`, command and child kept running |
| A new run on the stopped thread | Started and answered |
| The bridge terminated (no exit handlers) during the second thread's command | Every process of that run exited |
| Restart right after | "Session conflict" until `connect --force`, which failed the dead run with "CLI session replaced by a new connection"; a new message on it then ran. Ten minutes later, in an earlier run, the lease had expired and no `--force` was needed |
| Browser sign-in approval | Not verified: needs a person to approve it |
| `cli-windows` CI job | Not run yet |

Slice 04, 2026-12-15, same VM and account. The live rows below ran before review round 1's changes, the test rows after round 3's, over SSH, no WSL, no Git Bash
(MinGit only), in folders with spaces. Claude Code 2.1.347, x64, from
`npm install -g` and from the native installer; packed CLI 0.240.0. Bedrock
on the bridge's environment only.

| Check | Result |
|---|---|
| Claude Code runtime folder, `paths.test.ts`, launcher shell and process-tree tests on Windows: Stop of a child and grandchild with a concurrent run alive and a next run; a hard abort that reaches a child outside the runtime's job; Stop during the check; concurrent settings; the sweep; refusals of a temp folder granting Users or an inherit-only Everyone rule, and of a PowerShell that can't run; a temp folder named with quotes, `’`, `ü` and a statement; a broken module first on `PSModulePath` ; refusal of a temp folder whose rules reach only subfolders or only direct children; a sweep that leaves a temp folder granting Users alone; a file's rules in a created folder; a sweep that meets a link put in a folder's place; Stop of an interactive run returned before its interrupt ended, and of a steered run whose result came during the kill; shutdown with an unreturned turn | 239 pass, 7 POSIX- or macOS-only skips |
| The hard-abort test before the abort was deferred | Failed: the child outside the job survived |
| A file created in a folder that inherited only container-inherit rules | Got the account's default DACL: the user, SYSTEM and `LogonSessionId_0_…` (RX) |
| Real Claude Code from npm (native `.cmd` shim) against a local Messages server: version, answer through private `--settings`, resume, both Stop paths (hard abort, interrupt) on a held turn, no `claude` left | Pass, 26 s (after round 1) |
| The same with the native installer's `claude.exe` first on `PATH` | Pass, 22 s after round 1, 17 s after round 2, 16 s after round 3 with the decoy server in the user's `settings.json` |
| The real test on Linux (Claude Code 2.1.325) with `--settings` left out of the run | Failed in 0.4 s: Claude Code reached the decoy |
| The native installer | Installed `%USERPROFILE%\.local\bin\claude.exe`, removed the npm global install, and did not add the folder to `PATH` |
| The check's PowerShell call | 1.1 s idle, 2–3 s during the parallel suite, on every run |
| Packed smoke, including connect from the install and from `npx` | Pass |
| `convoy setup` with an API key, `convoy connect` in `demo repo ü` | The web showed `claude-code@2.1.347`, provider `bedrock`, and the path intact |
| A thread from Convoy: `convoy --version`, a file `hello from claude 0.240 ü.txt` written and attached | Claude Code ran its PowerShell tool; 0.240.0 from the bridge's `convoy.cmd`; "Attached 1 file to the reply" |
| Stop during a 5-minute `node` command with a child and grandchild, while a second thread ran the same | The stopped run's three processes and its `claude.exe` exited; the other run's three and its `claude.exe` kept running |
| A new message on the stopped thread | Started, and answered from the earlier turn |
| Settings folders while one run was live | One, owned by this account; the finished and stopped runs' folders were gone |
| The bridge terminated (no exit handlers) during the second thread's command | Every process of that run exited; its settings folder stayed |
| Restart, then the first Claude run | The dead bridge's folder was swept; the interrupted run failed with "CLI session replaced by a new connection"; the new message ran |
| ARM64, browser sign-in, `cli-windows` CI job, an Administrator or elevated account, a bridge started from Git Bash or `pwsh` 7, the macOS ACL check | Not verified. The VM account is a standard user. Owners and rules are now read as full SIDs, `whoami` is no longer run, and `PSModulePath` is dropped, but none of these was run |

Slice 05, 2026-12-15, same VM and account, over SSH, no WSL, MinGit 2.56.1
only (no `bash`, no `sh`), `core.autocrlf=true` from MinGit's system config.
Snapshot at `7fda05e16` plus this change, hoisted install, in a folder with
spaces; packed CLI 0.241.0; Claude Code 2.1.347 (native `claude.exe`) on
Bedrock in the bridge's environment only.

| Check | Result |
|---|---|
| Git listing from a lower-cased parent path | `C:/Users/...` with the on-disk case, forward slashes |
| `src/lib/git` and worktree op processor tests before the fix | The new tests and `scans each repo's worktrees…` failed: the created path was `c:\users\…`, the listing `C:/Users/…`; the conflict check missed |
| `src/lib/git`, worktree op and thread processor tests run together after review round 1, new snapshot | 217 pass, 15 skips (hooks, symlinks, mode bits, setup scripts), twice in a row. Before the waits and the history teardown were widened, six tests failed under that load: five 1 s waits and one `EBUSY` |
| CI step 5 as written, after review rounds 2 and 3 | 735 pass, 29 skips (28 files); the filtered connect and config run 6 pass, the count the step checks |
| Git's porcelain and `rev-parse` output | LF line endings, no `\r` |
| A multi-repo folder registered lower-cased, a worktree run in it | The worktree path starts with the registered folder and its run label is `demo Repo-worktrees/feat-x` |
| Connect, setup, project and config tests, with and without folder registration by realpath | The same 95 failures both ways (service HOME permission checks, symlinks, POSIX devcontainer paths); the two new registration tests pass |
| A junction a standard user made, as a repo's parent | Refused by Windows: "untrusted mount point" |
| `convoy connect` started in `c:\users\…\demo repo ü` (typed lower case), a worktree thread from Convoy on `os2781/demo`, before review round 1 | Created `C:\Users\convoy.WindowsDev\…\demo repo ü-worktrees\os2781-demo`; Claude Code ran PowerShell there, committed `hello ü.txt` and left `README.md` edited |
| The profile after the run-end rescan | One worktree entry, the thread's path id, Git's spelling |
| A second message | Same path and path id, no creation; the agent named the first turn's file |
| The run's checkpoint | `README.md` +1 line and `hello ü.txt`; main checkout untouched |
| Remove from the web, the worktree changes and history views | Not run live. The op processor test reads a linked worktree's history and changes, then removes it; the removal Windows leaves half done is covered in `worktrees.test.ts` and was seen on the VM |
| A live multi-repo folder | Not run |
| `cli-windows` CI job | Not run yet |

Slice 06, 2026-12-15, same VM and account, over SSH, no WSL, in folders with
spaces. MinGit 2.56.1 first; then PortableGit 2.56.1 (Git for Windows,
`ucrt64`, installed per user without admin rights) first on `PATH`.
Snapshot at `4c268ee5d` plus this change, hoisted install; packed CLI
0.242.0; Claude Code 2.1.347 (native `claude.exe`) as the bridge's only
runtime.

| Check | Result |
|---|---|
| A script with MinGit only, before the change | "Script could not start: spawn bash ENOENT"; with a fake `bash.exe` first on `PATH`, the runner tried to run it (`EFTYPE`) |
| The same after | The install guidance, both ways; ordinary worktree, Git and thread processor tests pass (227, 32 skipped) |
| A `git.exe` in the checkout (Node standing in) before the fix | `git --version` there printed `v24.24.0` |
| Process links during a Git Bash script | `sleep.exe`'s parent PID named no process; `node.exe`'s parent was a live bash; MSYS `/proc` listed both with the run's tag |
| Script runner and thread processor tests with Git Bash, before the tagged kill | Stop left a background `sleep` running; two setup tests failed on `EBUSY` from it |
| CI step 5 as written, with Git Bash and `VITEST_REQUIRE_GIT_BASH=1` | 771 pass, 19 skipped (31 files); with the flag and MinGit only, the script runner file fails at load |
| Packed smoke, including connect from the install and from `npx` | Pass |
| A Workflow Bash step from Convoy with MinGit only | The thread's run failed with the install guidance |
| The same with Git Bash: a CRLF script printing Unicode, `pwd -W`, a native `node`, three ticks a second apart, stderr, `exit 7` | Streamed into the thread as written, no `\r` errors, `CONVOY_API_KEY` unset; the step failed with "exited with code 7" |
| Two Workflow runs of a script with a background `sleep`, a background native `node` and a loop; Stop one from Convoy | The stopped run's tagged processes were gone; the other run's bash, `sleep`, `node` and loop kept going, then stopped the same way; no `sleep` or `bash` left, no cleanup warning |
| A worktree setup script from Convoy | Not run live: approval needs a web session. Covered by the thread processor and setup queue tests above |
| `cli-windows` CI job | Not run yet |

Slice 07, 2026-12-19, same VM, owner `WindowsDev\convoy` and second standard
account `WindowsDev\convoy2`, over SSH, no WSL, no interactive sign-in, no
SMB server. Snapshot at `fe7503585` plus this change, hoisted install, in a
folder with spaces; packed CLI 0.254.0 in a prefix with spaces.

| Check | Result |
|---|---|
| `src/commands/service`, the service-state, lock, pipe, breakaway and tree-kill tests, the Windows refusals, 2 workers | 307 pass, 32 skipped, 5 fail: enrollment cases that read the machine record (slice 08) |
| The same at HEAD | Every pipe and socket test timed out: Node can't listen on a file path on Windows |
| Each round's new Windows test before its fix | Failed (stale-PID tree kill, scanner handle, pipe DACL `D:(A;;FR;;;WD)(A;;FR;;;AN)…`) |
| Two `service start -b` at once | One ready, one "Service already running" |
| `-b`, then `service status` from a new SSH session | Running; before the breakaway helper the session's job (flags `0x2800`) killed it |
| Second account: read `.convoy`, `.convoy\service`, `control.json` | `EPERM` each |
| Second account: open the pipe read-write, read-only; add an instance | `EPERM`, `EPERM`, `EADDRINUSE` |
| Crash the service, second account listens at its stale name, open to everyone | The owner's `service status` failed authentication; the impostor received only the client nonce |
| Restart with the impostor still listening | New pipe, ready; status, logs, stop; no owner `node` left |
| `convoy project add .` | Refused before any write |
| Timing | `service status` 3.6 s against `--version` 2.4 s; `service start -b` 7.2 s |
| Remote client over SMB, desktop sign-in session, `cli-windows` CI job | Not verified: no SMB server or interactive session on the VM; the job isn't in `ci.yml` |

Slice 08, 2026-12-19, same VM and accounts, over SSH, no WSL, no
interactive sign-in. Snapshot at `088d28c6f` plus this change, hoisted
install; packed CLI 0.255.0 in a prefix with spaces; Claude Code 2.1.347
(native `claude.exe`) on Bedrock through a `CLAUDE_CONFIG_DIR` settings file;
Git for Windows 2.56.1. The backend was the shared dev deployment, with this
branch's web app run locally and a browser signed in as the agent preview user.

| Check | Result |
|---|---|
| `src/commands/service`, `environment`, the project launcher and workflow, TUI resolution tests, 2 workers | No failure that HEAD didn't have; 20 fewer (153 → 133). `src/commands/service` passes whole, slice 07's 5 enrollment failures included |
| `project/workflow.test.ts` alone, after dropping its Linux stub | 34 pass, 41 skipped: isolated-launcher, managed Docker and symlink cases |
| `convoy environment enroll --url <dev>`, approved in the browser ("Enroll environment", machine `WindowsDev`) | Enrolled; the service started with `-b`; Settings showed WindowsDev Online, Shared |
| Set up from the composer, folder `~/os2782 projects/Demo Ü` | Registered `mfp` at `C:\Users\convoy.WindowsDev\os2782 projects\Demo Ü`, online |
| A Claude Code thread from the web | Ran PowerShell in the project folder; answered `win32` and the folder |
| `service stop` | Settings showed "Last seen" 78 s after the stop |
| `service start -b` with `GITHUB_TOKEN` and a decoy secret set; a thread checks them | Online again; neither variable reached the agent's shell |
| Second account reads `.convoy`, `environment.json`, `.config\convoy`, `config.toml` | `UnauthorizedAccessException` each |
| Users granted read on `environment.json`, then on `config.toml`; a hard link to `environment.json` | `service start` refused each before writing |
| Delete in Settings during a 5-minute `node` command | Within 5 s the worker, `claude.exe` and the command exited; the thread showed "Environment deleted". The worker retried three times within 13 s on the deleted key, each rejected, until the heartbeat marked the enrollment deleted |
| Restart after the delete | No worker started; status "No registered projects" |
| Enroll again | A new environment, Online, the project set up again on the new key |
| `project check`, `project shell` (piped `cd`, `exit`), `project login --runtime opencode`/`cursor` | Check ran in-process; `cmd.exe` opened in the project folder; both logins refused before spawning |
| `environment unenroll` | Deleted; the record kept no enrollment; Settings showed no environments |
| Interactive sign-in session, `cli-windows` CI job, a clone from the web | Not verified |
| Review rounds 1–4 fixes, 2026-12-20, the same tests plus all of `src/commands/project` | No failure that HEAD didn't have (111 left). 13 isolated-mode tests that passed before review now meet the Windows isolated refusal; they skip on Windows. `src/commands/service` passes whole, `workflow-shared.test.ts` included (6 tests) |
| Users granted read on `.convoy`, then `environment enroll`, packed 0.255.0 and 0.255.1 | Refused in 3.4 s and 5.6 s with "Unsafe service state … grants access to S-1-5-32-545", before printing a code |
| Grant removed, `service start -b`, `project list` | 8.8 s and 3.3 s on 0.255.0; 13.7 s and 3.8 s on 0.255.1 |
| Second account reads `.convoy`, `.convoy\service` and its files, `.config\convoy`, `config.toml` | `UnauthorizedAccessException` each |

Slice 09, 2026-12-20, same VM and accounts. Packed CLI 0.256.0 in a prefix
with spaces; enable from SSH, sign-ins at the VM's console. Claude Code 2.1.347
in `%USERPROFILE%\.local\bin`, which the sign-in `PATH` lacks, on Bedrock
through a temporary `CLAUDE_CONFIG_DIR`. Backend: the shared dev deployment,
with this branch's web app run locally.

| Check | Result |
|---|---|
| `src/commands/service` natively, after review round 3, code page 850 | 240 pass, 22 skipped. The launcher test builds in a folder named `Ünï 日`, starts the saved command with its variable, and exits 1 on a missing Node path and a one-line job. With `TEST_WINDOWS_HKCU=1` the Run round trip passes from `Ünï 日`: it clears a switched-off entry, enables twice, refuses a foreign expandable value without printing it, and a sentinel beside its values survives; Run and StartupApproved are clean afterwards |
| Packed 0.256.0 after review: enable, enable, `start -b`, disable, disable | Enable 6.4 s, one Run value, service not started; disable 3.3 s, service kept running, then "was not set"; no Run value or `login.*` file left |
| An earlier opt-in HKCU run (review round 2) | Its setup used `New-Item -Force`, which replaced `Explorer\StartupApproved\Run` on this account with an empty key, dropping any other app's saved startup switch; fixed in round 3 |
| `service enable` with the service stopped, before review | 4.6 s; one `Convoy` Run value holding the quoted launcher path; `login.txt` with the enable-time `PATH`; `login.exe` inheriting the private folder's rules; the service stays stopped |
| Enable twice, enable while running | One Run value, one service (service and worker, 2 `node`) |
| `service start` (from enroll) after enable | `login.txt` refreshed with `CLAUDE_CONFIG_DIR`; no Run value written |
| First console sign-in (with the new-account onboarding) | Service started in the console session once Explorer ran; Task Manager → Startup apps shows "Convoy service", Enabled; project online, Settings showed WindowsDev Online |
| Web thread after that sign-in: `where claude`, `node -p process.platform` | `C:\Users\convoy.WindowsDev\.local\bin\claude.exe`, `win32`: found through the saved `PATH` |
| Restart, sign in | Service back in the new console session, project online. A terminal window flashed once; the user didn't catch its title |
| The launcher started in the console session through Task Scheduler, with a watcher recording visible console and Terminal windows (it records a deliberate `cmd` console as a Windows Terminal window) | Whole chain started (CLI, 7 hidden PowerShell checks, service, worker, `claude.exe`, `git`); no visible window |
| `service disable` twice, service running | "no longer starts at sign-in", then "was not set to start"; service kept running; Run value, `login.txt` and `login.exe` gone |
| Manual `service start -b` after disable | Ready; no Run value or `login.*` file written |
| Sign out and in, disabled | Service unavailable, no `node`; no window flashed |
| Second account's `HKCU\…\Run` before and after | Unchanged |
| Source of the one flash after the restart; AppLocker or Smart App Control in enforce mode (the VM's is in evaluation mode) | Not verified |

Slice 10, 2026-12-20, same VM and accounts, over SSH. Packed CLI 0.257.0 in a
prefix with spaces, Node 24.24.0, Git 2.56.1, Codex 0.177.4 (npm) on
app-server, Claude Code 2.1.347, not signed in on the account. Backend: the
shared dev deployment, with this branch's web app run locally, enrolled as the
agent preview user; project set up from the web at `~/convoy/keys10`. No
`cli-windows` CI run: the job isn't in `ci.yml`.

| Check | Result |
|---|---|
| Keys and credential tests natively, before the slice | 81 of 126 fail: 30 at `symlinkSync` EPERM in `keys/command.test.ts`'s setup, the rest at the POSIX directory check |
| After review round 3: `src/lib/config/credentials`, `src/commands/keys`, `connect/credentials.test.ts`, `service/paths-windows.test.ts`, `service/server.test.ts` | 198 pass, 12 skipped: isolated direct connects, mode-bit and file-symlink cases. All of `src/commands/service`: 251 pass; `entrypoint.test.ts` timed out once under load and passes alone (62 s) |
| `environment`, `project`, `tui/resolution`, `connect`, `config/profile` against HEAD | No new failure; 11 fewer (`connect/credentials.test.ts`). The 120 left fail at HEAD too: POSIX paths |
| `keys add work --provider openai --auth api-key` at the masked prompt over a pty | Stars only; saved and applied through the running service |
| `keys use work --runtime codex --profile mfp`, `keys status` | "desired 1, applied none, … pending reconnect"; applied 1 after a restart |
| Web Codex thread on a dummy OpenAI key | OpenAI's 401, key shown as `[redacted]…1111`; no native login used |
| `keys rotate work`, status, `service reload --profile mfp --interrupt`, status, a run | Desired 2 / applied 1, then applied 2; the run's 401 ends in `2222` |
| `keys remove work` while bound, through the service | Refused: "work is assigned to a project. Unassign it before deleting." |
| `keys unassign --runtime codex`, reload, a Codex run | "Codex is disabled for this project. Assign a key or explicitly restore native login." |
| `keys remove work` once unassigned; `unassign --native-login` | Removed; status shows native only after the explicit choice |
| `keys add aws --provider bedrock --auth api-key --stdin`, bound to Codex and Claude Code, reload | Web threads in both runtimes answer `win32` |
| A Users read grant on `.config\convoy`, service stopped: `keys status`, `keys add --stdin`, `service start -b` | Each refuses with "Unsafe service state: … grants access to S-1-5-32-545"; nothing written |
| The same grant added while the service runs, then `keys add` | Refused with the path and SID by the writer's fresh check; no temp file left |
| Second account reads the store, the marker, `.config\convoy` and `.config`; creates the lock | `UnauthorizedAccessException`; the lock can't be made |
| Sentinel keys and a Bedrock token fragment in `.convoy`, `.config\convoy` (store aside), the project, `.codex` and the temp folder | No hit in about 5,100 files |
| `keys` commands with the service running, final build | `status` 4.3–4.5 s, a change 4.5–7.3 s (two PowerShell checks), `service reload` 3.0–3.2 s, against 2.4 s for `--version` |
| Final build: add, use, reload, remove while bound, rotate, unassign `--native-login`, remove | As above; rotate shows desired 2, applied 1 until reload |
| A real OpenAI key; managed Cursor, OpenCode and Antigravity keys | Not verified: no OpenAI key here (the 401s show the managed key was sent), and those runtimes aren't claimed on Windows |

The task reports on OS-2982 and OS-2780 assign each full-suite failure cause to a slice.

Slice 11, 2026-12-22, same VM and owner account, Windows 11 build 26300.10251,
Node 24.24.0, Git 2.56.1, Claude Code 2.1.347 (not signed in). Packed CLI
0.265.0, built from `514c7d14f4` plus this slice after its third review, sha256
`fe5be9ee672f…`, installed unmodified in a prefix with spaces. Over SSH (the
built-in conhost, 110×34) and in Windows Terminal in the console session. The
desktop was locked, so the Terminal checks typed into and read its console from
a process in that session; nobody has looked at the window. Backend: the shared
dev deployment, with this branch's web app run locally as the agent preview
user. No `cli-windows` CI run: the job isn't in `ci.yml`.

| Check | Result |
|---|---|
| `src/commands/tui` natively, before the slice | 242 of 364 fail, 147 of them renderers with two React copies |
| `tui`, `update`, `service/command`, `service/client`, `environment/resolution-windows` after it, `--maxWorkers=2` | 427 of 466 pass, 39 skipped, none fail |
| The user profile after that run | No file changed outside `AppData\Local` |
| Terminal: `convoy tui` with the service stopped | Local reads `pipe`; no Add environment row or hint; Start offered |
| Terminal: Start, then `q` at once | "Finishing the service start…" on the shell's screen; the service runs |
| Quit after the "Update available" prompt, before its fix | The shell waits for Enter, every time, over SSH and in Terminal |
| The same after it: quit, quit during Start, text typed at Enroll's prompt | Shell back at once, or about 6 s later once the start is done; nothing typed is lost |
| Terminal: Enroll with Ctrl+C at the URL prompt, then a full run | "exited with status 1"; then enrolled, Details shows it online |
| SSH: Add project, a folder with a space, reused | Registered; web Settings shows it connected |
| Terminal: Pause, Reload | Web shows "Last seen", then "Connected", within seconds of each |
| Terminal: project shell, `ping -t`, Ctrl+C, `exit`, Check | Ctrl+C ends `ping` only; the TUI returns and Check runs. On quitting later, cmd.exe asks "Terminate batch job (Y/N)?", as it does after Ctrl+C under any `.cmd` launcher |
| Terminal: service stopped and started from another shell, on a project's Actions | Reconnects by itself; no stale marker left |
| Terminal: service process killed, then Start | Recovers; the web shows the project connected |
| Terminal window closed | The service runs on, project still connected |
| SSH: a Users read grant on `control.json` before launch | Details and Actions show the path, SID and advice in four lines; Credentials shows two and "[d] Details has the full message"; connects on `f` once the grant is removed |
| SSH: remove the project, unenroll | Both done; the environment is gone from the web, and the idle service stops |
| Quit or a handoff over SSH with the alternate screen on, before the screen change | `conhost.exe` 10.0.26100.10248 crashes (`c0000005`) and the SSH session ends, every time |
| How the window looks in Windows Terminal, mouse clicks there; sign-in to an agent from the TUI | Not verified |

Slice 12, 2026-12-23, same VM and owner account, Node 24.24.0, Git 2.56.1,
Windows' OpenSSH 9.5p2, over SSH. Packed CLI 0.272.0, built from `340057a9c4`
plus this slice after its third review, installed unmodified in a prefix with
spaces. These rows ran the real `ssh.exe` against a loopback SSH server on the VM
that decodes each remote command and answers it. The rows on the merged code are
in the next table. No `cli-windows` CI run yet: the branch isn't pushed.

| Check | Result |
|---|---|
| Whole CLI suite natively, before the slice's test changes | 3,013 pass, 222 fail, 156 skipped, 1 unhandled error |
| The same on the final code, 4 workers | 3,094 pass, none fail, 315 skipped, no unhandled errors or hung workers, 28 min. The three full runs before it failed on one or two time limits each; those limits, `vi.waitFor`'s default and `service start`'s 60 s wait came from them |
| Whole CLI suite on Linux (arm64, Node 22) | 3,379 pass, 31 skipped |
| Packed smoke on the VM and on Linux | Pass |
| `remote add`, then `remote list` in a new process | Saved and listed |
| `remote add` with a taken name, no accepted key, a closed port or an unknown host key | Exit 1 with the cause; nothing saved |
| Any remote command without `ssh.exe` on `PATH` | "Cannot run ssh. Install an OpenSSH client on this host." |
| `~\.ssh\config` with `ControlMaster auto` and a `ControlPath` | Ignored; every command connects |
| `remote add --mode isolated` without a terminal | The mode command reaches the target |
| `service status` over the bridge | Answers |
| The connection dropped during `service stop`, and during `service start -b` after its success line | Exit 1 with the request ID; exit 255 |
| `project add "/srv/it's my project"` with stdin left open | Arrives as typed; ends when the target's command does |
| Output to a file and a pipe, from cmd.exe and Windows PowerShell | Complete |
| The reader closes early | Convoy ends ssh, exit 1 |
| `project shell --remote` in a terminal: Ctrl+C, then an exit status of 7 | Ctrl+C reaches the target and the shell stays open; the local command fails, the prompt returns |
| `remotes.json` readable by Users | Refused, naming the path and SID |
| Local `--mode isolated`, `service bridge` | Refused |
| `convoy tui` with a saved remote | Listed; Details connects over ssh and shows the endpoint; `q` returns a working prompt |
| `init skill --scope project` for Claude Code and Codex | Both folders hold the skill |
| The CI job's Vitest guard and profile snapshot, with a fake `pnpm` and profile, Windows PowerShell 5.1 | A close timeout, a worker left running and a failed run each fail all three steps; an unreadable folder raises the warning. Not run on PowerShell 7 |

The same day on the merged code (`main` at `73a02bdb83`), packed CLI 0.273.0. The
target was a Debian 13 x64 machine, Node 24.22.1, Claude Code 2.1.310, Codex
0.164.0, on an account without sudo. It was enrolled on the shared dev
deployment, with this branch's web app run locally. The machine already had
another account's project launcher, so Convoy took the account for isolated; its
mode record was written by hand as `shared`. Both machines ran one package, sha256
`50392f668354…`, installed unmodified.

| Check | Result |
|---|---|
| Whole CLI suite natively, 4 workers | 3,224 passed, 0 failed, 359 skipped, in 31 min. The 44 more skips than before the merge are Copilot's, listed above |
| Whole CLI suite on Linux (arm64, Node 22) | 3,554 passed, 0 failed, 31 skipped |
| Packed smoke on the VM and on Linux | Passed on both |
| `remote add linux-vm`, then `remote list` in a new process | Saved and listed; the unrelated target saved before stays |
| `remote add` with a taken name, or a login the host rejects | Exit 1 with the cause; nothing saved |
| `remote add --mode shared` on an account Convoy takes for isolated | Exit 1 with "already isolated"; the target stays saved, and the message says so |
| Any remote command without `ssh.exe` on `PATH` | "Cannot run ssh. Install an OpenSSH client on this host." |
| `keys add --stdin --remote`, `keys use` for both runtimes, reload | Applied on the target; no key on a command line |
| Project set up from the web in `~/convoy/it's mfp` | Online in the web, `service status`, `project list` and the TUI, with the path intact |
| Web threads: Claude Code and Codex | Answer `Linux` and the project folder; the next thread reads the file the first one wrote |
| The TUI's Details against `service status` | Same PID, project state, versions and keys |
| TUI: project shell, Ctrl+C in it, exit | Opens in the project folder; Ctrl+C ends only `sleep` (130); the TUI returns. Before the fix, `q` then waited for Enter |
| TUI: sign in to Codex, Ctrl+C at the code | Codex's own login runs on the target; "Terminal restored"; `q` returns at once |
| SSH cut during `service reload --interrupt` and `service stop` | Exit 1 with the request ID and epoch, though both were applied; `service outcome` then answers `complete` for the reload |
| SSH cut while `attach` follows a running Codex thread | The client says so, reconnects and shows the thread's end; the thread isn't affected |
| `service stop`, then `service start -b` | The project is still registered and comes back online |
| Isolation on the target | Not verified live: installing it needs root |
| ARM64 Windows, an Administrator account, PowerShell 7, macOS | Not verified |
