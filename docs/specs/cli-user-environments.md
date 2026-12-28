# User environments

OS-2241. An environment is a place that runs an operating system and executes
its owner's CLI threads: a laptop, dev box, VM, devcontainer or managed Docker
container. Its owner enrolls it once. After that it is offered in every project
where the owner can run threads, and a project gets set up on it the first time
the owner picks it there. Nobody runs `project add` on the machine for each
project.

The environment's mode, shared or isolated, works as in
[shared environments](cli-shared-environments.md). This spec covers what sits
above it: the environment as a principal, where it is offered, first-use setup,
and settings. Organization-owned environments are
[team environments](cli-team-environments.md); project environments and
on-demand sandboxes are out of scope.

Prototype: `/playground/user-environments`. Terms: [CONTEXT.md](../../CONTEXT.md).

## Model

```
environments   owner, scope: "user", name, hostname, mode, url-independent id,
               apiKeyId, isOnline, lastSeenAt, availability, soft delete
environmentHeartbeats  environmentId, lastHeartbeatAt (liveness only)
cliProfiles    + environmentId (optional)
               + managedSetup (shared only): Convoy Desktop runs here
setupRequests  environmentId, userId, projectId, profileKey, folder (shared only),
               source: empty | clone | managed,
               status: pending | failed, error, createdAt
apiKeys        kind gains "environment"; a worker key may have an environment
               key as its source
```

A CLI profile stays one user and one project. An environment has one profile
per set-up project, and that profile carries `environmentId`. The composer,
threads, workflow runs and MCP keep reading profiles and never learn about
set-up requests. A request exists only while a setup is pending or failed;
success deletes it, because the profile the CLI registers is the result.

A project added on the machine (`project add`, TUI Add project) registers a
profile with `environmentId` and needs no request.

## Enrollment

`convoy environment enroll` enrolls a machine. It joins the existing
`convoy environment` group from [managed environments](cli-environments.md),
with one difference. Every other subcommand there requires `--env <name>`;
for `enroll` it is optional.

- Without `--env`, it enrolls the machine it runs on.
- With `--env <name>`, it enrolls that managed Docker container from the host.
  The container has no browser, so the host shows the device code and passes
  the key into the container over stdin, as project setup passes keys today.
  The host reads and writes the container's enrollment through the hidden
  `convoy environment enrollment` command (`--json` prints enrollments without
  keys, `--receive` saves one from stdin), so the container's CLI must be
  0.150.0 or newer, and 0.198.0 or newer in an isolated container, the first
  whose isolated service heartbeats, re-mints worker keys after a re-enroll and
  clones from the web with a launcher that drops a failed clone. Enroll refuses an older isolated container
  before the browser step and names `convoy environment update --env <name>`. The approve page shows `<host>/<name>` as the machine.
- `convoy run --env <name>` never enrolls. It talks only to Docker and can run
  with nobody at the keyboard to approve a code. On an unenrolled environment
  it prints the enroll command and carries on.
