# CLI on native Windows

OS-2665, slices 01 (OS-2982, CLI 0.236.0), 02 (OS-2780, CLI 0.237.0), 03
(OS-2983, CLI 0.239.0), 04 (OS-2984, CLI 0.240.0), 05 (OS-2781, CLI
0.241.0) and 06 (OS-2985, CLI 0.242.0).
Convoy runs on native Windows, not WSL, as a standard user in shared mode
only. This spec covers what each slice has verified. It claims nothing beyond
that. Later slices extend it.

## Scope

- Supported: the published npm package and foreground commands on this
  account. The service does not start on Windows yet (slice 07).
- Runtimes: Codex installed with npm, on the app-server transport (slice 02)
  and on the exec transport, `convoy connect --codex-exec` (slice 03). Claude
  Code installed with npm or the native installer, on x64 (slice 04).
  Cursor, OpenCode and
  Antigravity share the executable resolution and Stop below, but no slice
  has run them on Windows, so they are not claimed.
- Worktree threads with Git for Windows or MinGit, without Bash (slice 05).
  Worktree setup scripts and Workflow Bash steps run in Git Bash, which only
  Git for Windows has (slice 06).
- Not refused, not verified: Linux SSH targets managed from a Windows client
  (slice 12, OS-2987). Saved remotes fail today: `readRemotes` requires POSIX
  private mode bits, which Windows files don't report.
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
  It is verified for the CLI only, not the web or desktop apps. Use
  `pnpm exec tsc`, not `npx tsc`: under the hoisted layout `npx` resolved a
  wrong path.

## Refused before side effects

Each refusal exits 1 before any file, Docker or network side effect, with
the message `… is unsupported on Windows. There, Convoy runs foreground
connections (convoy connect) on this account; use a Linux machine for
isolation or managed Docker.`

Command-line requests, checked by a root `preAction` hook
(`windowsRefusal`). It runs after the remote hook, so `--remote` and a
`--target` naming an SSH remote still forward to Linux, and before the
managed Docker hook. For `connect --json` it turns on the event stream first,
so the supervisor still gets its `failed` event:

| Request | Example |
|---|---|
| Bare `run`, which defaults to Docker | `convoy run` |
| Any managed environment command, `env` alias included, except `enroll` and `unenroll` without `--env` | `convoy env status --env demo` |
| A delegated `--env`/`--environment` flag, even an empty one, or `--target` naming a managed environment | `convoy attach --env demo` |
| The `--isolated` sandbox, root or `connect` | `convoy --isolated connect` |
| `--mode isolated` outside `remote` | `convoy project add . --mode isolated` |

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

The machine record, `~/.convoy/environment.json`, is not checked. Windows
reports no private mode bits, so `readLocalEnvironment` rejects any record as
unsafe before reading its mode. A record written on Windows, for example by a
local `project add`, therefore breaks the next `connect` with "Unsafe
environment record". That predates slice 01, and slice 08 fixes it with the
local registration path.

Later slices add the same rules at their own entry points (service,
enrollment, Local TUI).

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
  private: <folder> grants access to S-1-5-32-545. Set TMP and TEMP to a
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

## Test suite

`src/__tests__/setup.ts` gives every test file a disposable profile: `HOME`,
`USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, the XDG folders, `TMP` and `TEMP`
point into one private folder, removed after the file. `TMP`/`TEMP` matter on
Windows only, where the temp folder sits inside the profile. `TMPDIR` stays,
so POSIX socket paths keep their length. On macOS the folder is under `/tmp`
for the same reason. On Windows, `os.homedir()` also follows a test's `HOME`
stub.

`writeNodeCommand` (`src/__tests__/test-helpers.ts`) writes a fake runtime
that runs anywhere: a `#!/usr/bin/env node` file on POSIX, and on Windows a
`.js` file with npm's real `.cmd` shim text. The Codex app-server and exec
fakes and Claude Code's detection fake use it, so they also exercise the shim
parsing. Tests against a real runtime are separate and gated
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
Tests whose fakes stand in for `ssh`, `npm`, `gh`, `docker` or the
devcontainer CLI skip on Windows (`POSIX_FAKES`), because Windows runs neither
the scripts nor their shebangs. Git hooks are `/bin/sh` scripts too, and MinGit
has no `sh`, so the checkpoint tests whose hooks slow Git down skip there. Each slice builds the Windows fixture for the
commands it delivers: Codex app-server in 02, Codex exec and Claude Code in
03–04, Git in 05, Bash in 06, SSH in 12. Managed Docker stays refused, so
its fakes stay POSIX-only.

