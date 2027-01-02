# Environment load

OS-2672. Convoy shows how busy each environment is, so a member can pick a
calmer machine before sending. The service on the machine measures; Convoy adds
the threads it runs there. It applies to [user](cli-user-environments.md) and
[team](cli-team-environments.md) environments alike.

Nothing here limits runs. The level is a hint, and a thread always starts where
the member sends it. Queueing under pressure is OS-3290.

## What a member sees

| Place | Shows |
|---|---|
| Composer's working-directory menu, every row | A status dot, and "Overloaded" in red. The load and running count are the row's accessible description, not visible text |
| Hover card of a set-up environment there, and of its row under Connected CLIs in the thread sidebar | The dot, and a Load section with the raw numbers while the environment is online |
| Settings → Environments, Organization settings → Environments, Project settings → Environments | A dot and a button that opens the Load popover: "3 running", "Busy · 3 running" in the warning color, "Overloaded · 3 running" in the destructive color, or "Not measured · 3 running". On a phone the button has its own line |
| Composer, above the input | A warning while the selected environment is overloaded |
| `convoy environment list` | Level, running and queued threads, CPU, memory |
| MCP `list_cli_profiles` | `load`: `calm`, `busy` or `overloaded` |

Hovering over a status dot for 600 ms shows whether the machine is online
and how busy it is, if measured. Leaving sooner cancels the tooltip. This
UI hint uses the existing load level and needs no new CLI command.

The dot is gray when offline, green when calm or not measured, amber when busy,
red when overloaded. Screen readers get the dot's state. The profile dot also turns
gray while the member's worker is down. The card, row description and
warning still report the machine's load. An older CLI or a service up for
less than a minute may report no level. It gets the online dot and the
load details say "Not measured". The level updates live. The count comes
from the last read.

### Load popover

- The environment: CPU, memory, disk, each with the share in use. Then the host, when its numbers are
  readable and differ. On Docker Desktop and OrbStack the host is the Docker VM,
  not the Mac or PC, and the row says "Docker VM".