- On native Windows (CLI 0.260.0, OS-2782) only this machine enrolls, always
  shared; `--env` refuses before the browser step, and the records holding
  keys pass the service state's ACL checks first
  ([cli-windows.md](cli-windows.md#enrollment)).
- `enroll` starts the service, so an enrolled environment is always listening
  until the machine reboots. On a Linux VM nothing restarts it yet; until
  OS-2466 adds a systemd user unit, the user runs `convoy service start -b`
  after boot, from cron `@reboot` or their own unit.
- The TUI shows whether the machine is enrolled. On Local and managed Docker
  targets, shared or isolated, the Actions panel offers two commands.
  `[e] Register with Convoy` hands the terminal to `convoy environment enroll`.
  `[n] Remove from Convoy` lists the backends the service reports. The user
  picks one with the arrow keys and confirms removal. The TUI then runs
  `convoy environment unenroll --url <backend>` (with `--env <name>` on a
  managed target). Other enrollments stay. The Details pane has
  an Enrollment field per backend: online or connecting, connected from
  another machine, or deleted, the last two with the enroll command. With no
  enrollment it says "not enrolled" with the command.

Shared environments enrolled first (OS-2297) and isolated ones from OS-2668, so `enroll --env` builds on
[shared Docker environments](cli-shared-environments.md#shared-managed-docker-environments)
(OS-2251), which land first. After a reboot, `convoy service enable` brings
the service back: at login on a Mac (OS-2255), at sign-in on Windows
(OS-2783), and at boot on a Linux VM with lingering on (OS-2466; see
[start at boot on Linux](cli-shared-environments.md#start-at-boot-on-linux)).

Enrollment runs the browser device-code flow of
[browser login](cli-browser-login.md) with `purpose: "environment"` on the
request. The poll that completes it creates the `environments` row and one key
of kind `environment` with no expiry, named `Environment (<name>)`. The
environment's name starts as the request's hostname. The approve page reads
"Enroll environment" for such a request. The key lives until the environment is
deleted; rotation is OS-2244. The command reads the mode with
`environmentMode()`, which falls back to the launcher registry when
`~/.convoy/environment.json` is missing. The web never chooses the mode. To
change it, delete the environment and enroll again.

### Backends

An environment belongs to one backend URL. The identity file,
`~/.convoy/environment.json`, gains an `enrollments` list keyed by URL, each
with the environment id and key. One machine enrolled to prod and to dev is two
environments, one in each backend's settings, and the service opens one
connection per enrollment. `enroll --url <url>` picks the backend; without it,
the command prompts as `setup` does. Deleting one enrollment leaves the others.
Profiles keep their own `url` and `api_key`, so `connect --profile` and
existing registrations are unchanged.

An enrollment holds `url`, `environmentId`, `apiKey` and the environment's
`name`. Only `enroll` writes the file; the service never does, so a heartbeat
answer can't overwrite a newer enrollment. The file stays owner-only; writing
an enrollment on a machine without the record also fixes its mode, which
closes the mode choice.

### Existing profiles

Enroll adopts the machine's shared registrations: they switch to the
environment key within seconds (the service re-reads the identity file with
config.toml; an idle worker restarts on the new key at once, a busy one when
its turns finish), and their profiles get
`environmentId` at the next register, so those projects show as set up.
Ordinary `connect` profiles are left alone and keep working on their own keys.
No existing key is revoked. Isolated registrations keep their own worker keys:
one added by hand with a manual key gets no `environmentId` and is never
re-minted. The environment therefore still shows as "Not set up" in that
project, and Set up there fails with a message naming the registered profile
([First use](#first-use-in-a-project)).

### Re-enrolling and clones

One live service per environment. A second service connecting with the same
key gets the session-conflict answer `connect` gets today, naming the hostname
that holds the connection, and the user chooses to take over or stop. A copied
disk therefore shows up as a conflict, not as a silent duplicate. No machine
fingerprinting.

The rule is enforced on the environment heartbeat. The service sends a new
`instanceId` for each process and the `previousInstanceId` the backend last
accepted from this machine, which the service keeps in
`~/.convoy/service/environment-instances.json`. A backend's shared
registrations start on the environment key only after its first accepted
heartbeat, so a copy never runs work on it before it learns about the
conflict. Workers already running on their own keys keep running meanwhile;
only deleted or conflict stops them at once. The backend accepts it when the row holds no instance, the same one,
the named predecessor, or one with no heartbeat for 60 seconds; otherwise it
answers `conflict` with the holder's hostname. A restarted service therefore takes over its own
environment, and of a disk and its copy running together, one gets the
conflict. The conflicted service stops that backend's registrations and keeps
heartbeating, so they come back when the other machine stops. Taking over is
`enroll` again: the new key locks the other copy out.

`enroll` on a machine whose identity file names a live environment of the
approving user replaces that environment's key and keeps its profiles. It
also clears the recorded service instance, so the new key's service never
meets its predecessor's conflict. Any
other case, including an identity file for a deleted environment or another
user's, creates a new environment.

The web can't create an environment, because it can't reach a machine. Add
environment in settings shows the enroll command with this backend's URL
filled in, as the Backend URL block does today.

## Where it is offered

Only the owner sees their environment. It is offered in a project when the
owner is currently a member with `CLI_THREAD`, the permission that runs threads
today. The check runs on every read. Worker issuance from a manual key keeps
`PROJECT_UPDATE`; from an environment key it needs `CLI_THREAD`.

Availability is an environment setting. "All my projects" is the default.
"Selected projects" (OS-2304) limits it to the projects picked. Deselecting a
set-up project removes its setup through the same path as Delete on the
profile.

## First use in a project

The composer's working-directory menu has [one row per
place](cli-thread-context-selectors.md#one-row-per-place). A
profile with `environmentId` uses the environment's current name as its
machine name. Team machines have their own group and match a search for
"team". Personal isolation modes appear in Settings → Environments.
The composer omits them from labels and search, including offers to set up
a machine. `listByProject` returns the environment with the profile. The
selector's trigger and search use the same name, and so does the
profile's row in the sidebar's Connected CLIs, online or offline. **Manage
machines** in the menu opens Settings → Environments, which renames it. Its dot
is the profile's worker session, as for any profile; until OS-2302 every set-up
project keeps a worker, so it matches the environment's state. The profile
hover card gains an Environment row above Machine. The pill beside
it that picks between working locally and a worktree stops calling itself
"Environment" and reads "Worktree".

"Your machines" also lists the owner's other offered environments, each with
"Set up" at the right edge. Set up opens a
popup titled "Set up {project} on {environment}". It asks for the source and
the project folder. Source is a two-option control above the folder: Empty
folder, the default, or Clone from URL. Choosing Clone adds one field,
Repository URL, and nothing else. On an isolated environment the popup has
the Source control but no folder: the profile key names the folder, and a line
under the title says so: "Convoy creates an empty folder for this project in
the workspace on {environment}", or with Clone chosen "Convoy clones the
repository into a new folder…". There the URL field's hint reads "A private
GitHub repository clones only when it is connected to this project in
Integrations settings.", with "Integrations settings" linking the project's
GitHub integration page in a new tab, so the popup keeps what was typed. An empty URL keeps Set up enabled; submitting marks the
field with "Enter the repository's URL, like https://github.com/acme/app.git."
A field's error shows right under the field, above its hint, and is read first.
The popup scrolls inside a short viewport and opens at its top. Set up takes focus once the defaults load, and on
Retry. Defaults that arrive after the user has pressed a key or clicked in the
popup leave focus where it is. A (?) beside the folder label explains it:
"The folder on {environment} where this project's threads run. If it already
exists, Convoy uses it as it is." With Clone chosen, the second sentence reads
"Convoy clones the repository into it, so it must be missing or empty." The
profile key sits under a collapsed Advanced, with the hint "Names this setup in
CLI commands, like `convoy connect --profile <key>`". Advanced opens when the
key is rejected, and on Retry; a rejected key shows as `<key>` in the hint. Retry reopens with the failed request's source, scrolls the URL to its end so
the repository name shows, and labels the error "Last attempt: …", since a
source switch can hide the field it names.
The defaults:

| Field | Default |
|---|---|
| Source | Empty folder. With Clone from URL, the URL is prefilled from the first `gitRemoteUrl` on the owner's other profiles in the project, as HTTPS: an SSH remote `git@host:path` becomes `https://host/path` and credentials are dropped. Same in both modes. The connected repository becomes the default once the GitHub integration links one |
| Folder | Shared: `~/convoy/<key>`, any absolute or `~/` path accepted, where `~/` is the account's home, or `/workspace` in a shared managed Docker environment; an existing folder is reused as is, and a clone target must be missing or empty. Isolated: none in the popup or request; the service uses `<key>` under the workspace root, which must be absent, for a clone too |
| Profile key | The project alias, lowercased |

An alias is unique inside one organization and an environment spans them all,
so a key or folder already used on this environment gets the organization slug
in front: `acme-os`. So does a key the owner already uses in this project on
another machine: a profile is one user, project and key, so a second machine
on the same key would take over the first one's profile, and Set up refuses
it. A prefixed key that is invalid or also taken falls back to `<key>-2` and
up. A later alias rename changes nothing on the environment.

Submitting writes a set-up request with status `pending`
(`cli/setupRequests.create`), with `source: "clone"` and `cloneUrl` when Clone
is chosen. An isolated request carries no folder; `create` drops one sent anyway. A clone URL must be HTTPS without a username or password, as
`project add --clone` requires. One request exists per environment and project;
Retry sets a failed one back to `pending` with the new values. The service
holds one environment-scoped subscription to its pending requests
(`listPendingByKey`, authorized by the environment key) for each enrollment
whose heartbeat was accepted. It runs the existing `project add` path in the
service (with `--clone <url>` for a clone), one request at a time, with `~/` expanded as in the Folder row. A
request canceled while it waits behind another is skipped; one already running
finishes. A failure is reported with `failByKey` and its message; a failure the
service could not report runs again at the next heartbeat round. A source the
service's CLI doesn't know fails with "Update the CLI" instead of setting up an
empty folder. A backend without set-up requests leaves the subscription closed
until the next heartbeat round, and never stops the service. Success makes no call:
the worker's next register on the environment key, or in isolated mode on a
worker key minted from it, creates the profile and deletes the request in the
same mutation. A request runs once per service
process unless it failed, so a restarted service runs a still-pending request
again, and `project add` reuses the registration it already saved.

#### A worker that can't start

OS-3361. `project add` can succeed and the worker still never register. When
the service gives up on a worker ([retry limit](cli-service.md)), it reports each pending
request that worker was set up for with `failByKey`, so the web shows the
error and Retry. One crash that a retry recovers from reports nothing, and
neither does a worker that already registered. A report that doesn't reach the
backend is sent again at the next heartbeat round. This holds for personal,
Desktop and team environments.

The error is fixed text, chosen by the worker's [failure
reason](cli-service.md#worker-failure-reasons), never its output: "The
workspace couldn't start. The Linux sandbox did not start. Retry, or run convoy
project check `<key>` on the machine." With no known reason the middle sentence
is "Its worker stopped before it connected to Convoy." On a team environment the
last one says to ask an organization admin to run the check. A computer
connected by Convoy Desktop may have no `convoy` command, so there it reads
"Retry once that is fixed."

Retry runs the request again, which starts the failed worker again. If the
worker comes up after the report, its register deletes the failed request and
the workspace is ready. An older CLI never reports this, so its request stays
pending until the user cancels it.

The service runs `project add` in the environment's mode. In isolated mode the
folder is `<key>` under the launcher's workspace root, which must be absent, and
the launcher prepares it off the service's event loop. The service mints the project's worker key from the environment
key (`createProjectKey`): `isWorkerSourceKey` accepts an environment key as a
source, the worker key carries no expiry, and the source needs `CLI_THREAD` on
the project. The registration saves the environment key's id as
`project_isolation.environment_key_id`, which tells these from registrations
added by hand with a manual key
([after re-enrolling](#isolated-worker-keys-after-re-enrolling)). Register finds the environment
through the worker key's `sourceKeyId` too, so the worker's first register
sets `environmentId` and deletes the request, as on the environment key. A
worker key minted from a manual key never joins an environment. A project
already registered on the machine under another key, by hand, fails the
request before `project add` with "This project is already registered on this
machine as `<key>`. Keep using that profile; setting it up again from the web
isn't supported yet, so discard this setup." Removing the profile doesn't help:
`project remove` keeps the launcher's workspace, which pins the project to its
folder. The service reads the launcher
registry asynchronously too, so a busy registry (up to the launcher's 10-second
lock wait) never stalls the heartbeat. Its workers on environment-minted keys
start only after the enrollment's first accepted heartbeat and stop while it is
deleted or in use elsewhere, as shared ones do; a failed heartbeat changes
nothing. Workers on a manual key's worker key never wait.

### Managed setup

A computer connected by Convoy Desktop needs one confirmation per project
(OS-3155). The user doesn't have to type a path, key or repository URL.

The computer says when it can do this. At `connect` and at each launch, Desktop
calls `environments.enableManagedSetupByKey` once the running service reports
the `managed-setup-v1` capability (CLI 0.277.0). That sets `managedSetup` on
the owner's shared environment. An environment enrolled only through the CLI
never gets it, so its folder form stays. Team and isolated environments refuse
it.

`setupRequests.createManaged` takes an environment and a project. It checks
that the caller owns the environment, has `CLI_THREAD` in the project, and that
the environment has `managedSetup`. The request has `source: "managed"` and no
folder or URL. Its `profileKey` is a placeholder the computer ignores. A second
request while one is pending returns the same one. Retry sets a failed one back
to pending. A request that names its own folder is refused and kept, since this
call carries no folder. An older service refuses the unknown source with "Update the CLI".

The computer picks the folder in this order:

1. The project's existing registration. Its profile key is derived from the
   server, the environment ID and the project ID, the same key Desktop's
   onboarding uses. The registration in `config.toml` is the saved mapping, so
   the folder confirmed during onboarding, custom or not, is reused after a
   restart and after the project is renamed.
2. A new folder in `~/Documents/Convoy`, named after the project with path
   separators, control characters and leading dots replaced. If that name is a
   link, has files, or belongs to another project, the computer tries `-2`, `-3`
   and so on. An empty folder left by an interrupted setup is reused.

It refuses a mapping that points at the home folder, Documents,
Documents/Convoy or a link. Setup checks this, not every run: only the owner's
own account can change the folder later, and runs already have that account's
access. Only the project's own folder is registered. Joining
or opening a project creates nothing.

In the web app:

- Choosing the computer in the working-directory dropdown opens "Set up
  {project} on {computer}". One popup holds everything, so nobody has to find a
  second screen to choose the folder. The folder field starts with
  `~/Documents/Convoy/{project}`, which `defaults` returns for such a computer,
  and Set up has focus. The popup says that threads can also reach other files
  the account can open, and, when the computer is offline, that setup starts
  later. Clone from URL sits under Advanced.
- With the folder unchanged and no clone, Set up sends `createManaged` and the
  computer picks the folder in the order above. The path shown can then differ
  from the one used: a saved mapping wins, or a number is added. The field's
  help says so. An edited folder or a clone sends `create` with the values
  shown, and its Retry keeps them. The profile key appears under Advanced only
  in that case, because the computer derives its own otherwise.
- With no directory selected, or while a setup submitted here is running, the
  dropdown's button shows the state: "Set up {computer}", "Setting up
  {computer}…", "Waiting for {computer}" when offline, or "Setup failed on
  {computer}". Choosing its row in the dropdown opens a dialog with Cancel,
  or the setup popup with Retry once it failed.
- Send works before setup is done. It opens the same popup if needed, keeps the
  message in the composer and shows "Sends when {computer} is ready". Once the
  profile registers, the composer selects it and sends the message once, after
  any running upload. If setup fails, a toast gives the reason and a Retry that
  holds the message again. Canceling, editing the text or its attachments,
  picking another directory or switching to another draft drops the hold and
  keeps the text, so only what the user sent goes out.
- The hold lives in the open composer. After a reload or after leaving the
  page, setup continues and the text stays in the draft, but the user presses
  Send again. A server-side queue would have to store a message with no thread.
- With no profile in the project, the threads page and Quick thread stay usable
  when such a computer is offered. The no-profiles state is for everyone else.
  The task composer is always usable, and without such a computer its Send opens
  the [setup dialog](cli-no-profiles-onboarding.md#task-thread-composer).
- A new thread starts on a runtime the computer has. If it reported its
  runtimes and Claude Code isn't one, the first one listed is used, unless the
  user picked another.

There is no `convoy` command for the request. On the computer itself,
`convoy project add` and Desktop already do this; the request exists to reach
the computer from the web.

### Isolated worker keys after re-enrolling

OS-2669. Enrolling again replaces the environment key and deletes the worker
keys it minted, and Delete or unenroll deletes them too, so after any of these
an isolated project's worker key is rejected. The service then mints a new one
from the current environment key, with no prompt:

- The worker reports the rejection (`auth-rejected`, at register or heartbeat),
  and the service marks that worker rejected until it restarts on another key.
- A heartbeat's `ok` answer carries the environment key's id (`apiKeyId`). On
  the rejection, and again at every reconcile (every 2 seconds), the service
  compares the registration's `environment_key_id` with that id. When they
  differ, it mints a worker key from the current key through
  `createProjectKey`, saves it with the id the mint returns in config.toml for
  every profile of that project on that backend that still holds the old key
  (aliases share one; a profile `project add` changed meanwhile keeps its
  own, and the unused key is named in the warning), logs the
  new key's id to `convoy service logs`, and the worker restarts on it. The
  mint runs outside the service's command queue, one at a time per worker, so
  a slow backend never holds up `project add` or `service reload`.
- When they match, the current key minted the rejected one, so someone deleted
  it on purpose (API Keys, or removing the setup in OS-2303). The service mints
  nothing and the worker stays failed with the rejected-key guidance. The
  check repeats, so a rejection seen just before the service learns about a
  new enrollment still renews once it does. Enrolling again later renews that
  key too: enrolling is a deliberate act on the machine, and removing a setup
  for good is OS-2303's Delete.
- A registration with no `environment_key_id`, added by hand with a manual key,
  is never re-minted.
- A failed mint (the owner lost `CLI_THREAD`, a network error) becomes the
  worker's warning and goes to the service log, and the service tries again
  every 30 seconds. A key it minted but couldn't save is named in that warning,
  so it can be deleted in API Keys.

`enroll` prints how many of the machine's isolated projects on that backend
get new worker keys, counting a project's aliases once: "2 isolated projects
get new worker keys." `enroll --env` prints the container's count. The trigger
is the rejection, not the changed id, so a worker key that still works is
never replaced. That makes the count an upper bound in one case: an identity
file naming another user's environment creates a new environment, the other
user's keys keep working, and nothing is renewed.

| State | Dropdown |
|---|---|
| pending, environment online | A spinner, "Setting up…" on hover; Cancel |
| pending, environment offline | A clock, "Waiting for {environment}" on hover; Cancel |
| failed | A red alert icon, the error on hover. The row opens the popup as "Retry setup on {environment}" with the previous values, the full error, and "Discard setup" to remove it |
| ready | A profile like any other |

Every row stays on one line: the state is an icon, not a text line. In the
no-profiles list a failed row reads "Setup failed"; the full error opens on
hover, focus or tap of the red alert icon before Retry.
Enter on a row runs its action: Set up, the Retry popup, or Cancel; a click on a
pending row cancels only through its Cancel button. A canceled setup shows a
toast with Undo, which sends the same request again and, in the composer that
started it, selects the working directory once it registers again. The popup marks a
rejected folder or key under its field until that field changes, confirms a
sent request with a toast, and returns focus to whatever opened it. In the
no-profiles list, a row that is now pending hands focus to the list instead of
its Cancel, so a second Enter keeps the request. Settings
shows the same states without the actions, and only for projects that have one
([Settings](#settings)).

The popup's defaults come from `defaults`, read once when it opens. A key or
folder counts as used when one of the environment's profiles has that profile
key or a configured folder ending in `/convoy/<key>` (isolated: ending in
`/<key>`), or another project's request on the environment names it. A key also counts as used when another of
the owner's profiles or requests in this project holds it. Set up has no `convoy` command: on the
machine, `project add` already does it, and the request exists only to reach
the machine from the web.

A pending request has no timeout. When setup succeeds the composer selects the
new working directory, unless the setup failed or was canceled in the meantime. Only the owner sees requests.

A shared environment clones as its account, with that account's `gh auth
login` or git credentials, and `GIT_TERMINAL_PROMPT=0` turns a missing or
rejected login into a failed request whose error names `gh auth login`; the
user logs in on the machine and picks Retry. A clone target that exists and is
not empty fails the same way.

### Cloning in an isolated environment

OS-2675. The launcher clones inside the project's sandbox, as `project add
--clone` does, into `<key>` under the workspace root. The sandbox has no git
login, so a public HTTPS repository clones as is, and a private GitHub
repository clones with a token the backend mints for that one clone:

- The service first checks that the launcher lists the `clone-v2` capability.
  An older one would drop the token and keep a failed clone pinned to its URL,
  so the request fails with "Rerun install.py with the same arguments, or for a
  managed Docker environment run convoy environment update on the host".
- It then calls `integrations/github/cloneTokens.mintByKey` with the
  environment key and the request id, over the HTTP client with a 30-second
  timeout. The backend answers with a token when the environment is isolated,
  the request is that environment's, pending and a clone, the owner still has
  `CLI_THREAD` on the project, and the URL is `https://<host>/<owner>/<name>`
  (`.git` optional, no port) of a repository the project's GitHub integration
  links on that host. Anything else answers null, and the clone runs without a
  token. The mint runs before the launcher checks anything, so a GitHub outage
  also fails the clone of a linked public repository; Retry fixes both.
- The token is an installation token for that repository alone, with
  `contents: read` and `metadata: read`, and GitHub expires it after an hour.
  Any member who can run threads in the project can therefore read the code of
  a repository the project links, on their own environment. The launcher
  treats it as opaque (GitHub's format changes): at most 4096 printable
  characters, no whitespace. A GitHub refusal fails the request with "GitHub
  refused Convoy access to clone this repository…".
- The token reaches the launcher in the request on stdin. The launcher writes
  it to a pipe that bubblewrap mounts as a file for the clone's sandbox only.
  A credential helper set through `GIT_CONFIG_*` for `https://<host>` alone
  reads it, so git never offers it to another host. It never appears in a
  command line, the launcher registry, config.toml, the remote URL or the
  repository's git config. `git pull` inside the sandbox later has no login
  (OS-2301 is cancelled).

`convoy project add --clone` on the machine gets no token: the mint is keyed to
a set-up request, and the machine has no other credential the backend could
trust for it. For a private repository there, the user logs in to git inside
the project shell, as [isolated projects](cli-project-isolation.md) describes.

A failed clone leaves nothing on the machine. Root never deletes it: the
launcher first checks that the folder, its worktrees folder and the private
HOME are still the project's own (owner and mode 0700), then empties them in
a sandbox running as the project's UID, removes the empty folders and the
registry entry, and frees the UID. A folder that isn't the project's stops the
cleanup and is left alone. A cleanup that leaves anything keeps the entry and
its UID, and the next add cleans up again. So Retry with the same or another
URL or key works, and Discard leaves nothing behind. A pending clone left by a
launcher that died mid-clone is cleaned up the same way on the next add,
which then uses that request's source. The errors say what to change:

| Failure | Error |
|---|---|
| Not found, no access, wrong URL | "git clone failed. Check the URL, and that the repository is public or connected to this project in Integrations settings, then retry." |
| Folder exists | "The folder `<key>` already exists in this environment's workspace. Under Advanced, choose another profile key, then retry." |
| Over 5 minutes | "git clone took longer than 5 minutes. Try a smaller repository, or clone it in a project shell." |
| Cloned before from another URL | "This project is already cloned on this environment from another URL. Retry with that URL, or discard this setup." |
| Cloned before under another key | "This project already has a folder on this environment under another profile key. Retry with that key under Advanced, or discard this setup." |

The last two rows follow a clone that succeeded before a later step failed
(the worker key, say): the folder stays, as `project remove` keeps it, until
OS-2303. Retry with the same key and URL reuses it, and so does Retry as an
empty folder. The launcher holds its registry lock for the whole clone, so
other projects' launcher calls on that machine wait up to 10 seconds and then
fail while a clone runs (OS-2677).

A failed request's error says what to change. A folder that overlaps another
profile's folder, or the worktrees folder next to it, names that profile and
the folder, then offers another folder or `convoy project remove <key>`.

### Other hosts of the dropdown

Workflow runs, agent auto-submit and MCP `list_cli_profiles` see profiles only,
so they never meet an unfinished setup, and an MCP agent can't start one. The
threads page's no-profiles state counts offered environments: an enrolled user
sees one row per offered environment, with its presence and a Set up button,
or that setup's state, first, and the
interactive `connect` and the backend URL move under "Other ways to connect".
The state gives way to the composer once the profile registers, or at once when
a computer with [managed setup](#managed-setup) is offered. A user with no
environment sees `npx @useconvoy/cli environment enroll --url <this backend>`
first and `connect` under "Other ways to connect".

## Online, idle and offline

The service sends one heartbeat per environment every 30 seconds: the
`cli/environments.heartbeatByKey` mutation with the environment key and
`{ instanceId, previousInstanceId?, load? }`, one function call over the Convex HTTP
client (as the session heartbeat, OS-2551). It answers `ok` with the
environment's id and name, the environment key's id and `acceptsLoad: true`, `conflict`, `not_found` for a key that isn't an
environment's, or `unauthorized` for a deleted key. `load` is the machine's
[load sample](cli-environment-load.md#heartbeat), sent once the backend has
answered `acceptsLoad`.

Liveness follows the session model ([online status](../architecture/cli-bridge.md#online-status)).
The heartbeat stamps an `environmentHeartbeats` row, which only the conflict
check, the offline sweep and the one-shot [load queries](cli-environment-load.md#queries)
read, so a healthy heartbeat re-runs no
subscription. `environments.isOnline` changes only on the first accepted
heartbeat, a change of service instance, and the sweep; `loadLevel` changes with
the machine's load level. The existing 30-second
`sweepOfflineSessions` cron also takes environment heartbeat rows older than
60 seconds, sets `isOnline: false` and `lastSeenAt` to the last heartbeat, and
deletes the row, so no second cron is needed. Settings shows Online or "Last
seen" from that stored state, with no client clock. A killed service shows
offline 60–90 seconds after its last heartbeat.

Backends are heartbeated concurrently, each with the HTTP client's 15-second
timeout, so one unreachable backend never delays another. Shared and isolated
services both heartbeat and watch set-up requests; only shared registrations run
on the environment key.

Every set-up project keeps a worker today. From OS-2302 on, the service stops
a worker after 15 minutes with no running or queued thread and starts it when a
thread arrives, learning about it through the environment-scoped subscription.
A set-up project is online whenever its environment is. The 128-worker limit
counts running workers.

## Deleting

Delete in settings asks the user to type `delete`, with the dialog pattern the
worktree revert uses. Under the field it shows the `convoy environment unenroll`
command, because only unenroll also cleans up the machine. For a managed
environment it adds `--env <name>`, read from the `<host>/<name>` hostname
`enroll --env` registers, and says to run it on the host. One mutation then deletes the environment key and the
worker keys sourced from it. Moments later, jobs soft-delete its profiles, end
their sessions and fail their streaming messages with "Environment deleted".
Files stay on the machine.

On the machine the claim subscription flips first, so a running turn stops
within seconds. The service's next environment heartbeat (within 30 seconds)
gets `unauthorized`, marks the enrollment deleted in the service, and halts that backend's shared
workers at once instead of leaving them pending until idle; halting closes
the worker's stdin, so it stops its runtime before exiting. Nothing retries
them, and the profiles' own keys are not used as a fallback. The TUI says the
environment was deleted and shows the enroll command. Enrolling again
creates a new environment, and the next register brings the profiles back.

`convoy environment unenroll` does the same delete from the machine. It calls
`removeByKey` with the environment's own key, then drops that backend's
enrollment from `~/.convoy/environment.json`. `--url` picks the backend when
the machine is enrolled on more than one, and `--env <name>` runs it inside a
managed container. A key already deleted from the web still drops the
enrollment, and a failed call keeps it so the command can be retried. When the
last enrollment goes and the service has no registered projects, it stops the
service too.

## Removing one project

Delete on a profile with `environmentId`, in the dropdown or in settings,
tells the service to stop the worker and drop the registration, and deletes
the project's worker key in isolated mode. Files stay. Deleting a plain
profile keeps today's behavior. Until then (OS-2303), an environment-minted
worker key never expires, so one left by a failed attempt, or by
`convoy project remove` on the machine, stays in API Keys until it is deleted
there or the environment goes.

## Losing access

When the owner loses access to a project, or the project is deleted, the
environment stops being offered there and no new threads start. A turn already
running finishes, and its output stays in the thread. The worker stops when it
is idle (OS-2302), and the setup is still there if access returns. Nothing
else is cleaned up.

Finishing the turn needs a fix outside this feature: `complete`, `fail` and
`releaseClaim` require `CLI_THREAD` on the project, so today the turn's output
is saved and the message sits in `streaming` until the watchdog fails it.
Those three calls drop to the owner-and-claim check the other run mutations
already use.

## Settings

Environments are a section of the user settings dialog, in the Agent setup
group after CLI profiles. Environments belong to a user, not an organization, so the section shows
the user's environments across all organizations.

A name cut short shows in full on hover. On a phone it wraps beside its status dot (OS-3381).
Each row shows the last five characters of its environment ID beside the name,
as the working-directory menu does for two machines of one name. Expand it for
the full ID and the local registration time. An isolated environment also says
"Agents can't open files from your other projects." A shared one says nothing
about its mode: it works as people expect their own computer to, and there is
nothing to decide there. Delete repeats the full ID and includes `--id` in the
unenroll command so the CLI refuses a different enrollment at the same URL.
This uses the existing CLI flag and needs no new command.

Each row also shows online or last seen, its
[load](cli-environment-load.md), how many projects are set up,
and how many setups failed, in red. The hostname shows only when it differs from
the name. A line above the list links to CLI profiles, where one project's profile is renamed or deleted. Rename, Worktree cleanup and Delete are in the row menu. Worktree cleanup is off on a user's own environment until they turn it on ([automatic cleanup](cli-worktrees.md#automatic-cleanup)); a row whose worktrees were too large to clean up says how many and how large. Add environment, above the
list or in the empty state, opens a dialog with
`npx @useconvoy/cli environment enroll --url <this backend>` for this machine
and the same with `--env <name>` for a managed environment.
Only the owner can list, rename or delete an environment. From OS-2298, the expanded row lists the projects
with a state, failed first, then waiting or setting up, then ready with its
folder. Projects not set up aren't listed: setup starts from the project's
dropdown, so the list would offer nothing to act on. With none set up, the row
says where to start. The availability setting joins the row with its control
in OS-2304. An offered project is one where the user is a member of its
organization and their project role has `CLI_THREAD`, across organizations.
The service's pending list applies the same rule on every read. Environment keys don't appear under API keys.

## Cost

New: one `environments` row per machine, one `setupRequests` row per unfinished
setup, one heartbeat mutation per environment per 30 seconds that writes only its
`environmentHeartbeats` row unless its presence or load level changed, and one subscription per environment on its pending requests
(and, from OS-2302, on new threads for its stopped projects). The dropdown's
machines not set up (`listOffered`, a subscription per open composer) is one
indexed read of the owner's environments, plus the caller's profiles and
requests in the project; it re-runs when one of those rows changes, which a
healthy heartbeat never does unless the [load level](cli-environment-load.md#cost) moves. The threads page, Quick thread and the task
composer's setup dialog read the same query while the project has no profile; Convex shares it with the
dropdown's. `enableManagedSetupByKey` runs once per Desktop launch and writes only
the first time. A managed pending request adds no read to the
service's subscription: the access check already loads its project's name. The popup's defaults are one read when it opens.
Register adds one indexed read of `environments` by key and, on an environment
key, one of `setupRequests`. Any other key adds a point read of the key and,
for an environment's worker key, a second `environments` read by its source. `listByProject` reads each distinct environment of
the caller's profiles once, so it also re-runs on an environment's rename,
online flip or load level change, all rare. The service's pending list checks `CLI_THREAD` once per
pending request. The service's request subscription also reads the
environment key, so it re-runs when the key's `lastUsedAt` is stamped, at most
once per `API_KEY_USAGE_MIN_INTERVAL_MS`. The expanded settings row reads the
user's project memberships, their projects and organizations, and the
environment's profiles and requests, only while it is open. Settings → Environments reads
each environment's live profiles to count set-up projects, and its failed
requests to count failures, only while the section is open; deleting reads its sessions and profiles once. The
no-subscription line in [shared environments](cli-shared-environments.md#cost)
predates this spec. After a re-enroll, each isolated project with a rejected worker key costs one
`createProjectKey` mutation; the heartbeat's key id adds no read. An isolated
clone costs one `mintByKey` action: a point read of the key and request, one
`CLI_THREAD` check, the project's active repository links (at most 100) with a
point read per link until one matches, and one GitHub call when it does.

## Delivery

1. OS-2297: enroll a machine and delete it from the web.
2. OS-2298: offered in every project; first use sets up a folder on a shared
   environment.
3. OS-2299: clone from a URL on a shared environment.
4. OS-2302: stop idle workers, start on demand.
5. OS-2303: remove a project's setup from the web.
6. OS-2300: isolated environments set up projects on first use (OS-2668),
   keep running after enrolling again (OS-2669), and clone from the web,
   private GitHub repositories included (OS-2675).
7. OS-2304: restrict to selected projects.

OS-2301 (a GitHub token for git inside isolated environments after setup) is
cancelled; OS-2675 mints one for the setup clone only. The
`complete`-after-access-loss fix is its own bug task and lands before slice 2.
