# Team environments

OS-2648. A team environment is an isolated machine that an organization owns,
so the team's agents can run when a member's laptop is offline. An org admin
adds it in Organization settings, allows projects to use it, and enrolls the
machine with a one-time command. A project admin connects it once, and each
member gets a private workspace on it, called a **Space**, the first time they
use it in that project. Terms: [CONTEXT.md](../../CONTEXT.md).

It builds on [user environments](cli-user-environments.md): the same
`environments` table, environment key, heartbeat, offline sweep, unenroll and
the rename and removal dialogs. What differs is the owner (an organization, not
a person), who manages it (owners and admins), and how the machine gets its
key (a token, not the browser).

Plan: the Description artifact on OS-2648.

## Identities

A team environment keeps four things apart from the start:

| What | Who it is | Authority |
|---|---|---|
| The machine | The environment, through its environment key | Heartbeat, unenroll, and run its pending setups, minting each member's worker key. It never runs as a person |
| The enrolling admin | Whoever added the environment (`createdBy`) | None after enrollment. Recorded for display and audit only |
| A member run | The member who started the thread, in their Space | That member's own permissions |
| A project run | The project's service account ([below](#the-projects-service-account)) | Only the grants of the Automation that started it |

The environment key belongs to the machine. Unlike a user environment's key it
has no human owner (`apiKeys.userId` is absent), so it resolves to no user
anywhere a key is accepted: queries and mutations that take a key, the HTTP
API and MCP all reject it. It survives the enrolling admin leaving the
organization. It authorizes only calls that resolve key → environment:
`cli/environments.heartbeatByKey` and `removeByKey`, and the set-up calls in
[Spaces](#spaces), where it mints one worker key per member and project. That
key belongs to the member. The machine key is never a credential an agent
holds. It mints the project's service account's key the same way
([below](#the-projects-service-account)).

The trigger (the person who pressed Send, or the automation that fired) is
recorded separately from the execution identity. A missing member never falls
back to the admin, the machine, or the service account.

## Model

```
environments   scope: "user"  userId, availability          (unchanged)
               scope: "team"  organizationId, projectIds, createdBy,
                              connectedProjectIds (optional; OS-2685),
                              teamKeyRuntimes (optional; OS-2690)
               both: name, hostname, mode, apiKeyId (team: absent until enrolled),
                     isOnline, lastSeenAt, serviceInstanceId, createdAt, soft delete
               index by_organizationId_and_isDeleted
apiKeys        userId optional: absent on a team environment's key
cliLoginRequests  purpose gains "team-environment"; userCode optional (a team
               token has none); indexes by_purpose_and_expiresAt (the /start cap),
               by_purpose_and_environmentId (a team environment's token)
setupRequests  index by_environmentId_and_projectId gains userId: one request
               per environment, project and member (OS-2685); a team request's
               source is "clone" with no cloneUrl: the project's linked
               repositories (OS-2687)
```

`projectIds` lists the projects allowed to use the environment. Empty allows
every project of the organization, including ones added later: the same
convention as an API key's project scope (OS-2690). Edit projects
([below](#edit-projects)) changes them after creation. Nothing empties a
selection by removing its last project, since that would allow all: an empty
pick is refused, and a deleted project's id stays in the list. Allowing a project makes the environment
connectable there, and nothing else. `allowsProject` compares the project's
organization itself, so an empty list never reaches another organization's
project.

`teamKeyRuntimes` lists the runtimes the machine has a team default key for
([model credential](#model-credential)). It is absent until the machine
reports.

A team environment's `mode` is always `isolated`. An organization has at most
100 live team environments; Add refuses the 101st with "An organization can
have at most 100 team environments. Delete one first."

## Organization settings → Environments

A section of Organization settings, shown only with the **Team environments**
developer setting on (Profile settings → Developer, off by default). The
setting stays until the launch review (OS-2930). OS-2689 removed it and OS-3382
put it back.

The setting hides this section and
[Project settings → Environments](#connecting-a-project) in one browser. It is
not access control: the role checks below apply either way, and this section's
address opens without it. The project section's address shows General instead.
Members don't need the setting. A connected environment is in their composer
and runs their threads with it off, and Profile settings → Environments
doesn't change. Messages that name these pages keep their text, because the
server can't know what a browser hides.

Owners and admins manage environments (`OrgPermission.ENVIRONMENTS_MANAGE`).
Any other member sees "Only organization owners and admins can manage
environments." and no list; the section reads nothing for them beyond their
role.

Both settings pages use the Agents list layout without categories. **Search
environments** filters names locally, ignoring case and outer spaces. **Add
environment** sits on the right for organization owners and admins. One border
surrounds the rows, with a divider between them. A search with no matches keeps
the search field. With no environments, the Connections-style **No environments**
panel replaces the toolbar and list and offers Add to the same roles.

Each row shows the name, the hostname when it differs, Online or "Last seen
…", and who added it. The row counts project connections separately
from member setups. A fixed selection reads "1 of 2 projects connected".
An open list reads "All projects · 5 connected" because the row only loads
connected projects in that case. **Edit projects** shows the full list.
Once the machine reports its team keys, a short key button opens the runtime
list or the command to set a default. A workspace's own `--profile`
assignment can differ. A row whose machine has not
connected yet (no heartbeat accepted) reads "Waiting for the machine" and
offers **New command** in its menu. Rename and **Deregister** are in the menu for every
row and reuse the user environment dialogs. The title and button say Deregister.
The dialog asks the admin to type `deregister` and,
once a machine has connected, shows the `convoy environment unenroll --id
<environmentId>` command (with `--env <name>` for a managed environment), as in
[user environments](cli-user-environments.md#deleting). `--id` makes unenroll
refuse when the machine's enrollment on that backend is another environment:
"This machine's enrollment on &lt;url&gt; is environment &lt;id&gt;, not
&lt;id&gt;. Nothing was removed." A row no machine has connected with shows no
command. The dialog follows the live row and closes if it goes.
Deregistering works the same way: the key goes, sessions end, running turns fail
with "Environment deleted", unused enrollment tokens stop working, and the
machine's next heartbeat reports the environment deleted. Files stay.

### Missing server setting

OS-3376. While the backend has no `THREAD_CONTEXT_SECRET`, agents on a team
environment can't use git with GitHub or call Convoy. The section then shows a
warning above the list, or above **No environments**:

> Agents on team environments can't use GitHub or Convoy yet. Whoever runs this
> Convoy server needs to set `THREAD_CONTEXT_SECRET`. Setup guide

**Setup guide** opens `/docs/cli/team-environments#server-settings` on the docs
site. The warning can't be dismissed and goes away once the setting is there.

`cli/environments.hasThreadContextSecret` answers yes or no, never the value,
and refuses anyone without `OrgPermission.ENVIRONMENTS_MANAGE`. It is a query of
its own because `listTeam` returns a plain array: an empty one can't carry the
answer, and a new shape would break tabs left open during a deploy.

`GITHUB_APP_BOT_USER_ID` gets no warning. It is optional and only changes who a
commit names as its author. There is no CLI command either, because this is a
hint on an admin page.

### Add environment

**Add environment** opens a form:

- Name, required, up to 100 characters.
- **Project access** offers **All projects** including future ones, or up to
  100 active projects. If there is only one active project, it starts enabled.
  Opening the form from Project settings enables that project by default.
  The admin can turn either default off. All projects works even with no active projects.
  Past 100 picks the form disables Add and says "Pick at most 100 projects,
  or allow all projects." The dialog scrolls on short screens.
  `createTeam` takes `projects: "all" | Id[]` and refuses an empty
  selection, a project of another organization, an archived or deleted one
  ("Pick active projects in this organization."), and more than 100 ("Pick at
  most 100 projects, or allow all projects."). Duplicates count once. Each
  project's admin connects it on their own; nothing runs on the machine until
  a member uses it.
- What the admin should know before enrolling a machine:
  - Root on the machine can read every workspace on its disk.
  - The network is not isolated: runs can reach services on the machine's
    network that need no login, and a cloud provider's metadata endpoint.
  - Hooks and config an agent writes stay in that workspace and can affect
    later runs there.
  - On a Linux host with systemd and cgroup v2, all workspaces share one
    [memory cap](cli-project-isolation.md#memory-cap-cli-02660-os-2679).

Submitting creates the environment, then shows the command:

```
npx @useconvoy/cli environment enroll --url <backend> --token <token>
```

with a line saying a managed Docker environment runs it on the host with
`--env <name>` added. The token works once and expires after one hour. The
environment row exists from submit, so an expired or lost token costs a **New
command**, not a new environment. An environment has at most one live token:
New command replaces it. It works until the machine's first accepted
heartbeat, and also revokes a key a machine received but never connected
with (a dropped response, a failed save), so a lost key costs a command too. A
first heartbeat and a New command in the same instant conflict, and Convex
runs one after the other: either the machine is online and New command is
refused ("This environment's machine has already connected. To move it to
another machine, delete it and add it again."), or the key is gone and the
machine's heartbeat reports the environment deleted.

Team tokens do not count against the 500-request cap on browser logins
(`/api/cli/login/start`), so one organization's tokens never block another
tenant's `convoy login`.

### Edit projects

OS-2691. **Edit projects**, in the row's menu, opens the Add form's project
picker for an environment that exists. `cli/environments.setProjects` takes the
same `projects: "all" | Id[]` and the same people as Rename: organization
owners and admins. It refuses what Add refuses, with one exception: an archived
project that is already listed or connected shows as "Archived" and may stay.
Under all projects none is listed, so only a connected one may.

The machine name wraps below the Edit projects title. Save stays disabled
until the admin changes the access mode or the set of projects and the
selection is valid. Turning off a connected project replaces its status,
including "Archived", with "Disconnects on save" beside the switch. Screen
readers announce the warning as the switch's description.

Both forms show the enabled count beside **Project access**. Its info button
explains who connects a project and when the machine runs. A separate **All
projects** switch turns every project switch on and disables it. Turning it
off restores the draft picks. Each row shows a folder, the name, any
"Archived" or "Connected" state and a switch. Only projects that share a
name show their aliases. Rows stay on one line at every width. Long names
end in an ellipsis, leaving the status and switch in place. Hover or tap a
shortened name to read it in full. The switch keeps the full project name.

With eight or more available projects, search matches names and aliases
regardless of case. Filtering leaves the selection and count intact. Tab
reaches each enabled switch. Arrow keys move between search and the available
switches. Search never submits the form. This local filter needs no CLI command.

- Adding a project gives its admin permission to connect it. The Connected
  label appears once the admin does so.
- A connected project left out is
  [disconnected](#disconnecting-a-project). The dialog asks first, naming the
  projects and how many running threads will fail. Canceling returns focus to
  Save. It saves the pick it asked
  about, and sends those projects as `disconnect`. When the save would drop
  another connection, made since the form loaded, the server refuses it and
  the admin checks the list again. The prompt closes when a project it names is
  disconnected meanwhile, so a reconnected one is counted and asked about again.
- Switching to all projects disconnects nothing. Switching back to a selection
  restores the draft. If the environment already allowed all projects when
  the form opened, the draft starts with the connected projects enabled.

Two admins editing at once: the last save wins, except that it never drops a
connection its admin wasn't asked about.

### Creating has no CLI command

Rule 19 asks for a `convoy` command for every action. Creating a team
environment is web first by the plan's decision: the admin needs the project
list and the risks above in front of them, and the command that comes out has
to run on a different machine anyway. Edit projects needs the same list, and a
confirmation of the threads it fails. Rename and Deregister are web actions as for
user environments; `convoy environment unenroll` deletes from the machine.

## Enrolling the machine

`convoy environment enroll --token <token> [--url <url>] [--env <name>]`
exchanges the token for the environment key with no browser step, saves the
enrollment in `~/.convoy/environment.json` as `enroll` does, and starts the
service. With `--env <name>` it runs on the host for a managed Docker
environment and hands the key to the container as `enroll --env` does; the
container needs CLI 0.262.3 or newer, whose enrollment record keeps the scope
below (an older container's strict schema refuses it) and whose launcher
clones the project's repositories.

The saved enrollment carries `scope: "team"`. With it the service runs no
registration on the team key itself and renews no worker key from it. It
starts only the member workspaces that key minted, so projects left over from
an earlier user enrollment stay stopped, and `enroll` prints no worker-key
renewal line.
A missing scope means a user environment, as before.

`--token` is taken as given, even empty: a token that is not
`<challengeId>.<verifier>` is refused before any browser, Docker or backend
call, so a failed script input never falls back to personal enrollment. Before
calling the backend the command also refuses:

| Case | Message |
|---|---|
| Shared mode (the machine, or the managed environment) | "Team environments need an isolated machine. On Linux, run the isolation installer (install.py); on a Mac, use a managed Docker environment (--env &lt;name&gt;)." |
| A running local service older than team records (no `team-enrollment-v1` capability), which would drop every enrollment on reading `scope` | "The running Convoy service (CLI &lt;version&gt;) can't read team environments. Stop it with convoy service stop, then run this command again." |
| Already enrolled on this backend as a user environment | "This machine is already a user environment. Remove it first: convoy environment unenroll" (with `--env <name>` for a managed environment) |
| Already enrolled on 16 backends | "This machine is enrolled on 16 backends, the most it can hold. Unenroll one first: convoy environment unenroll --url &lt;url&gt;" |

All of these run before the token is spent, because the backend uses it up
whether or not the machine then saves the key. A team enrollment already on
this backend is decided when saving: the same environment's new key replaces
it (New command revoked the old one, so this is how a machine that saved a key
but never connected recovers), and another environment's is kept, with "This
machine is already enrolled as team environment &lt;name&gt;." The save
re-checks the record it replaces, inside a managed container too, so an
enrollment saved while the token was in flight is never overwritten. Plain
`enroll` (and the TUI's Enroll) refuses a backend whose enrollment is a team
one, before the browser opens, with the same message.

The environment's name is the admin's, and the operator's terminal prints it,
so the CLI strips control and bidirectional characters from it before saving
or printing.

The token is `<challengeId>.<verifier>`. The command posts both to the existing
`/api/cli/login/poll` route, with `purpose: "team-environment"` and the
machine's `mode` and `hostname`. The backend stores only the verifier's
SHA-256, as for browser login, and the request row is created already
approved, so no device code or approve page is involved. A poll whose
`purpose` does not match the request's answers `not_found` and changes
nothing, so a personal browser approval passed off as a team token never
installs a personal key. The poll, for a `team-environment` request:

- refuses `mode` other than `isolated` with the shared-mode message above,
  without using the token;
- answers `not_found` for a wrong verifier, a deleted environment, one that
  already has a key, a token replaced by New command, or one whose issuing
  admin can no longer manage environments; and `expired` after the hour, until
  the janitor deletes the row a minute later, when it is `not_found` too;
- otherwise mints the environment key (kind `environment`, no owner, no
  expiry, named `Environment (<name>)`), stores it and the hostname on the
  environment, deletes the request, and answers `approved` with
  `scope: "team"`, the key, the environment's id and name. The answer carries
  no email. The CLI installs only an answer with that scope.

The command prints "Environment <name> enrolled. The service is running; find
it in Organization settings → Environments." Expired: "This enrollment command
expired. Show a new one in Organization settings → Environments." Not found:
"This enrollment command expired, was already used, or no longer works: its
environment was deleted or the admin who added it can no longer manage
environments. Show a new one in Organization settings → Environments."

The shared-mode check on the backend trusts what the CLI reports; it stops an
outdated or mistaken CLI, not a hostile one. The machine's isolation is what
the launcher enforces.

`convoy environment unenroll` works as for a user environment. The service
heartbeats and watches set-up requests on the team key as it does on a user
environment's key. On a team key those are the members' first uses.

`unenroll` removes only the record it deleted on the backend: one another
`enroll` saved meanwhile stays, and the service stops only when the file ends
with no enrollment.

### Known limits

- Two enrollment writes on one machine at once can lose one, as the file's
  writer already notes. For a team environment that needs a stalled exchange
  on the same machine while an admin issues New command; if the stale key is
  the one saved, the row shows "Waiting for the machine" and New command
  recovers it, or Deregister and Add once a newer key has connected.
- Backend URLs compare as normalized strings (trimmed, no trailing slash), as
  for user environments. `https://a.convex.cloud:443` and
  `https://a.convex.cloud` count as two backends. The web always prints the
  backend's own URL, so this needs a hand-typed spelling.

## Connecting a project

OS-2685. Project settings → Environments lists the organization's team
environments that allow this project, by name or as all projects. It is shown
only with the **Team environments** developer setting on
([above](#organization-settings--environments)). Each row shows the name,
Online or "Last seen …" or "Waiting for the machine", and Connect or
Connected. Only a role with
`ProjectPermission.ENVIRONMENTS_MANAGE` (project admins) sees the section;
`listForProject` and `connectProject` refuse anyone else with "Only project
admins can connect environments." **Add environment** opens the same form as
in Organization settings with this project selected. With none allowed, the
panel also links organization owners and admins to Organization settings →
Environments. Other project admins see who to ask for access.

Connect adds the project to `connectedProjectIds`, and that is all it does: no
request, folder, profile or worker exists until a member's first use. It
refuses an environment of another organization (not found) and one that does
not allow the project: "This environment isn't allowed in this project. An
organization admin allows projects in Organization settings → Environments."
Connecting twice changes nothing. Below the list, a line says each project on
a machine gets its own workspaces but network access isn't isolated. An environment whose machine has not
enrolled can be connected; members see it once it has a key. Only org admins
rename or delete the environment.

### Disconnecting a project

OS-2691. A connected row's menu has **Disconnect**, for the people who may
connect it. It always asks for confirmation, because it removes every member's
workspace. How many running threads will fail comes first, on its own line,
when there are any. The
count (`countRunningThreads`) is read once, when the admin asks. It includes a
turn whose worker went offline and leaves out one that waits for its user's
answer, since that one ends without failing. The prompt closes with the
connection it is about, and focus returns to the row's control: Connect after a
disconnect, the row menu after a cancel or a connect.

Organization settings and Project settings share the prompt, `DisconnectDialog`,
so the organization folder's `index.ts` has four exports, one over rule 15.

`disconnectProjects` in `cli/lib/profiles/lifecycle.ts` ends access in one
transaction: the connection, the keys and the setup requests. It reads no
profile, thread or Guide, since a busy machine's would pass a transaction's
limits, and the rollback would leave the keys working. Jobs do the rest moments
later. `endEnvironmentProfiles` ends the profiles five at a time, only those
from before the disconnect, and each one's running turns and unfinished Guides
fail in jobs of its own. Someone who connects again and picks the environment
before those jobs finish gets the old profile, which then goes, and picks it
again. Deregister works the same way through `endSpaces`. Remove ends its one
profile at once and leaves the turns to the same jobs. It is [Remove](#inspecting-and-removing-spaces) for every Space of
the project on that environment, plus the connection:

- The project leaves `connectedProjectIds`, so members are no longer offered
  the environment and no setup, claim or registration passes for it.
- Every worker key for the project goes, including one minted for a setup that
  never finished, with the profiles and setup requests.
- The workers' next call is refused, and they stop. Running threads fail with
  "Environment deleted", the text Deregister uses.
- The project's own Space goes too: events queued for it are skipped with
  `workspace`, one already on its way to a run included, and Guides still being
  written fail, also one no worker had started or one waiting for an answer. Run as Project
  Automations skip until a save or **Retry** finds a connected environment.
- Other projects on the machine keep working.

Four things disconnect a project: Disconnect, Edit projects leaving it out,
archiving it, and deleting it. Archive and delete schedule one
`disconnectGoneProject` per connected environment, so a failure on one leaves
the others disconnected. Unarchiving reconnects nothing, even right away, as it
resumes no Automation. A project admin may connect an archived project again.

The machine keeps what it keeps after Remove: each member's files, registration
and launcher identity, so disconnecting frees no slot on a full machine.
Connecting again sets nothing up. Each member's next first use checks their
access, then gets the profile key their Space had, so only they get that folder
back. Threads queued on a removed Space stay queued, as after Remove.

## Spaces

A member with `CLI_THREAD` in a connected project sees the environment once,
under **Team machines** in the composer's working-directory menu
(`cli/setupRequests.listOffered`), with "Set up" at the right edge. The same
spot says "Setting up…", "Waiting" or "Setup failed" once setup starts. Every
starter built on the working-directory selector gets it: the composer, quick
thread, a task's composer, workflow runs, and the Generate guide and Run checks
dialogs. Those two buttons open while no profile is online if an online team
environment is offered. They read `listOffered` only in that case. Agent
auto-submit and MCP `list_cli_profiles` read profiles, so they see the Space
after the member's first use; it is an ordinary profile from then on. Starting
a Space from those two is OS-3033. A
viewer, a stranger and a member of another project never see it.

On first use, click the row or press Enter to start setup immediately.
The picker closes without asking for confirmation or a folder. The composer
sends `cli/setupRequests.createTeam` with the environment and project.
The backend picks the profile key:
the project alias lowercased and eight hex characters of the SHA-256 of the
member's id, like `os-1a2b3c4d`. It is the same on every setup of that member
and project, so a setup after the environment is deleted and added again on
the same machine reuses that member's old folder and registration, and it is
never another member's. A key already taken on the environment falls back to
the org slug in front, then a number. Taken includes any removed Space of
another member or project on the environment, however old, since the machine
keeps its registration: a project that takes another's old alias gets a
fallback key, and the removed Space's own member and project get the key back
(OS-2690). Each candidate key is checked by index
(`by_environment_profileKey_isDeleted_project_and_user`), so the removal
history is never read whole. Concurrent first uses by one member, and Retry, land
on the same request: Convex serializes the transactions, and `createTeam`
returns the existing request (a failed one goes back to pending). The row
stays on one line. Once set up, a Space's row and the composer's button name its
repository, not the Space's folder, which is named by the profile key: "ml-models
· GPU trainer". The tooltip keeps the whole path. A Space with several
repositories has no "All N repositories" row, since a thread there runs in a
worktree of one repository. Until the member picks one, the button says "Choose
a repository" ([rules](cli-thread-drafts.md#default-working-directory)).

If a request exists, selecting the row closes the picker and opens a dialog
or a bottom drawer on phones. It shows “Preparing your workspace…” or
“Waiting for {environment}” and **Cancel**. On failure it shows **Setup failed**,
the error if available, **Retry** and **Discard**. Escape returns focus to the
folder button without changing the request. The dialog follows the request
and closes when it disappears.
When the profile registers, the composer selects it, as for a user environment.

The machine's service sees the request through `listPendingByKey`, which on a
team key adds `executionIdentity: { kind: "member", userId }` and drops a
request whose member lost `CLI_THREAD` or whose project is no longer
connected. The same typed identity is in the mint's answer, the worker's
frame and the registration (`project_isolation.execution_identity`), and an
unknown `kind` fails to parse, so OS-2922's service account adds a kind
instead of changing the contract. The local enrollment's scope decides, never
the request's shape: a personal enrollment refuses a request with an identity
("This request is for a team workspace, but this machine is a personal
environment on this backend. Nothing was set up."), and a team enrollment one
without, before anything is minted or bound. The service then:

1. Calls `cli/setupRequests.createWorkerKeyByKey` with the machine key and the
   request id. The backend checks the same rules and mints a worker key owned
   by the member, scoped to that one project, sourced from the machine key,
   with no expiry, and records it on the request as `workerKeyId`. A retry
   deletes the key the request holds first, so a member has one. The answer
   names the organization, project and execution identity; the service refuses
   a key for anyone else. `isApiKeyValid` accepts a worker whose source is an
   ownerless environment key.
2. Computes the sandbox identity from deployment, organization, project and
   execution identity, and copies the team's default keys onto it (below).
3. Runs `project add` in isolated mode on the member's worker key, into
   `<profileKey>` under the launcher's workspace root. The launcher gives that
   identity its own UID, private HOME and folder, and clones the project's
   repositories into it ([below](#cloning-the-projects-repositories)). The registration saves
   the execution identity and the machine key's id as `environment_key_id`.
   The service starts it only while that team enrollment is accepted and its
   key is the one that minted it, and never renews its key from a personal
   enrollment.
4. The worker registers on the member's key. Register finds the environment
   through the key's source, stamps it on the profile and session, and deletes
   that member's request. The profile is the member's: `listByProject` shows
   it to them alone.

Register guards the profile both ways. On a team worker key it takes the
member's existing profile on that environment, or a new one only for the
pending request whose `workerKeyId` is this key and whose profile key matches;
it also needs `CLI_THREAD` and a connected project. Any other key is refused
a profile on a team environment, and a team worker key a profile on another
machine: "This profile key belongs to a workspace on another environment. Use
another profile key." Cancel, Discard and a setup that failed before it
registered on the machine delete the request's worker key, so a late worker
can't register on it. A setup whose worker [can't
start](cli-user-environments.md#a-worker-that-cant-start) fails too, but keeps
its key until Retry replaces it: a worker that comes up late registers and the
Space is ready.

### The worker key

The member's worker key sits in the machine's `config.toml` and in the worker
process, where the machine's operator can read it. So it acts only through
the agent bridge. `getAuthenticatedAccess` refuses a worker whose source is a
team environment's key unless the call passes `{ bridge: true }`, and so do
`validateByKey` (the HTTP API and MCP) unless the agent routes ask, and
`getAuthenticatedApiKey`. Its agent uses a credential of its own, below. The bridge's own functions (register, heartbeat,
claims, runs, messages, worktrees, interaction requests, `currentScope`,
`listAccessible`, `listByProject`) pass it, and bind the key: it acts only
through sessions it registered (`session.apiKeyId`), and reaches only profiles
of its own member on its own environment, so `listByProject` returns the Space
alone and the member's laptop threads, messages and sessions, and a teammate's
shared threads on the same machine, are out of its reach. HTTP disconnect
takes only a session the key registered, and a reconnect by instance ID keeps
its owner (read from the profile on a legacy row) and, for a Space's session,
its key and profile: neither side takes the other's session ("This instance ID
belongs to another CLI session."). `register` and HTTP disconnect re-read the
key in their own transaction, so a key revoked after the HTTP check registers
and disconnects nothing. Draft attachment uploads serve `convoy threads`, not the
worker, so a worker key gets none. Anything
else answers as for no key; the agent's calls go through its own credential
([below](#agent-access-to-convoy)).

Two members in one project get two identities, so two UIDs, HOMEs, folders,
profiles and keys. A member in two projects gets two Spaces. Nobody can read
another member's files through Convoy, start a thread on their profile, or
claim their threads: threads, claims and workspace calls check the profile's
owner as for any profile, and admin status gives no transcript access.

### Inspecting and removing Spaces

OS-2871. **Workspaces** opens the list of members' Spaces on a team
environment: from the environment's menu in Organization settings (every
allowed project, for owners and admins), and beside **Connected** in Project
settings (that project only, for its project admins). It shows once the
machine has enrolled. `cli/environments.listSpaces` and `removeSpace` refuse
anyone else with "Only organization admins, and project admins in their
project, can manage members' workspaces.", and a stranger gets "Environment
not found".

The dialog goes straight from its title to one bordered list with dividers.
Each row shows the member's name above their email and, in Organization
settings, the project with its alias, since names can repeat ("Web (WEB)"). The status and trash button sit beside them. Confirming
expands the full name and email if either was cut short. Screen readers announce
the email and, in Organization settings, the project for both the row and the
confirmation button. A member with no account
left reads "Former member" and the end of their id. The states are Online,
"Last connected …", Offline (never connected),
"Setting up", "Waiting for the machine" (pending while it is offline) or
"Setup failed", which opens the full error when available. A Space with worktrees
[cleanup](cli-worktrees.md#automatic-cleanup) kept because their changes are
over 5 MB shows a skipped count. Its popover gives the total size, the per-worktree
limit and how to allow cleanup, without paths. The error is the machine's
setup report, written before the member's agent ever runs there; it may name
the workspace folder. The list has no folder, profile key, thread or
transcript field, and no admin role reaches them. A pending request whose
member lost access still reads "Setting up": telling it apart would cost an
access read per row. The project's own Space, which its Run as Project
automations use (`isProjectAccount`), reads "Project automations". An open
dialog follows the live row, and closes when the environment goes.

The trash button has the tooltip and accessible name **Remove workspace**.
It stays in place, disabled, while the row shows **Cancel** and a red trash
button with the tooltip **Confirm removal**. One sentence explains that runs stop
or pending setup is canceled and files stay on the machine. For the project's
Space it explains that runs stop and automations skip until the workspace is
set up again. Cancel or Escape returns focus to the row's trash button.
Closing the dialog returns focus to the environment's menu button.
After removal, a toast names the member. To remove a workspace, Convoy:

- deletes the member's worker keys for that project on the machine, their
  profile on it and their setup request, so a key minted for an unfinished
  setup goes too;
- fails their running turns with "Workspace removed by an admin" and ends
  their sessions, offline ones too, with the same reason. The worker's next heartbeat is refused and it exits; the service's
  retries fail to register on the deleted key, so it stays stopped;
- leaves other members' Spaces, sessions and turns alone.

The member's old worker key, and their agent's `sk_agent_` credential, fail
from then on. Threads queued on the removed profile stay there: no worker
claims them, and a new Space is a new profile. The member sees them waiting,
as after deleting a profile of their own. The files stay on the machine under
the member's own UID, out of other members' reach.

The machine keeps the rest: the registration in `config.toml` with its dead
key, a worker the service shows as failed, the team key bindings, and the
launcher identity, which still counts toward the 128-workspace limit. Remove
in the web doesn't free a slot on a full machine; an admin removes the
registration on the machine for that.

A member who may still run threads gets the environment back in the
composer's not-set-up group. Selecting it sets the Space up again with the
profile key their removed Space had on that machine, fallback included, so the
machine reuses the folder and registration. Until then no other team machine
still enrolled takes that key for the member, so a first use elsewhere gets the
next one; a deleted environment's keys are free again, so Deregister and Add on the
same machine gets the default key back. The
backend reads the member's 20 most recently created deleted profiles in the
project for this; a removed Space older than those is forgotten, and its
machine gets the default key as on a first use. Setup
checks access as a first use does, so a member removed from the project or
organization can't set one up or register, even on a key minted before.

Removing a member from a project removes each of their Spaces in it, on every
team environment, the same way: worker key, profile and setup request go,
running turns fail with "Workspace removed by an admin", and the worker's next
heartbeat is refused. Removing them from the organization, or their leaving
it, does that for every project in it. Files stay on the machine. The
membership mutation schedules `cli/environments.removeMemberSpaces` at once,
one job for each of the organization's projects where the member has a
profile or setup request on one of its team environments, which runs Remove's own code. A member who may run
threads there again when it runs (added back with a role that has
`CLI_THREAD`) keeps their Space. An org role alone gives no project access, so
it keeps none.

Removing has no CLI command, like Rename and Deregister: it is an admin step in
settings, next to the list it acts on.

### Running threads

A thread runs only on its starter's profile, so only the starter's worker
claims it. `claimThread`, and every claimed-session call through
`requireThreadClaimedBySession` (run start, workspace reads and writes), also
require the team environment to be live, allowed and connected in the project
("This environment isn't connected to this project."). That is one point read
of the environment, for an environment's session only. `complete`, `fail` and
`releaseClaim` skip it, but disconnecting ends the session and fails the turn
first, so nothing is left to finish. They don't check `CLI_THREAD` either, as
on any environment: a member who loses it mid-turn starts no new thread, but
the turn runs to its end on the organization's key and keeps its result
([Losing access](cli-user-environments.md#losing-access)). Only the starter stops a run or answers its questions and
permission prompts; setup-script approvals and reported pull requests use the
member's key, so they are the starter's. Deleting a Space deletes the machine's
worker keys for that member and project, and so does minting a new one, so a
Space has at most one live key. A machine holds at most 128 worker keys and
128 setup requests, the service's workspace limit, so these scans and the
machine's pending list always read them all; the 129th mint or request fails
with "This environment runs at most 128 workspaces, and it is full. An
organization admin frees one, then retry." Requests of members who lost access
stay until they cancel or the environment is deleted. Deleting the environment fails a
running turn with "Environment deleted", soft-deletes every Space's profile and
deletes the machine key and every member's worker key.

No setting limits how many threads a project runs at once. Each Space's worker
runs at most 10 by default and knows only its own, so ten members can start 100.
On a Linux host with systemd and cgroup v2, the [memory
cap](cli-project-isolation.md#memory-cap-cli-02660-os-2679) is the one limit
they share. Members see how busy the machine is ([environment
load](cli-environment-load.md)). The plan is to queue on that instead of a fixed
number (OS-3290); the number is v2 (OS-3318).

### Agents a Space offers

A Space's worker runs only the agents the launcher found installed as root, and
only the ones the launcher supports. Copilot isn't one: no organization key
exists for it. The worker reports that list when it connects, and it can't
change until the worker restarts. Three places use it (OS-3362):

- The composer. It greys out other agents and their favorites, and a draft
  naming one resolves to an agent the Space offers
  ([drafts](cli-thread-drafts.md#new-thread-resolution-rules)).
- Creating a thread, from anywhere. While the Space is online and has reported
  its list, another agent is refused: "Copilot isn't available on this team
  environment. Pick an agent it offers: Claude Code, Codex." An offline Space, or
  one with no list, accepts the thread, which waits for it to connect. Personal
  machines aren't checked, since an agent installed after connecting runs there.
- The worker, for a thread that waited. The run fails and lists the agents this
  Space runs ([messages](cli-project-isolation.md#runtime-detection-and-login-cli-01100-os-2166-os-2160)).

### Cloning the project's repositories

OS-2687. `createTeam` stores the request with source `clone` and no URL,
meaning every repository the project's GitHub integration links. An older CLI
refuses that shape ("Update the CLI on the environment") instead of setting up
an empty folder; a request stored as `empty` before this slice clones too. The
service calls `integrations/github/cloneTokens.mintTeamByKey` with the machine
key and the request. It checks what `createWorkerKeyByKey` checks and answers,
for each linked github.com repository, its HTTPS URL, a folder and a token for
that repository alone: contents and metadata read only, valid one hour. Any
other caller gets null, and the setup fails with "This setup no longer runs on
this environment."

- One linked repository is cloned into the Space's folder itself.
- Several are each cloned into a subfolder named after the repository, so
  [multi-repo detection](cli-multi-repo-projects.md) makes the Space a
  multi-repo project, with the repo picker and a worktree per repo. A name
  another repository already took (case aside), one the launcher refuses (a
  leading `.` or `-`, over 100 characters) or one detection skips
  (`node_modules`, `*-worktrees`) gets `<owner>-<name>`, else `repo-<id>`,
  else `repo-<id>-2`, `-3` and so on (`integrations/github/lib/naming.ts`).
- None: the folder stays empty, as in slice 2.

The service passes them to the launcher's `repositories` field
([project isolation](cli-project-isolation.md)), which needs the
`clone-repositories-v1` capability. A launcher without it fails the setup with
the existing message: rerun `install.py`, or `convoy environment update` for a
managed Docker environment. A failed clone of any repository removes them all,
and Retry starts over. GitHub refusing a token names the repository. A Space
set up again after **Remove** keeps the clones it has. The tokens are minted
together before the first clone and last an hour, so the launcher starts no
clone after 50 minutes ("Cloning the project's repositories took longer than
50 minutes…"); each clone may take 300 s. The launcher holds its registry lock
for the whole add, as for one clone: meanwhile other launcher requests on the
machine (another member's connect, `convoy service status`) wait 10 s and fail
with "Project registry is busy", and the service runs the next member's setup
after this one. Nothing is cloned when the project admin connects the
environment, only on a member's first use.

### Git in a Space

The worker of a Space sets git's environment for itself, every runtime it
starts, workflow Bash steps and worktree setup scripts, and writes no git
config file:

```
GIT_TERMINAL_PROMPT=0
GIT_CONFIG_COUNT=3
credential.https://github.com.helper = ""         # drops every helper a config file names
credential.https://github.com.helper = "!'<the worker's convoy>' git-credential"
credential.https://github.com.useHttpPath = true  # git names the repository
```

The entries go after any `GIT_CONFIG_*` the worker already had. Command and
environment config come after every config file, so a helper a run planted in
`~/.gitconfig`, `store` included, is never asked for github.com and never
receives a token. Other hosts keep the helpers and logins the Space has. Every
runtime's child environment starts from the worker's. A Codex config that
sets `shell_environment_policy` to drop `GIT_CONFIG_KEY_*` but keep the count
breaks git in that Codex run.

This guards against config files only. The helper's path is a shim in the
worker's temporary folder, which the Space's own user can write to while the
worker runs, as it can its HOME. A run that rewrites it gains nothing: the
backend decides what a token may do from the run's credential and thread, and
the agent can ask for the same token anyway.

`convoy git-credential get` (hidden) reads git's request. For
`https://github.com/<owner>/<name>` it calls
`integrations/github/credentials.mintForRun` with the agent's credential
(`sk_agent_` and the run's context) and prints `username=x-access-token`, the
token and `password_expiry_utc`. The backend answers only while that turn
runs, for a member with `CLI_THREAD` and a repository the thread's project
links, with a token for that repository alone, valid one hour. It can push
only as [pushing from a Space](#pushing-from-a-space) says; otherwise it is
read only. The
worker key, personal keys and an ended turn get nothing, and the helper prints
why on stderr as an `error:` line; git then fails without prompting, and the
worker reports that line, not git's prompt failure, when its own fetch fails. `store` and `erase` do
nothing: the token is never written to disk. Git asks again on every command,
so a long run can fetch and pull for as long as it runs.

The worker's own `git fetch` when it creates a worktree uses the same helper,
with the run's context, which exists by then; so do workflow Bash steps. A
worktree setup script gets `CONVOY_THREAD_CONTEXT` like a runtime, but its own,
read only ([pushing from a Space](#pushing-from-a-space)). Every
fetch from a worker sets `GIT_TERMINAL_PROMPT=0`. A failed fetch fails the
thread start, as before; there is no fallback to the local copy. The error
points at the repository's connection in Integrations settings, not at a Git
sign-in ([why the fetch failed](cli-worktrees.md#why-the-fetch-failed)). GitHub
refusing the app (suspended, uninstalled) prints "GitHub refused Convoy access
to &lt;owner&gt;/&lt;name&gt;". A github.com path the helper can't read as a
repository says so. It reads `owner/name`, with `.git`, a trailing slash or
git-lfs's `/info/lfs…`.

Every `get` mints a new token: one action and one GitHub call. Nothing caps
how many a run asks for, so a run that runs git in a tight loop spends the
GitHub App's rate limit, which sync, Guides and checks share. A cap per run
needs stored state, a follow-up.

No transcript scrub looks for the token. Git reads it from the helper's
output, and nothing prints it. An agent that runs the helper itself can print
the token in any encoding, so a pattern scrub would catch only the plain one.

### Pushing from a Space

OS-2688. Every member's run in a Space can push to any repository its
project links, however the thread started: from the composer, a task
assignment, an Automation (Run as Me), a workflow or another agent. Nobody's
GitHub role decides it, and no Linked GitHub account is needed: the App's
installation token pushes, as the App's bot. Per-thread or per-Automation
access is v2 (OS-3231).

On every `mintForRun` the backend checks that the turn is live, the member
still has `CLI_THREAD`, and the repository is one the project links. What
the token may do comes from the run's signed context: `startRunResponse`
signs `git: "write"` into every team Space context. Then the token is for
that one repository, valid one hour, with Contents write and metadata read.
Any other run gets the read-only token and `readOnlyReason`, which the
helper prints on git's error output as `warning: Convoy's token for
<owner>/<name> is read only. <reason>` on every `get`, since git doesn't say
whether it will push:

| Run | Reason |
| --- | --- |
| The project's service account (a Run as Project Guide) | A project run can't push: its GitHub token is read only. |
| A worktree setup script (`git: "setup"`) | A worktree setup script can't push. |
| A turn that runs setup on a CLI before 0.263.0 (`git: "outdatedCli"`) | This run can't push: its worktree setup ran on a Convoy CLI older than 0.263.0. Update the CLI on the team environment's machine, then send another message. |
| A context with no `git`, signed before this change and still live after a deploy | This run started before Convoy could push from team environments. Send another message, then push. |

A project run stays under its Automation's grant, which reads one
repository; widening grants is slice 12 (OS-2923). The last row keeps a
setup script that started before the deploy from getting a write token
mid-run: its context is the turn's, and carries no `git`.

The setup script runs with a context of its own: `startRunResponse` signs the
turn's payload a second time with `git: "setup"` and returns it as
`worktreeSetup.threadContext`, and the worker hands that to the script
instead of the turn's. The context is otherwise the turn's, so it ends with
the turn. A CLI before 0.263.0 ignores the field and gives the script the
turn's context, so when that CLI's turn runs setup (an approved script on a
pending worktree; `session.appVersion`, and a missing version counts as old)
the turn's own context carries `git: "outdatedCli"`. A turn with no setup
pending pushes, so a member's next message after a successful setup does. A
failed setup leaves the worktree pending, so its retry reads only too. Setup
scripts are trusted configuration: only `PROJECT_UPDATE` (project admins)
can save one. What a script leaves in the worktree (a hook, a binary on the
path) runs later with the turn's context.

Who can cause a push: anyone with `CLI_THREAD` in the project, a project
member or admin, never a viewer, including members with no write access on
GitHub. Only a thread's owner sends to it or steers it; sharing is read only.
GitHub applies branch protection and rulesets to the App as to anyone; never
put the App on a bypass list. The App doesn't declare the Workflows
permission, so GitHub refuses a push that changes `.github/workflows`.

Cost: none beyond slice 4's, one action and one GitHub call per `get`. The
setup context is one more HMAC per run start that has an approved setup
script.

The helper's warning, the setup's own context and the commit identity below
need CLI 0.263.0 on the machine. With an older CLI, git shows only GitHub's
refusal, a member's run pushes once no setup is pending, and commits keep
the Space's own author. Git in a Space needs `THREAD_CONTEXT_SECRET` on the
backend: without it no run gets a context, and the helper has nothing to
present.

### Commits in a Space

A team environment's commits name the GitHub App's bot as author and
committer. `startRunResponse` returns `commitAuthor` for any run on a team
environment: `<slug>[bot]` and `<id>+<slug>[bot]@users.noreply.github.com`,
from `GITHUB_APP_SLUG` and `GITHUB_APP_BOT_USER_ID`, read from the
deployment's environment, no database read. Without the bot id it is absent
and git keeps whatever author the Space has; an id that isn't a number is
ignored with a warning in the logs. The worker sets `GIT_AUTHOR_*` and
`GIT_COMMITTER_*` in its own environment, which every runtime, script and
the worker's own git inherit. The bot is one per deployment and every run on
a team worker is a team run, so the values never differ between runs and
nothing is written to the Space's git config. A run can still set the
variables itself, or pass `--author`, which changes the author only; GitHub
then shows that name, while the push is still the App's.

Convoy records who asked for the work: the thread's owner and the run's
signed context, as for any run. Commits carry no human co-author.

### Opening a pull request from a Space

OS-2689. A Space has no `gh` login, so its agent opens a PR with `convoy
threads create-pr`, which opens it as the member's Linked GitHub account
([creating a PR from
Convoy](github-integration.md#creating-a-pr-from-convoy)). The bot pushes the
branch and the member is the PR's author, so the member can't approve it on
GitHub. The agent credential acts for the thread's owner, the member whose
Space it is, and only from a context that may push: a worktree setup script,
an outdated CLI's turn and a context signed before pushing existed get
"This run can't open a pull request." with the push refusal's reason. A
project run is refused, even when a person triggered or approved it. A member
with no Linked GitHub account is told to connect one. No other call reaches
the member's account from a Space: `getCallerAccount` takes the agent
credential only when its caller asks, and only `create` does.

### Threads run in worktrees

On a Space every thread starts in a new worktree from what is on GitHub at
that moment. The composer offers no "Work locally" for a Space's repository
and no "Start from origin" switch: it reads "Starts from origin." The Space's
own folder reads "Folder", never "Work locally", in the composer and
on a started thread. Its tooltip asks for a repository when the folder holds
some, since the backend refuses the folder, and otherwise says the thread runs
in the folder on that machine. The base
branch list shows only branches GitHub has: the worker's scan marks a local
branch `onOrigin` when `origin/<name>` exists, whatever it tracks, and the
list keeps those and the origin-only ones, since the fetch could not find the
others. It never asks about unpushed commits. `resolveThreadTarget` turns a "Work locally"
selection, kept from another profile, into a new worktree, so every starter
built on it (the composer, a task's composer, workflow runs, Generate guide,
Run checks) sends one. A derived branch gets five random characters, as in
`feat/fix-login-4k2qz`, so two threads with one first line, or on one task,
never share a branch, and neither reuses the other's worktree. A Space never
names the branch after the attached task, in a thread or a workflow run. A branch the
member types stays as typed, and an existing worktree the member picks is
reused.

The backend enforces it for every starter, MCP `create_thread`, `convoy threads
create` and recurrences included. A Space thread on a repository that names no
worktree gets one, on a branch derived from its title, or its prompt when it
has none, with the same suffix. It
sets `startFromOrigin` on every Space thread's worktree, whatever the starter
sent, and drops a base of `HEAD`, which would skip the fetch. An existing
worktree path, as a fork uses, passes. A Space with no repository runs in its
folder, even when a workflow or Project agent seeded a worktree. A
repository's [worktree setup script](cli-worktrees.md) runs in a Space
without a member's approval: approval guards a member's own machine, and a
team environment is the organization's. Its git only reads
([pushing from a Space](#pushing-from-a-space)). The folder that holds several repositories is refused: "A team
environment runs each thread in a worktree of one of its repositories. Pick a
repository, not the folder that holds them." This is one point read of the
environment for a profile on an environment.

A workflow run gets its worktree once, when it starts (`spaceWorktree` in
`lib/contracts/validators.ts`, shared with thread creation), with a branch
derived from the workflow's name, as in `feat/ship-it-4k2qz`. The run stores
it, so every lane thread works in that one checkout, as
[workflows](workflows.md) requires, and the next run gets a new one.

The worker reports a multi-repo Space's repositories in the background after
it registers, so a thread sent to the folder in those first seconds runs
there, on clones made moments before. A recurrence saved on that folder fails
at every slot; recurring tasks on a Space are slice 14 (OS-2924).

### Model credential

A Space runs on an organization key only. On the machine, an admin assigns
the team's default per runtime:

```
convoy keys use team-bedrock --team                    # Claude Code
convoy keys use team-openai --team --runtime codex
convoy keys unassign --team --runtime codex
```

`--team` stores the default in the credential store's `teamBindings` and
binds it to every Space registered on the machine; a new Space copies it
before `project add`, so its worker starts on it. `unassign --team` removes the
default and those bindings. `keys remove` refuses an entry the default names.
The entry rules match `keys use --profile`: Claude Code takes an Anthropic,
Bedrock or Mantle entry, and so on.

The worker of a Space gets `executionIdentity` in its frame. Before any runtime
starts, a run whose runtime has no managed key fails with "Team environments
run on an organization key. Assign one with convoy keys use." A sign-in in
the Space's HOME is never used: the worker offers no `claude-subscription`
key, and a runtime left on native login is refused. The service doesn't suggest
`project login` for it either. A Codex key on Bedrock or
Mantle counts.

The store lists, per runtime, the Spaces whose binding is a copy of the
default (`teamCopies`). A new default, `unassign --team` and a retried setup
change only those copies, and a Space with no binding of that runtime; a
`--profile` assignment on a Space, even of the default's own key, takes it off
the list and stays. A retried setup drops a default withdrawn since its last
attempt, and one that fails before it registers gives back the copies it took.
A removed registration keeps its bindings, as a personal one does. `--team`
refuses `--profile`, `--extra`, an empty name and a shared environment.
`convoy connect` refuses a team registration that names no machine key, as the
service does. OpenCode has no team default: its keys are per provider
slot. `keys status` doesn't list the default yet.

The default is machine-wide, so it covers every project's Spaces on the
machine. Organization settings shows which runtimes have one (OS-2690): a team
environment's heartbeat answer carries `teamKeyRuntimes`, what the machine last
reported or null, and when the machine's own list differs the service sends it
with `cli/environments.reportTeamKeysByKey`. A runtime counts only while the
key its default names is enabled, so `keys disable` reports it gone and a
rotate brings it back. Only runtime names leave the
machine, never key names or secrets. The backend stores them sorted and writes
only on a change. A failed report retries at the next heartbeat; the service logs a refusal
once per backend, ignoring its request ID, and again after a success; an unreadable credential store reports nothing. A backend from before OS-2690 answers no
field and is never asked, so a newer CLI keeps heartbeating against it.

One machine runs at most 128 workspaces, one per member and project, which is
the service's identity limit. The 129th setup fails with "This environment
runs at most 128 workspaces, and it is full. An organization admin frees one,
then retry."

### Agent access to Convoy

OS-2686. A Space's agent calls Convoy as the agent for the member: its `convoy`
commands and MCP tools work on tasks, comments, artifacts, attachments,
Guides and PR watches, and their writes read "Reviewer for Alice" or
"Opus 4.7 for Alice" ([attribution](agent-attribution.md)). Alice gets no
notification about her own agent's writes, as on any environment.

**What the agent holds.** Not the worker key: that key runs the bridge (claims,
queues, run start), so an agent holding it could claim the member's other
threads and mint itself fresh contexts. The agent's credential is
`sk_agent_<CONVOY_THREAD_CONTEXT>`, good only for its own turn. The worker
saves the Space's profile in the private HOME with `api_key = "sk_agent_"` and
puts `convoy` on the agent's `PATH`, a shim that runs the CLI's own
`bin/convoy.js` beside the worker; `convoy` appends the run's
`CONVOY_THREAD_CONTEXT` to that key. Without a context `convoy` refuses before
calling the backend: "This team workspace's run has no Convoy context, so
convoy can't act for it", rather than reading an empty project. Claude Code, Codex app-server and
Antigravity runs get the Convoy MCP server with the same credential as the
bearer, plus the usual context header, so the per-run MCP config files hold no
worker key either. OpenCode gets no supplied server, as anywhere; its `convoy`
commands work through the plugin. Run start returns `CONVOY_THREAD_CONTEXT` for
a team run too, and its payload adds `workerKeyId`, the session's key. The
worker key stays in the worker's memory and the machine's `config.toml`,
neither of which the Space's files hold.

**Every call carries the turn.** `getOptionalAuthenticatedAccess` reads an
`sk_agent_` key as a thread context, so every function that takes `apiKey`
checks it, reads included. The MCP endpoint takes the same bearer in
`validateByKey`. A worker key over MCP answers 401, with a context header or
without. An agent credential passes only when all of these hold, else it
answers as for no key (MCP: 401):

- the signature is valid and the payload is a thread context naming a
  `workerKeyId`, a valid worker key a team environment's machine key minted;
- the thread is live, in the key's one project, and its
  `activeAssistantMessageId` is the payload's message;
- that message is `streaming` and claimed by the thread's claiming session;
- that session registered on that key, on the payload's environment, and its
  claim lease hasn't lapsed;
- the member: the key's, the payload's and the thread's are one person.

The turn checks and the member check are separate steps, so OS-2922's project
actor replaces only the last. The signature has no expiry, so the active turn
is what ends a context: once the turn completes or fails, its lease lapses, or
the next turn starts on the same thread, the old context fails. The checks
read the key, its source, the thread, the message, the session and the lease,
for a Space's agent only.

A worker key never takes a context, and an `sk_agent_` credential is refused by
every bridge function: the bridge and the agent are told apart by what they
hold. A team context (one with `workerKeyId`) passed by any other key as
`attributionToken`, or in the MCP header of a `tools/call`, fails the call with
"This thread context belongs to a team workspace's agent. Only that
workspace's key can use it." `initialize` and `tools/list` with such a header
still answer, since they run no tool and skip the signature check. A personal
thread's context keeps its old rule: a bad one never fails a write.

**What it may call.** Functions opt in with `AGENT` (`lib/access/auth.ts`), as
the bridge's do with `BRIDGE`; nothing else accepts the key. They are the task
reads and writes `convoy tasks` and the task MCP tools use (`tasks.core`,
`tasks.core.move`, `tasks.core.search.byProject`, comments, attachments,
artifacts and artifact comments), the reads they resolve with (task types,
lists, labels, checklists, projects, organizations), Guide read and submit,
and PR watch and unwatch, plus `move_tasks_to_list`, a recurrence's read,
`convoy tasks artifacts upload-image`, the git credential helper's token
([Git in a Space](#git-in-a-space)) and `convoy threads create-pr`
([opening a pull request](#opening-a-pull-request-from-a-space)). MCP `tools/list` shows only the matching
tools (`TEAM_AGENT_TOOLS`) without their `recurrence` argument, other tools
answer "Unknown tool", and a call that passes `recurrence` is refused before
anything is written: "A team workspace's agent can't set a repeat." So is
`watch_pull_request` with `autoMerge`: "A team workspace's agent can't turn on
auto-merge." Only `create-pr` asks for the member's Linked GitHub account
(`withUserToken`'s `agent` option), so `convoy threads watch-pr --auto-merge`
from a Space is refused too, as "Not authenticated". Neither argument
is in a team agent's schemas. Artifact tools are offered under both their
names. `move_task` and `convoy tasks move` take the credential, sections
included: `tasks.sections.list` reads them for it. The tool
descriptions leave the repeat out too, and `list_checklists` and
`list_projects`, which other descriptions point to, are offered as reads. Threads,
recurrence writes, labels and lists writes, checks, prompts, skills, agents
and project settings stay out. Guide submit and PR watch take only the run's
own thread. Reply attachments (`convoy threads attach`), Check reports and
agent files don't work yet, so a team run's prompt leaves out the lines that
offer them.

**At most a member.** The key's member is the starter, and their current
permissions are read on every call. A project admin's agent acts as a
`member`: `getProjectAccessDecision` lowers `project-admin` for any team worker
principal, and `projects.core.listAccessible` reports `member` too. The key is scoped to one project, so other projects and
organization-wide records are out of reach. Other members' Spaces and threads
were already out of reach.

**Convoy keys in MCP configs.** Before each run's runtime starts, the worker
reads the MCP configs the runtimes load: `.mcp.json`, `.cursor/mcp.json`,
`opencode.json(c)`, `.opencode/opencode.json(c)`, `.codex/config.toml` and
`.gemini/settings.json` in the run's folder (its real path) and every folder
above it, so the checkout and a worktree setup's copies too; and
`~/.claude.json` (and `$CLAUDE_CONFIG_DIR/.claude.json` when set, as in a Space), `~/.cursor/mcp.json`, `~/.codex/config.toml`,
`~/.gemini/settings.json`, `~/.gemini/config/mcp_config.json`,
`~/.config/opencode/opencode.json(c)`, `~/.config/opencode/config.json` and
`~/.opencode/opencode.json(c)`. The agent holds no `sk_user_` key of its own,
so any decoded value holding a generated key (`sk_user_` and 32 URL-safe
characters, standing alone, so `ask_user_question` is none), under any entry
name, fails the run before the runtime starts:

> `<file> (mcpServers.convoy-dev) holds a Convoy API key. A team workspace's
> agent gets its own access, so remove that entry. Then send the message
> again.`

JSON files are read as JSONC: comments and trailing commas are dropped first,
so a key only in a comment passes. A file that still doesn't parse is matched
as text, and the message says "remove the key from that file". A Stop during
the scan starts no runtime. A config that exists but
can't be read fails the run too. The message never prints a key, even one used
as an entry name. Only literal keys are caught: an entry that reads its key
from a variable (`${VAR}`, `{env:VAR}`, `bearer_token_env_var`) passes.
Other servers pass, and a Space with no MCP config keeps `convoy`.

Without `THREAD_CONTEXT_SECRET` no context is minted, so a Space's agent can't
call Convoy at all. Project automation (OS-2921) adds its own actor and keeps
these checks apart: worker, project and active turn are verified first, then
the actor's grant. Until then any other actor is refused.

### The project's service account

OS-2921, OS-2922. A Run as Project Automation
([automations](automations.md#run-as-project)) runs in a Space of its own:
the project's service account's, on the environment the project stored as
`serviceEnvironmentId`. It is set up as a member's is, with these
differences:

- The setup request's `userId` is the account and `executionKind` is
  `project`. `listPendingByKey`, `createWorkerKeyByKey` and the registration
  carry `executionIdentity: { kind: "project", projectId, userId }`, and the
  machine refuses a key whose identity differs. The sandbox identity hashes
  the kind and the project, so the account's UID, HOME, folder and worker key
  are its own, apart from every member's.
- No member's access gates it. The machine runs the request, mints its key
  and registers its profile while the project is live and the environment is
  connected and is the one the project stored; a request left on a previous
  environment sets up nothing. Nobody sees it in the composer's offered list or
  `listByProject`, so no member can pick it: the profile belongs to the
  account, and a member's threads check their own.
- It runs on the team's default model key, as any Space does.
- The account's worker key reaches the bridge's calls in its own project
  only, as `CLI_THREAD` and `TASK_VIEW`, and nothing else
  (`getProjectAccessDecision`). Its agent's `sk_agent_` credential passes the
  same turn checks as a member's agent, with the account as the member, and
  then reaches only the functions that opt in with `PROJECT_RUN`: Guide
  submit, complete and fail, and the git credential helper's token. Each
  calls `requireProjectRunGrant`. Every other call answers as for no key,
  tasks and artifacts included.
- Claim, run start and each claimed-session call of a project thread check
  the grant too, so pausing or deleting the Automation, or switching it to
  Me, stops queued work: the claim holds the thread's queue and fails its
  Guide with "This automation's permissions were revoked", and the worker
  moves on.
- A pushed branch fails: the token is read only, whoever triggered the run
  ([pushing from a Space](#pushing-from-a-space)).
- A run sees its own repository only as far as Convoy hands it out: it starts
  in a worktree of its pull request's repository, gets no project folder and
  no line listing the Space's other repositories, and its token reads that
  repository alone. The Space still clones every linked repository under the
  account's one OS user, so another repository's files stay readable on
  disk; a sandbox per run that holds only the granted repository is OS-3168.
- Workspaces lists the account's Space as "Project", and Remove removes it
  like a member's. The next project-run save sets it up again.

### No CLI commands

Rule 19 asks for a `convoy` command for every action. Connect and Disconnect are
admin steps next to the project's other settings, as allowing a project is in
Organization settings. A Space starts from the web's thread starters, the
first time a member picks the environment, and the machine's side runs in the
service with no one at its keyboard. Once a Space exists, `convoy threads`
commands reach it as any profile.

### Not yet

A Space's pending uploads (`generateTaskAttachmentUploadUrl`,
`registerPendingUploadedAttachment`) are checked against the member only, as
for any project-scoped key; attaching one checks the project. A member's
Guide submit checks the turn before its GitHub read and not again when it
writes; a project run's checks again at the write. The
worker key is in the worker's memory under the Space's UID; a host that lets
a process read a parent's memory (no Yama `ptrace_scope`) exposes it.
A machine on an older CLI reads a project request as naming no member and
fails it with "This request names no workspace member"; the project's Space
needs CLI 0.262.3 on the machine.
Removing such a request, by Cancel or an admin's Remove, leaves no profile to
remember its key by, so a first use on another machine can take that key and
this machine's next setup then fails with "already on this machine as …".
A Space's folder is named by its profile key, so re-enrolling a machine that
kept a member's workspace from before a project alias change fails that
setup with "This member's workspace for this project is already on this
machine as <key>"; an admin removes it on the machine first. The worker checks
its key's project scope at start, not its member: the service writes both
from one checked mint, and anyone who can swap them can already read the key.
A repository linked after a member's setup isn't cloned into their Space.
`convoy project add <folder>` in a Space, to register a folder cloned with a
login made there, is OS-3047. Until then, with two or more linked repositories
the Space's folder is a plain folder, so a repository the agent clones into it
shows up through multi-repo detection with no command; with one, the folder is
itself a repository and nothing cloned inside it is detected. Idle worktrees are cleaned up as
[automatic cleanup](cli-worktrees.md#automatic-cleanup) says (OS-2832).

## Cost

Settings → Environments (admins only, while open) is one indexed read of the
organization's environments plus a point read per distinct allowed project and
creator. It re-runs on a rename, an enrollment and an online flip, all rare; a
healthy heartbeat writes only `environmentHeartbeats`, as for user
environments. The Add form reads the organization's projects once while open.
Creating and New command each write one environment or login-request row, and
New command deletes the one it replaces; the janitor deletes an unused request
after the hour. Browser login's `/start` cap now reads the unexpired rows of two index ranges
(`purpose` absent, and `"environment"`) instead of one table scan, at most 501
rows as before, and rows awaiting the janitor no longer use up its budget. Creating reads the organization's environments once for the
limit. A team environment's
heartbeat costs what a user environment's does.

Slice 2: a team worker key's bridge calls read nothing extra for a session
call (the key's source is read already); a call by profile or thread adds one
profile and one environment read, for a team worker only. Register adds one
indexed profile read and, for a profile on an environment, one environment
read. The composer's `listOffered` subscription adds one indexed read of the
organization's team environments (at most 100). It re-runs when one of them
changes: a rename, an online flip, a connect. The Generate guide and Run checks
buttons subscribe to it only while no profile of the member is online. Project
settings → Environments reads the same index while open. `createTeam` reads
the member's profiles and requests in the project and the environment's
profiles and requests (at most 512 each) to pick a key; it runs once per
member and project, and it reads the environment's requests (at most 128) for
the cap. `createWorkerKeyByKey`, and deleting a Space, read the machine's
worker keys by source (at most 128) and delete that member's for the project.
A reconnect by instance ID on a legacy session reads its profile. Register re-reads its key and the
key's source, and a reconnect by instance ID reads the old session's
environment. HTTP disconnect reads the key and its source. Claims and run
starts on an environment's session add one point read of the environment; a
personal profile's add nothing.

Slice 3: a Space's agent's call reads its key and the key's source, the
thread, its running message, the claiming session and the lease (six point
reads) and the member, where a personal key reads the key by hash, its source
and the member. An MCP request does it once more in `validateByKey`. Personal
keys pay nothing new. Before each team run the worker stats about 6 files per folder from the
run's folder to `/` plus 7 in HOME, and reads only the ones that exist.

Slice 3.5: a Space's setup reads at most 20 of the member's deleted profiles in
the project, and the environment of each distinct one, once. Workspaces, while open, reads the environment's profiles (at most
512), sessions (at most 512) and setup requests (at most 128) by index, then a
point read per distinct member and project. It re-runs when one of them
changes: a setup, a register, a connect or disconnect. Remove reads the same
profiles and the machine's worker keys (at most 128). Nothing else changes.

Slice 4: a Space's setup reads the project's repository links (at most 100)
and each linked repository, once, and makes one GitHub call per repository.
Each git command a run makes that needs github.com credentials costs one
action: the six point reads of an agent call, the project's links and their
repositories, and one GitHub call. Creating a thread reads its profile's
environment when it has one. No subscription changes.

Slice 4.1: worktree cleanup costs each worker one plan mutation an hour, and a
few more while the disk is under 15% free; see
[automatic cleanup](cli-worktrees.md#automatic-cleanup). Workspaces reads
nothing new: the oversized worktrees are on the profile it already reads.

Slice 4.5: an agent call of a project run adds the grant check: the
thread's Automation, its grant rows (at most 2 per Automation, by index), its
Guide by thread and the repository's link, and for a token the repository.
Claims, run starts and workspace calls of a project thread add the same
reads; a member's add nothing, since the key's principal tells them apart. A
thread event or a Guide write of an Automation's thread reads its owner once
to skip the account; other threads read nothing. A setup script lookup in a
Space reads the session's environment. Saving a project-run Automation reads the
project's connected environments once. The Automation page subscribes to
`projectWorkspace` while Run as Project is shown: three point or indexed
reads, re-run on a setup or register. A Space's register schedules one pass
over the project's queued runs (by index).

Slice 7: Add reads each selected project once (at most 100). A Space's first
setup also makes four indexed point lookups per candidate key it considers
(usually one or two keys) for another member's or project's removed profile. Settings →
Environments reads the connected projects of an all-projects environment as
well as the allowed ones, one point read per distinct project. A Workspaces
check by a project admin reads the project once. A heartbeat reads nothing new;
the machine's key report writes the environment row only when its runtimes
change, which re-runs Settings → Environments.

Slice 8: no new subscription. A disconnect reads the environment's setup
requests and the machine's worker keys (at most 128 each) once. Its job reads
the machine's active profiles once, five at a time, and the user of each it
ends. Each ended Space's job then reads its sessions and the threads they hold,
and the project's own Space's job reads its threads, 100 at a time, with each
Guide. Edit projects reads each picked project once. The running count reads the
environment's sessions (at most 512) and the threads the project's hold,
once per confirmation. Archiving or deleting a project reads the organization's
team environments once.

## Delivery

Slice 1 (OS-2684): create, enroll, rename and delete. Slice 2 (OS-2685):
connect a project and run threads in each member's Space. Slice 3 (OS-2686):
the agent uses Convoy as the agent for the member. Slice 3.5 (OS-2772,
OS-2871): admins inspect and remove one member's Space. Slice 4 (OS-2687): the
project's repositories are cloned, and each thread gets a worktree from a fresh
fetch. Slice 4.1 (OS-2832): idle worktrees are removed, their branch kept and
their uncommitted changes saved in git on the machine, then restored on the
thread's next message. Slice 4.5 (OS-2921, OS-2922): automatic Guides run as
the project's service account in its own Space, under per-Automation grants.
Slice 5 (OS-2688): a member's run pushes as the App's bot. Slice 6 (OS-2689):
the agent opens a PR as the member. Slice 7 (OS-2690): one machine serves
several projects, or all of them, each connected on its own, and Settings shows each project's
connection and the machine's organization keys. Slice 8 (OS-2691): an org admin
edits the allowed projects, and a project is disconnected by its admin, by
leaving the list, by archive or by delete. The rest follows the list in the
OS-2648 plan.