- "Agents' memory" and "Agents' time waiting", on an isolated host with the shared
  [memory cap](cli-project-isolation.md#memory-cap-cli-02660-os-2679).
- "Time spent waiting", when the kernel reports pressure: the share of recent time
  that work waited for CPU, memory or disk. The share of throttled quota periods
  sets the level only, since it isn't a share of time.
- What makes the level busy or overloaded, for example "Memory on the Docker VM
  is the bottleneck."
- Running and queued threads.
- One row per set-up project: memory, CPU, running threads. A sleeping project
  uses nothing, so it has no row; its waiting threads count as queued. "Outside workspaces"
  is the environment's total minus the projects. A long list scrolls inside the
  panel, and long names and values wrap.

The numbers are read once when the popover or card opens, with their age. They
don't tick.

### Who sees it

Load follows access to the environment, with no permission of its own:

- a user environment: its owner;
- a team environment: a member who can run threads (`CLI_THREAD`) in a project
  connected to it, an admin of a project it allows, and an organization owner or
  admin.

Anyone else gets "Environment not found". Totals and thread counts cover the
whole machine for every viewer. A project is named only for a viewer who can
view it; the rest are added up into "Other projects". A member demoted to viewer
keeps the profile of their workspace, without the level. So does everyone in a
project that was disconnected, until its workspaces are cleaned up.

### Overload warning

While the selected environment is overloaded, even if the member's own worker
there is down, a composer whose environment can still change shows "<name> is
overloaded. New runs may be slow or fail." It suggests the calmest online
environment the member can use in this project, if one is less loaded and
doesn't report runtimes without the draft's. **Use <name>** selects it when it
is set up and has the same repository, compared by host and path so HTTPS and
SSH remotes match. Another SSH port is another server, and a remote that is a
local path matches nothing. The case of the path counts, except on github.com,
gitlab.com and bitbucket.org. A selected folder without repositories matches
only an environment whose single folder has none either. Otherwise there is no
button, and the warning says why: the environment doesn't have the repository,
the member has to pick a folder on it, or it isn't set up yet. Among equally
loaded environments, one with the repository comes first, then one that isn't
set up, then one that lacks the repository. When the selected folder has no
repository of its own, one that is set up comes before one that isn't. **Use <name>** moves focus to the
message input, since the warning goes away with its button. A thread that already runs somewhere shows no warning, because its
environment is fixed. Nor does a composer stored for later runs (automations,
repeats): a passing spike says nothing about them.

The warning reads the subscriptions the composer already holds.

## Data

`environments.loadLevel` (optional) is the level. Every query that lists
environments reads that document already. It is written only when the level
changes, so a steady machine re-runs no subscription.

`environmentHeartbeats.load` (optional) is the last sample and
`loadSampledAt` its time. The 30-second heartbeat writes that row anyway, and
no subscription reads it. Both fields are additive, so there is no migration.

The level goes away when the environment goes offline, is deleted, or a new
service takes over, so a downgraded CLI leaves no stale level.

```
load: {
  level?, bottleneck?: { place, resource },
  environment: { cpu?, memory?, disk?, stalled? },
  host?: { cpu?, memory?, stalled? }, hostKind: "machine" | "docker-vm",
  agents?: { memory?, stalled? },
  projects: [{ projectId, memoryBytes, cpuCores? }],
}
```

CPU is `{ used, total }` in cores; memory and disk are `{ used, total }` in bytes.

### Heartbeat

`cli/environments.heartbeatByKey` takes an optional `load`. There is no new
call. An older backend rejects an unknown argument, which would make the machine
look offline, so the `ok` answer carries `acceptsLoad: true` and the service
sends load only after seeing it. A failed send forgets that, so a backend rolled
back under a running service misses one heartbeat at most.

A beat without load from the same service keeps the last sample and level for 5
minutes, then drops them. Load never fails a heartbeat. The backend takes `load`
as any value and checks it itself: fields it doesn't know are removed, so a newer
CLI can add some; a report with a missing or impossible value (a total of 0, a
negative or infinite use, more CPU than there is, a stall over 100%) is dropped
whole; rows without a valid project id and rows past 128 are dropped alone. The
service sends the beat without load when sampling fails or takes longer than 5
seconds. A late sample is thrown away, and no other starts while it is stuck.

### Queries

Both are one-shot reads (`useConvex().query`), in `cli/environmentLoad.ts`.

- `listByProject({ projectId, apiKey? })`: environments the caller can use in
  the project, with level, totals, running and queued. The CLI command and the
  open menu use it.
- `get({ environmentId, projectId? })`: one environment's popover. A member
  passes the project that gives them access.

Running is every thread a session of the environment holds, waiting ones
included. Queued is every thread with a waiting message on a profile of the
environment that no session holds. The count goes through sessions, because a
profile document can be near 1 MiB. A
[sleeping project](cli-user-environments.md#on-demand-projects) has no session,
so its waiting threads are found through its work rows. Any other worker that
has been down for five minutes has neither, so threads waiting for it aren't in
the queue until it is back.

Running can be higher than the number a disconnect dialog gives: that one counts
the threads that will fail, not those waiting for an answer.

`listByProject` covers every environment in one query, which can reach 4,096
index ranges: 16 environments with 128 workspaces each. The menu then shows no
counts and the command fails. Real setups are far from that; read each
environment on its own if one gets close.

## Measuring

The service takes one sample per heartbeat round and uses it for every backend it
is enrolled on. Each backend gets only its own projects; work for another
backend is part of "Outside workspaces". CPU is the difference between two samples, so it is
missing from the first, and from a project whose processes are new since the last.

### Totals

| | Linux | macOS | Windows |
|---|---|---|---|
| Memory | `/proc/meminfo` `MemAvailable` | `vm_stat` free, inactive and speculative | `os.freemem()` |
| CPU | `/proc/stat` | `os.cpus()` | `os.cpus()` |
| Disk | `statfs` of the folders that hold projects | same | same |

A shared machine can have projects on several disks. The one closest to its busy
threshold is reported. Before the first project, and on an isolated host, it is
the disk of the folder that holds the projects.

In a cgroup v2 container the environment's own numbers come from
`/sys/fs/cgroup`: `memory.current` minus the file cache (`inactive_file` and
`active_file`, which the kernel takes back first) against `memory.max`,
and `cpu.stat` against `cpu.max` or the cpuset. `os.totalmem()` and `os.cpus()`
describe the host there, so they are never used on Linux. With no limit
(`max`), or one at or above the host's size, that resource has one set of
numbers, reported once. With a limit, `/proc` gives the host's numbers beside
the container's own, and disk stalls come from the container's `io.pressure`. The
host's level counts every host reading, shown or not, so a limit that is lifted
leaves no level behind.

A container on cgroup v1 reports the host's numbers only.

### Projects

- **Isolated, with systemd scopes.** The sum of the project's
  `convoy-project-<uid>-*.scope` cgroups. A project has one Linux account per
  member plus its service account, and all of them count, whether or not their
  worker runs: a private project shell uses the machine too. Detached processes
  stay in their scope.
- **Isolated, without scopes.** Every process of those accounts, found by UID in
  `/proc`, detached ones included.
- **Shared.** The worker process and everything below it. A daemon that left the
  tree falls into "Outside workspaces".
- **Shared, one registered project in a container.** The container's cgroup. A
  second registered project ends that, even while its worker is stopped, because
  what it left running isn't the first one's.
- **Windows.** No project rows.

Without a cgroup, memory is the sum of resident sizes. Shared pages count once
per process, so a project can read high, and "Outside workspaces" stops at zero.

### Levels

Each reading has a level, and the environment's level is the worst of them
across the environment, the host and the agents' slice. The one that set it is
the bottleneck. Thresholds started from t3code's `HostResources.ts`.

| Reading | Busy | Overloaded | Counts while |
|---|---|---|---|
| Memory, some work stalled, 10 s average | 10% (not the slice) | | |
| Memory, all work stalled, 10 s average | 2% (agents' slice 5%) | 10% (20%) | |
| Memory available | under 10% | under 4% | never on macOS, even when its pressure level can't be read |
| macOS memory pressure level | 2 | 4 | |
| CPU stalled, 60 s average | 25% | 60% | less than 10% idle |
| Load average per CPU, when the kernel has no pressure files | 1.5 | 3 | less than 10% idle |
| Disk, all work stalled, 60 s average | 10% | 30% | |
| Disk free | under 15% or 20 GiB, the smaller | under 5% or 5 GiB | |

A level is left later than it is entered, so a value near a threshold doesn't
flip it: percentages and load fall to 40% of the entry value, idle CPU rises
above 40%, free space grows to 1.25 times the limit. The service keeps this
state in memory. A reading that can't be taken keeps its last level.

- `/proc/pressure` is missing on some kernels, OrbStack's included. The load
  average covers CPU there, and available memory covers memory.
- A container with a CPU quota and no pressure files uses the share of periods
  the kernel throttled it. The load average is the host's.
- With no stall figure at all (Windows, a cpuset), under 10% idle is busy and
  never overloaded: a compile that fills the CPU for a minute is normal.
- Stalls inside the agents' slice also show in the host's memory pressure. While
  the slice exists, host memory stalls count only when under 10% is available.

## Commands and tools

`convoy environment list` prints the project's environments for the signed-in
member, with `--project`, `--org` and `--json` as in `convoy profiles list`. A
team Space's agent can't call it, as it can't list profiles.

MCP `list_cli_profiles` adds `load` to a profile on an environment. The numbers
stay out of MCP: the level is enough to pick a target, and an agent with a shell
has the command.

## Cost

- No new subscription, call or cron. The heartbeat mutation writes one more field
  on a row it already writes, about 1 KB plus 100 bytes per project.
- `environments` gets one write per level change, which re-runs the lists that
  show it.
- `listByProject` reads, once per opened menu or command: the caller's
  environments, and for each its heartbeat row, sessions, the threads they hold,
  one work row per project with work, and the pending threads of those profiles.
- `get` reads the same for one environment, plus the projects in its sample.
  Each settings row runs it once when it appears and again when its popover
  opens.
- On the machine: a few files per 30 seconds. Only a host without scopes walks
  `/proc`, or runs `ps` once on macOS.

## Not covered

- Choosing an environment automatically. The member can switch from the warning.
- Load history.
- The Mac or PC under a Docker VM. The container can't read it.
