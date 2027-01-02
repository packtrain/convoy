# Convoy Desktop (apps/desktop)

Status: native menu bar app, no persistent webview (OS-3158). Parent: OS-3152.
[Mac setup](desktop-onboarding.md) enrolls the computer through the CLI service.
The profile supervisor below runs previously saved Desktop connections.

Read the [Desktop UX guidelines](../../apps/desktop/UX-GUIDELINES.md) before changing the menu, onboarding or Settings.

## What it is

A menu bar app (Tauri 2) that keeps `convoy connect` running so nobody needs a
terminal. Projects, threads and provider settings live on the web and in the
CLI. Desktop shows whether this computer is connected, pauses it, and has a
short Settings window.

## Architecture

```
menu bar (Rust) ── supervisor thread ── spawns ──▶ convoy connect --json
     │                    ▲                              │
     │ opens              └── follows ◀── events file ◀──┘ stdout
     ▼
Settings / onboarding window (React), built on open, destroyed on close
```

- `src-tauri/src/tray.rs`: the menu, and the text it shows for one snapshot.
- `connections.rs`: which profiles Desktop runs, and the one thread that starts,
  stops and retries them.
- `supervisor.rs`: child processes, crash recovery, the memory guard.
- `events.rs`: reads the [sidecar contract](cli-sidecar-contract.md).
- `config.rs`: reads and edits `~/.config/convoy/config.toml`, which stays the
  source of truth shared with the CLI.

With every window closed Desktop is one process. It holds no Convex
subscription. Connection state and activity come only from the runner.

Native window controls have no CLI command. For legacy profiles, pausing stops
`convoy connect`, and folders are `convoy paths`. The rename in Settings has one,
`convoy profiles rename`.

## Menu

```
Connected
2 active runs
<a line per connection that needs one>
──
Open Convoy
Open Work Folder
──
Pause
Settings…
──
Quit Convoy
```

- The app icon uses Convoy's white pixel C on a dark tile. The macOS menu bar
  uses the C alone as a template image, so macOS can tint it for the background.
  Other platforms use the app icon in the tray.
- Open Convoy uses the browser destination saved during setup. If there is
  no valid destination, it opens the local setup or Settings window.
- The first line is Connected, Connected (1 of 2), Connecting…, Offline.
  Reconnecting…, Paused or Not connected.
- Active runs counts the threads Desktop's own connections have claimed or are
  streaming. The number also shows next to the icon. The icon shows `!` instead
  when a connection stopped and waits for the user, or a work folder is blocked.
- A connection gets its own line when it is stopped, retrying a failed start,
  or connected outside Desktop. When there are several, one that is offline or
  still connecting gets a line too.
- "Convoy can't read your work folder. Fix…" shows when the system refuses to
  list one of the folders of a profile Desktop runs, and the icon shows `!`.
  Every run there would fail with `EPERM`. It opens System Settings → Privacy &
  Security → Files and Folders. Desktop checks every 15 seconds unless paused.
  Its first read is also what makes macOS ask for access to Documents, Desktop
  or Downloads. The check has its own thread, because the read waits for the
  answer.
- Open Work Folder opens the folder of the project Desktop was set up with, as
  `config.toml` has it now. Without one it opens the first folder of the default profile, or of the
  first one in `config.toml` when Desktop doesn't run the default. If there is
  none, or it can't be opened, Settings opens.
- Menu items are updated in place, and only when the text changes. Replacing the
  menu would close it while the user has it open.
- Desktop has a Dock icon and app menu only while a window is open. Opening
  Convoy again from Finder or Spotlight opens Settings, for when a crowded menu
  bar hides the icon.

## Connections

`~/.config/convoy/desktop-state.json` holds `paused` and `connections`, the
profile keys Desktop runs.

- **Launch**: unless paused, Desktop starts each profile in `connections`. With
  launch at login on, the Mac reconnects by itself.
- **First launch with saved profiles and no state file**: Desktop adopts the
  default profile, or the first one when there is no default, and shows Paused.
  If it recovers connections from a crashed Desktop, it adopts those instead and
  they keep running. It never adopts the rest: `config.toml` can hold many
  profiles, and some may be connected from another machine or container.