Git tests run the real `git`. On Windows the setup builds its folder from the
native realpath of the temp folder, since CI's `TEMP` is an 8.3 name that
Git prints long; the thread processor's Git fixtures resolve their own root,
for a symlinked `TMPDIR`. The setup also sets `core.autocrlf=false` through
`GIT_CONFIG_COUNT`, so fixtures are byte-exact everywhere; one checkpoint test
turns it back on to cover CRLF. Every spawn costs about 300 ms on the VM, so
on Windows the test and hook timeouts are 30 s (`vitest.config.ts`), the
thread and worktree processors' waits get more than `vi.waitFor`'s 1 s, and
history fixtures write
their 50-commit chains with one `git fast-import`. A test that times out while
Git still runs in its folder fails its teardown with `EBUSY`, so that error
usually points at the timeout. Skipped on Windows, with reasons: symlink
reads (Developer Mode), an unreadable folder (mode bits). Script runner and
setup-script tests need Git Bash and skip with MinGit alone; `findGitBash`
and the missing-Bash refusal run everywhere (the refusal on Windows only), on
a fake install through `GIT_EXEC_PATH`. In Git Bash `$!` is an MSYS PID, so
tests read the Windows one from `/proc/<pid>/winpid`. Git Bash takes about a
second to print one, so timeouts that must land after it are 1.5 s there.
The thread processor's teardown retries a folder a stopped setup's kill
still holds.

## Native CI

The `cli-windows` job in `.github/workflows/ci.yml` runs on `windows-latest`
for every pull request. It has not run yet: slice 01 has not been pushed.
The Linux `cli` job also runs the packed smoke. Required steps:

1. `pnpm install --frozen-lockfile` on a default checkout.
2. A snapshot of the runner's profile, minus `AppData\Local` and the
   registry hive.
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
5. Supported scenarios, files that pass whole on Windows: the harness, the
   refusals (`command.test.ts`, `resolution-windows.test.ts`), setup
   resolution and prompts, browser login, project listing, executable
   resolution, process trees, both Codex runners, private temp folders
   (`src/lib/paths.test.ts`), the Claude Code runtime folder, and from slice
   05 `src/lib/git`, the worktree op processor and the thread processor, and
   from 06 the script runner and the worktree setup queue. The runner's Git
   for Windows has Git Bash, so the setup-script tests run there too; the
   step sets
   `VITEST_REQUIRE_GIT_BASH`, so a lookup that stops finding it fails the
   step instead of skipping them. From
   `connect/workflow.test.ts` and `lib/config/toml.test.ts`, only the agent
   `convoy` tests and slice 05's folder registration tests: the rest maps
   devcontainer folders with POSIX paths, and no slice owns that yet.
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
8. The full suite as a diagnostic, after a failed scenario too. The log and
   JSON report are uploaded, and the step summary shows counts, failed files
   and unhandled errors. A started run with no report fails the job.
9. Fails on a surviving `node`, `ssh`, `gh`, `docker`, `codex` or `claude`
   process, and on any change in the profile snapshot.

There is no failure allowance: a scenario moves into step 5 when its slice
delivers it.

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

The task reports on OS-2982 and OS-2780 assign each full-suite failure cause to a slice.