- **Pause** in the menu stops Desktop's own connections and remembers them.
  Connections started in a terminal keep running and are listed as such. On an
  enrolled Mac it first does what [Pause in Settings](#pause) does.
- **Resume** starts the remembered profiles. To have Desktop run another one,
  quit it and add the key to `connections`.
- New enrollments use the CLI service. The menu reads the enrolled Mac's
  status and the active runs of all its projects over the service socket, also
  when the running project is not the one chosen during setup. A service older
  than CLI 0.282.0 reports only the first project's.
  Pause covers the enrolled Mac and Desktop's own connections, see
  [Pause](#pause). Quit ends only Desktop's own. The service keeps running.
- Profiles registered with the [CLI service](cli-service.md) (`project_mode` or
  `project_isolation`) stay out of the legacy profile list.
- A profile already connected by another process on this Mac is not started
  twice. When that process ends, Desktop connects the profile if it is one of
  its own.

When a connection ends on its own:

| Ended with | Desktop |
| --- | --- |
| Exit 1, or a signal | Starts it again after 5 s, doubling to 5 min. Going online resets the delay |
| Exit 0 | Leaves it stopped until Resume |
| Exit 3 (taken over) | Leaves it stopped until Resume |
| Exit 4 (disconnected or moved here) | Starts it again, unless it is disconnected by then |
| `failed` with `auth-rejected` | Leaves it stopped; the menu says to sign out and connect again |
| Unknown exit code after a crash recovery, last status `failed` | Leaves it stopped until Resume |

A failed start, such as a missing CLI, is retried on the same schedule. One
refused for critical memory pressure is retried as soon as the pressure drops.
Every failed start and every stop goes to the debug log with its reason. A
connection that loses the network stays alive and reports `retrying` itself.

**Stopping** sends SIGTERM to the process group and waits 25 s for the CLI to
release its claims, then sends SIGKILL. Quit waits 2 s.

**Crash recovery.** Desktop records the PID, process group, profile key and
start time of each connection in `desktop-processes.json`. After a crash the next
launch resumes supervising the live ones. A normal Quit stops them and clears the
file.

### Runner events

The child's stdout goes to `logs/desktop-events-<profile>.ndjson`, emptied at
each start, and Desktop reads what was added every two seconds. It is a file and
not a pipe because the child outlives a Desktop crash: a closed pipe would kill
it, and the next Desktop replays the file to learn its state. A connection
started by an older Desktop has no file and shows as connected while it is alive.

### Repeating work

One thread wakes every two seconds and reads the event files. Every five seconds,
while connections run, the memory guard scans the process table. Every 15 seconds
Desktop looks for connections started elsewhere and rereads profile names, using
the guard's scan when it is recent. Nothing here grows with the number of
projects on the web.

### Memory guard (OS-3153)

On macOS, Desktop checks kernel pressure every five seconds. A connection
starts at warning level and is refused only at critical (OS-3158). Warning is
common on a busy Mac, and refusing there kept the computer offline for as long
as it lasted. The connection itself is not the work to hold back: from warning
level up, CLI 0.259.1 and later leave new runs pending. Older CLIs do not pause
their queues. The menu says new runs may wait, and Desktop sends a notification
when the pressure starts and when it clears.
These are automatic safeguards, not new CLI actions.

While connections are managed, Desktop samples their combined RSS, including
descendants in separate process groups. The budget is half of physical RAM
(one quarter under pressure). If RAM size is unavailable it assumes 16 GiB.
If two fresh samples a second apart exceed the budget and agree on the
largest managed tree, Desktop stops that connection. **This interrupts all
its active runs**, including legitimate high-memory builds. It logs the
profile, PID, RSS and limit, sends a notification and does not restart it until
the user chooses Resume.

The group leader must match the saved PID, group, start time, command and
profile. Desktop sends TERM to its group and to descendants outside it. Two
seconds later it sends KILL only to sampled PIDs whose group and start time
still match. A failed process scan cannot authorize a stop or a new launch.
The check does not target unrelated connections, standalone services, the
WebView or Desktop itself. It can miss short spikes, processes already
reparented outside the tree and compressed memory. RSS can count shared
pages more than once. This is an emergency limit, not a leak diagnosis.

**Debug log (OS-1360, OS-3153).** One file per local day under
`~/.config/convoy/logs/`, holding every child's stderr and Desktop's own `[desktop]` lines, pruned after 7
days. `CONVOY_CLI_DEBUG=1`, a log line per agent stream chunk, is off unless
Desktop itself was started with that variable. On start and at each managed-tree
check, Desktop truncates daily files and event files over 64 MiB, including
files still open. They can exceed the limit between checks. There is no in-app
log viewer.

## Notifications

Desktop notifies about itself only: a connection that stopped and won't retry,
memory pressure, and a connection the memory guard stopped. macOS notification
settings turn them off. Thread notifications (finished, failed, needs input) came
from the webview's subscription and are gone; the web app sends those
([notifications.md](notifications.md)).

## Windows

One window, built when it is opened and destroyed when it is closed, with its
webview. Opening it again while it is open focuses it. Closing the last window
does not quit. It shows setup when Desktop has no enrollment or profile to run.
Without a Desktop enrollment it opens automatically when `config.toml` has no
profile that Desktop could run, and when [the CLI connected this
Mac](desktop-onboarding.md#a-mac-the-cli-connected) and the user hasn't said yet
whether to manage it here. Settings shows the enrolled computer, agent,
projects and login switch.

### Settings

OS-3253. The window uses the [Settings panorama](../../apps/desktop/src/settings/landscape.tsx).
The cable car moves while work runs unless paused or the Mac requests reduced
motion. Appearance follows the system until the user picks Light or Dark.
The header shows the tray connection status, computer name, rename, Pause
or Resume and Open Convoy.

For an enrolled Mac, Settings uses the CLI 0.286.0 Desktop bridge. The CLI
matches the saved server and environment ID before using the local key.
The window never receives that key. The account footer confirms sign-out.
It removes this enrollment's Desktop registrations, interrupts their work
and unenrolls the Mac. Local files and separate CLI profiles stay.
Projects added with the CLI lose their connection too, so the question names
them, also one that Desktop connected as well and that shows as one row. Sign out reads the list first and doesn't ask when that fails. It finishes
once Desktop's own registrations are gone, also while another project's worker
is still busy. Their registrations stay in `config.toml`, and connecting this Mac again
brings them back.

- **Overview** shows the owner's streaming tasks on the enrolled Mac with
  elapsed time and links to their threads. Stop asks first and sends the
  selected run ID so a later turn cannot be stopped by mistake. Manage
  opens Projects. Settings checks the tray every two seconds while focused
  and refreshes account details on focus, activity changes on Overview and after edits.
  The details come from the server, one read at a time: every 5 seconds while
  threads run and Overview shows them, otherwise once a minute. A failed read is
  repeated after 5 seconds. Without focus or a window nothing is read.
- **Projects** uses the onboarding picker and the same project keys and
  folder checks as setup. [The list](#project-list) includes the projects the
  CLI added on this connection, with the same menu. Connect project leaves out
  every project in the list. Center Connect project vertically with the heading.
  Folders that no project matches are under [Saved on this Mac](#saved-on-this-mac).
- **Agents** shows installed versions, setup guides and sign-in steps.
  Only a positive CLI login check shows Ready. An unavailable check shows
  unknown. A supported preferred agent takes precedence over the remembered
  agent in new web threads. A draft's explicit choice wins.
  The picker shows the choice immediately. Only the picker waits for the
  save. On failure it restores the saved choice and shows the error beside it.
  The sign-in panel pairs the Terminal command with Check sign-in. The footer
  uses an outlined Sign out button. These Settings changes add no CLI action.
- **Preferences** includes Threads at once, launch at login, Desktop alerts,
  keeping the Mac awake during work and appearance. A card of its own shows the
  default location for new workspaces with Change, and an (i) that explains it. It applies to folders created
  later, including managed setup from the web. Changing it leaves all existing
  mappings alone. Desktop uses
  `caffeinate -i` while work runs if requested. The version card has
  diagnostics to copy and opens the Desktop log folder. Desktop and the background service have
  separate versions. Desktop itself still has no native updater.

Keep Pause and Open Convoy beside the computer name at every supported
width. Truncate a long name before moving the actions.

#### Background service updates

Preferences reads the running version and pending restart from the local
service socket. It compares the running version with npm latest for
`@useconvoy/cli`. A failed lookup leaves the running version visible.
Only offer Update service for a newer release. Confirm the machine-wide
CLI installation and explain that active runs finish before restart.
Use [convoy update](cli-update-notice.md#local-service-restart-os-3299)
with the confirmed release. Leave checkout builds alone. Show a pending
restart until the service reports the new version. An unavailable service
has no known running version. Never substitute the Desktop version.

#### Pause

Pause in Settings and in the menu are the same switch, and each shows what the
other did. It takes every project on this server out of the shared service's
snapshot: Desktop's, those added with the CLI, and new ones. That includes
projects the service runs with an API key for the same server. Active turns can
finish, and a busy worker takes no new thread. Resume brings the projects back.
The service keeps its heartbeat and its projects on other servers. The choice
survives service restarts and ends with the enrollment.

Pausing needs a service on CLI 0.286.0 (`desktop-pause-v2`). An older one would
leave the CLI's projects running, so Desktop asks for an update and stays as it
was. Desktop checks this itself, because an older CLI doesn't, and doesn't pause
when the service gives no answer. Resume works with an older service. When the service refuses the change, for example over an
invalid `config.toml`, the saved choice goes back to what it was, so the menu and
Settings never show a pause that didn't happen. Two requests at once wait for
each other.

#### Project list

An enrolled computer lists its projects with folder, state and the number of
running threads (OS-3358). Each project has one row, however it was connected:
in Desktop, on the web or with the CLI (OS-3415). Projects that run only on another
computer or in a separate dev container aren't listed.

Connect workspace opens a modal in Workspaces. It lists only organizations
with unconnected workspaces. If just one qualifies, its name appears in the
workspace label. Otherwise, choose an organization to see its workspaces.
Both lists sort by name. Changing organizations selects the first workspace
and resets the folder and any error. The modal shows the workspace,
the full folder path and what Convoy can edit. Folder picker errors, connection
failures and pause warnings stay in the dialog. A failed attempt keeps both
choices for retry. Cancel or Escape discards them. While connecting, the
dialog stays open and disables edits. This Settings change uses the existing
connection operation and needs no new CLI command.

Every row has the same menu, in this order: Open in Convoy, Show in Finder,
Change folder, Folder permissions and Disconnect. Reconnect replaces Disconnect
on a disconnected project. Change folder opens the native folder picker, then a
dialog with the current and the new folder on a line each. Choose… beside the new
one opens the picker again. The dialog says that agents can read and edit the
files and that no files move. An (i) says that a running turn finishes in the
current folder and that new work waits for the new one.

The status is at the right of the row in every state, in two or three words, with
a thread count only when threads run. A problem replaces the other states there,
so a disconnected project with a missing folder says Folder missing until it is
repaired, then Disconnected. An (i) beside the status explains the less obvious
ones.

An older profile, saved by `convoy setup` before there were registrations, has
no row when a listed project has the same server, project ID and folder. Its
threads count in that project's row, because Desktop runs it itself. Any
difference, or a second folder in the profile, leaves it under
[Saved on this Mac](#saved-on-this-mac).

A project whose folder is missing or was replaced shows a warning with Locate, which
opens the native folder picker, and Recreate. The full path of a missing folder
appears in red. Both repairs also
work on a disconnected project and leave it disconnected. Everything but Reconnect asks in a dialog first and
says what happens to queued work and files. A question never makes the row grow.
The dialog shows the project's folder, because two projects can have the same
name. It opens with the focus on Cancel, keeps errors inside, and Escape cancels.
Focus returns to the button that asked or to what replaced it. The question closes when a refresh changes the project's
folder, its problem or whether it is connected; other status changes keep it.
Errors name no `convoy` command. The list is read when the window opens and gets focus, and every
5 seconds while the window has focus and a project is working, connecting,
waiting for a run or failed to start, or [the number below](#threads-at-once)
isn't in use yet. A failed read doesn't end that. What the actions do is in
[a moved folder](cli-user-environments.md#a-moved-folder) and
[disconnecting one project](cli-user-environments.md#disconnecting-one-project).

#### Saved on this Mac

OS-3415. Older profiles that no listed project matches are in a second card. An (i)
beside the heading says that an earlier setup saved them. They have a thread count only
in the menu bar's total. Their menu has:

- **Show in Finder** and **Change folder**, as above. Change folder replaces the
  profile's first folder and keeps the others. In a profile with several folders,
  existing threads stay in the current one and the question says so, because Convoy
  can't tell which folder a moved thread belongs to.
- **Reconnect** asks for the project that should use the folder, and connects it
  there like Connect project does. It suggests only the profile's own project or
  one with the same name, since a wrong one would move that project's folder. A
  project that is already connected switches to the folder. Without an enrollment
  it opens setup's sign-in.
- **Remove from Desktop** takes the profile out of `connections`. The profile,
  its key and the files stay, so `convoy connect --profile <name>` still works.

Desktop stops a removed or disconnected connection once its turns have ended.
Removing is done only once `desktop-state.json` is written.

Reconnect is one CLI request (`reconnectSaved`), so closing Settings doesn't stop it
halfway. Settings refuses it while a thread runs in the older connection. Then:

1. The CLI compares the folder, its identity and the project's current folder with
   what the question showed. Any difference changes nothing, here and in step 3.
2. It sets `disconnected = true` on the profile and waits up to 40 seconds until its
   connection no longer [uses the folder](cli-user-environments.md#folders-in-use).
3. It saves the folder for the project. From then on the project owns it, also
   when the service fails afterwards.
4. An older profile of that same project becomes another name for it, and its flag
   is cleared. One of another project stays disconnected, and Desktop takes it out
   of `connections`.

After a failure the CLI reconnects the older profile, unless the project has the
folder by then.

Known limits:

- A connection removed from Desktop can take another turn until it is idle. The
  CLI has no signal that tells it to take no more work. Disconnect doesn't have
  this gap.
- A profile of a project that is set up twice on the same Mac with different
  folders shows here, although its project is in the list.

#### Threads at once

OS-3392. In Preferences, a number field sets how many threads run at the same
time on this Mac, across all projects: 1 to 50, 10 until someone changes it. Enter
or leaving the field saves it. Enter keeps the focus there. Escape and an empty
field go back to the saved number. Another value shows an error and saves
nothing. After a failed save the row reads the number again, since it can be saved
without an answer. When it wasn't saved, the row keeps what was typed and says
which number is still saved; when that read fails too, it says that it may not be
saved, until a later read has that number. Enter or typing the number again repeats the save, leaving the field
doesn't. The CLI's own error goes to the webview's console. While the service uses
another number, because it is older than the setting for example, or doesn't
answer, a warning icon appears beside Threads at once. Open it to see
the saved limit, possible reasons for the mismatch and the five-second
retry interval. Confirmation removes the icon. The number and that state come with the project list,
so a refresh also shows a change made with `convoy service set`, but never over
what the user is typing. A CLI older than 0.282.0 sends none, and then
Settings has no field. A Mac with only projects the CLI added has no field
either: the limit starts with the first project Desktop connects. What it does is in
[threads at once](cli-user-environments.md#threads-at-once).

For a Mac without an enrollment, the legacy settings cover the profiles in `connections`, not everything in
`config.toml`:

- **Computer name**: see below.
- **Folders**: every profile is under [Saved on this Mac](#saved-on-this-mac).
- **Launch at login**: a LaunchAgent on macOS.
- **Assistants**: finds, installs and gives sign-in steps for the agent CLIs.
- **Sign out**: after a confirmation that names them, stops every connection on
  this Mac that uses the profiles in `connections`, then removes those profiles
  from `config.toml`. The CLI loses them too. Every other profile stays, and so
  do folders and provider keys. The key itself stays valid until it is deleted on the
  web.

Everything else that the old Settings had is in the CLI: provider keys
(`convoy keys`), extra folders (`convoy paths`), and streaming, isolation and a
project's own concurrency in `config.toml`.

### Computer name

The name is the server-side name of the connection, the same one Rename changes
on the web. Settings reads the default profile's name through
`cli.profiles.listByProject`, and saving calls `cli.profiles.rename` with the
profile's API key. If Desktop runs other profiles, they are renamed only if they
have the same current name, so one named separately on the web keeps its name. A computer
that has never connected has no name to change yet.

`rename` accepts an API key since OS-3158. The key must belong to the profile's
owner and cover its project. A backend without that change refuses the rename and
Settings shows the error.

`cli.threads.lists.listActiveForUser`, the old tray feed, stays for Desktop
builds that still call it.

## Measuring memory (OS-1360, OS-3153)

Track the Rust/Tauri process, WebKit helpers while a window is open, profile
connections, CLI service, project workers and assistants separately. The
sampler classifies by command but omits arguments from the CSV. Check the
PID and parent for unrecognized wrappers (`app-other`).

```bash
apps/desktop/scripts/mac-memory-triage.sh [name]      # one-shot: what is actually huge, ranked
apps/desktop/scripts/desktop-memory-sample.sh 60      # CSV of this app's processes, every 60s
apps/desktop/scripts/desktop-memory-report.sh ~/convoy-memory-<stamp>.csv
```

Start with the triage script when a specific process is accused — it ranks
every process on the machine and assumes nothing about parentage, so it catches
a culprit the scoped sampler would miss.

**Scoping is the subtle part.** macOS WebKit helpers are XPC services
reparented to `launchd`, so they are *never* descendants of the app that uses
them: scoping by process tree silently drops the WebView heaps, while matching
helpers by name alone sweeps in every other WebKit app (Safari, Slack,
Electron). The sampler therefore takes the app's own tree plus helpers whose
command line carries the bundle hint (`CONVOY_BUNDLE_HINT` to override), and
reports how many helpers it could not attribute instead of guessing. Pass
space-separated PIDs in `CONVOY_MEMORY_ROOTS` for the service and any recovered
connections outside the desktop tree. Their descendants are included. Recheck
those roots after a restart. Missing roles mean incomplete coverage, not zero.

The report totals concurrent samples by role and across all roles. A worker that
started after the baseline or exited before the end still counts at its
sampled peak. A missing footprint reading suppresses the combined footprint.
The last sample is meaningful as settled memory only after activity stops.
System swap is machine-wide. Interpret the process metrics separately:

- **VSZ** is reserved address space. A JS engine reserves enormous ranges it
  never touches, so a huge VSZ — and the huge Activity Monitor figure that
  usually comes from it — is not by itself retention. Summing VSZ across a
  process tree compounds this: shared and reserved ranges get counted once per
  process, which is how a UI arrives at a TB-scale number for an app whose
  resident set is tens of MiB.
- **RSS** is resident pages, but it undercounts compressed ones.
- **phys_footprint** (`footprint <pid>`) is dirty + compressed pages and is the
  number a leak claim should rest on.

Only once one PID's footprint is growing is it worth attaching a profiler, and
which one depends on the PID: Instruments Allocations for the Rust process
(watch `NSMenuItem` persistent counts against menu updates), Web Inspector heap snapshots for `webkit-content`, and
`--heapsnapshot-signal=SIGUSR2` for a `cli-node` child. Isolate before
profiling: pause Desktop to separate the shell from the CLI.

**Release gate.** Use an isolated Mac with an external stop condition, not
the affected workstation. Record a baseline with agents stopped and an
extended connected idle window. Repeat the same fixed-output runs, early
cancellations and disconnect/reconnect cycles on both builds. Record counts,
sampled peak and settled footprint by role and combined after each cycle.
Check that children exit, settled footprint stops growing and combined idle
usage is under the proposed 100 MB target. The `managed` run below measures
this with connected projects. From CLI 0.282.0 an idle Desktop
project has no worker
([on-demand projects](cli-user-environments.md#on-demand-projects)), so wait 15
minutes after the last run before measuring idle.
Linux fixture results on OS-3153 do not establish the cause of the Mac crash
or clear this gate.

### GitHub Actions memory test (OS-3153)

On the default branch, choose **Actions → Desktop memory → Run workflow**.
Use the standard `macos-latest` runner in the public repository. This is a
manual diagnostic, not a product command. It needs no secrets, deployment,
assistant account or local Desktop launch. Start with `smoke`, then run
`idle` for two hours, `stress` for 30 minutes or `endurance` for five hours.
The last option reserves time for compilation and uploads within GitHub's
six-hour job limit.

The workflow builds the release app, runs native tests and checks CLI
re-registration and disconnect behavior with mocked clients. By default it
launches Desktop with an empty home and measures first-launch idle. In
`smoke`, `stress` and `endurance`, a separate Node process repeatedly
exercises the CLI script runner and output
buffer with local scripts, cancellation, stalled sends and transient transport
failures. A final idle window measures what remains after that process exits.
This does not drive a signed-in Desktop session or measure connected idle.

Use `configured-idle` to test saved profiles with every window closed. A
temporary home holds two synthetic profiles and no Desktop state, so Desktop
starts paused. The monitor fails on any WebKit content process that was not
running before the launch, and on an agent start log. Compare `idle.csv` with a
run from before OS-3158, which kept a hidden webview.

An external monitor samples every two seconds. It stops the test at 2 GiB
combined RSS or observed footprint, or 512 MiB of additional system swap.
It also fails on an unexpected exit, a minute without workload progress, or, with an empty home, no WebKit content process
from onboarding in the first 30 seconds.
It counts all WebKit helpers for safety. Helpers outside the measured trees
have separate roles because they may belong to other apps. The combined
numbers include them and the synthetic workload, so do not use these totals
to certify the 100 MB target. Missing readings, crashes and timeouts need
investigation. Inspect the job summary and download the memory artifact for
phase and PID measurements. Partial results survive a failed test when the
runner can still upload them. Never upload app logs, command lines or profiles.

### Connected projects (OS-3359)

`managed` measures the same work with 1 and then 50 connected projects.
`desktop-memory-managed.mjs` starts a local Convex backend with this
repository's functions, creates an account, and connects the projects through
Desktop's and the web app's own requests. Desktop then starts the real service,
which starts real workers and Claude Code. A stand-in on `127.0.0.1` answers
Claude Code, so no account, secret or remote deployment is involved, and the
answers are always the same. A local TLS proxy sits between the service and
the backend: it counts the service's Convex connections and can cut them.

Three cycles, each on both project counts:

1. 20 messages one after the other, each to the next project.
2. Six messages at once.
3. Set threads at once to 2 and send three messages, so the third waits. Go back
   to 10, and it starts. Set 1 while three run: none stops, and a fourth message
   waits for all of them. Steps 4 and 5 keep the 1.
4. Cancel a running and a waiting message.
5. Disconnect a project whose message is waiting, then reconnect it.
6. Cut every connection for 20 seconds, then send a message.
7. Wait out the 15-minute idle timeout, then measure for 5 minutes.

The run fails when:

- a message starts twice, never, or before it may, its final answer isn't exactly
  the expected one, or it starts though it was canceled while it waited;
- the service opens another connection while every project sleeps, or loses its
  own;
- more than 10 threads run at once in the service's own ordered log, or a project
  ran another number of messages there than it was sent;
- a worker, an assistant or anything they started is alive after retirement, also
  when its parent died;
- Convoy's processes together reach 5 GiB;
- the service or Desktop exits, or the run takes about twice as long as it should;
- a cycle has no settled measurement, or settled footprint rises every cycle by
  more than 10 MiB in total.

The comparison with 100 MB is reported, not enforced. CPU comes from the
processes' own CPU time over the last settled window. A sample
without the recorded service or Desktop process counts for no total, one with a
footprint reading that failed for no footprint, and the table says how many
there were. The short-lived process that looks for installed assistants counts
as `cli-detection`, not as a project's worker, and the service's own login check
every five minutes as `service-login-check`, not as an assistant left behind,
unless it stays for more than 20 seconds. The
summary also names the commit, versions, machine and workload, and is written
when a run fails too.

The fixture follows a thread only until it ends. With every thread of a long run
open, one change ran all their queries again, and on the hosted runner's three
cores one took over Convex's one second. When one project count fails or hangs,
the other is still measured, and the failed one's processes end first.

**Result, 2026-12-28** (commit `7d1de2479d`, hosted M1 with 3 cores and 7 GB).

| | 1 project | 50 projects |
|---|---|---|
| Idle memory | 69 MiB, 28 MB under the 100 MB target | 234 MiB, 145 MB over it |
| Idle CPU, share of one core | 0.38% | 5.66% |
| Most workers up at once | 1 | 20 |
| Most threads at once | 6 | 6 |

Idle memory rose from cycle to cycle with neither. Almost all of the idle CPU
with 50 projects is comparing every project's folder with every other one, twice
every two seconds. The service holds 222 of the 234 MiB. In the run of the day
before, only about 22 MiB of it was live data; the rest is memory Node keeps
after such work. OS-3386 covers both.

All 108 messages per project count ended as expected: 102 answered, 3 canceled
while they ran and 3 before they started. No worker or assistant was left when idle, and the
service kept one connection. The limits of 2 and 1 held. Six threads at once is
the most this test sends together, so ten at once was not reached.

A worker stays for 15 idle minutes, so with 50 projects up to 20 were up at once.
Convoy's processes together then took about 1.9 GiB at the median, and 3.1 GiB at
most. One worker takes about 83 MiB. OS-3405 covers that.

The deploy to the local backend gets a clean environment. Convex would prefer a
`CONVEX_DEPLOYMENT_TOKEN` or deploy key from the shell or `.env.local` to it.

`managed-smoke` runs one short cycle without the idle timeout, so it says
nothing about settled memory. The combined numbers leave out the backend, the
stand-in and the monitor. A WebKit helper that started during the run counts,
because Desktop is the only new app on a hosted runner.

To run it on your own Mac, build first, then set `CONVOY_MEMORY_LOCAL=1`. It
works in a scratch home under `~/tmp/convoy/desktop-memory` and leaves your
Convoy setup alone, but close other apps: swap is machine-wide, and a WebKit
helper another app starts would count. The results are in its `results` folder;
copy them before you clean up.

```bash
pnpm install && pnpm cli:build && pnpm desktop:build --bundles app
CONVOY_MEMORY_LOCAL=1 MEMORY_CLAUDE=$(command -v claude) MEMORY_OPENCODE=$(command -v opencode) \
  python3 apps/desktop/scripts/desktop-memory-ci.py managed
rm -rf ~/tmp/convoy/desktop-memory
```

On arm64 Linux the last build step isn't needed and the same command runs without
Desktop, to debug the scenario only.

### Linux comparison (OS-3158)

Debug builds under Xvfb with two saved profiles, all windows closed, idle for
20 seconds. PSS covers Desktop and its WebKit helpers, not the connections.

| | Before | After |
| --- | --- | --- |
| Processes | 3 | 1 |
| PSS | 214 MiB | 62 MiB |

Opening and closing Settings 40 times left no web content process. Main process
PSS levelled off near 130 MiB with a constant thread count. WebKitGTK keeps its
network process, plus one shared-memory descriptor per closed window, until
Quit. These numbers say nothing about WKWebView: repeat the check on a Mac.

## Releases

[`release-desktop.yml`](../../.github/workflows/release-desktop.yml) publishes the
Mac app to GitHub. It has no CLI command, because only CI publishes releases.

1. Bump `version` in `apps/desktop/src-tauri/tauri.conf.json`. This is the version
   the app shows. The ones in `package.json` and `Cargo.toml` are not used.
2. Merge to `main`.

The workflow stops if `desktop-v<version>` is already released. Otherwise it
builds one `.dmg` for Apple Silicon and Intel, runs the native tests, and checks
the signature, both architectures and the version of the app inside the `.dmg`.
Then it creates the `desktop-v<version>` tag and a pre-release with the `.dmg`.
If a run fails, fix the cause and choose **Actions → Release Desktop → Run
workflow** on `main`.

Desktop has its own tags because `v*` releases are for self-hosting. Marking
Desktop builds as pre-releases keeps the self-hosted one as "Latest".

Until OS-3159 is finished, a release build has these limits:

- Apple has not notarized it. macOS blocks the first launch until the user
  chooses Open Anyway in System Settings → Privacy & Security.
- It needs Node.js and the Convoy CLI installed separately.
- It does not update itself, and there is no Windows build.

## Dev commands

```bash
pnpm desktop:dev          # tauri dev (starts vite on :1430 + Rust build)
CONVOY_DESKTOP_ONBOARDING=1 pnpm desktop:dev   # open setup using the checkout CLI
CONVOY_DESKTOP_CLI=convoy-dev pnpm desktop:dev   # use the checkout CLI for legacy profiles too
CONVOY_DESKTOP_CLI=convoy pnpm desktop:dev       # test setup against the installed CLI
pnpm desktop:build        # production bundle
pnpm desktop:types:check  # frontend typecheck
```

`signingIdentity: "-"` in `tauri.conf.json` gives each build an ad-hoc signature,
which needs no Apple account. macOS ties folder permissions to the signature, so
after a rebuild it can refuse the app a work folder in Documents without asking.
Runs then fail with `EPERM`. Reset the permission after each build, before
opening the app:

```bash
tccutil reset SystemPolicyDocumentsFolder com.convoy.desktop
```

Requires the Rust toolchain. The desktop icons use the 1024 px PNG embedded
in `apps/landing/app/icon.svg`. Generate the desktop formats with
`pnpm exec tauri icon` in `apps/desktop`. For `icon.icns`, center the 824 px
tile on a transparent 1024 px canvas before generating. Keep `tray.png`
separate, with the five-by-six grid of the C centered on a transparent
36 px canvas. This visual change adds no CLI action.

## Settings playground

`/playground/desktop-settings` is a visual reference with sample data.
Only the playground includes simulated connectivity and reset controls.
