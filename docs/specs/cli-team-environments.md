# Team environments

OS-2648. A team environment is an isolated machine that an organization owns,
so the team's agents can run when a member's laptop is offline. An org admin
adds it in Organization settings, allows projects to use it, and enrolls the
machine with a one-time command. Later slices let a project admin connect it
and give each member a private workspace on it, called a **Space**, the first
time they use it in a project. Terms: [CONTEXT.md](../../CONTEXT.md).

It builds on [user environments](cli-user-environments.md): the same
`environments` table, environment key, heartbeat, offline sweep, unenroll and
the Rename and Delete dialogs. What differs is the owner (an organization, not
a person), who manages it (owners and admins), and how the machine gets its
key (a token, not the browser).

Plan: the Description artifact on OS-2648.

## Identities

A team environment keeps four things apart from the start:

| What | Who it is | Authority |
|---|---|---|
| The machine | The environment, through its environment key | Heartbeat and unenroll only. It never runs as a person |
| The enrolling admin | Whoever added the environment (`createdBy`) | None after enrollment. Recorded for display and audit only |
| A member run | The member who started the thread, in their Space | That member's own permissions (slice 2 on) |
| A project run | The project's service account (OS-2921) | Only the grant the project gave it (slice 4.5 on) |

The environment key belongs to the machine. Unlike a user environment's key it
has no human owner (`apiKeys.userId` is absent), so it resolves to no user
anywhere a key is accepted: queries and mutations that take a key, the HTTP
API and MCP all reject it. It survives the enrolling admin leaving the
organization. In this slice it authorizes only the two calls that resolve key
→ environment: `cli/environments.heartbeatByKey` and `removeByKey`. Later
slices let it mint scoped worker keys for a member or for the service account,
never a credential an agent holds.

The trigger (the person who pressed Send, or the automation that fired) is
recorded separately from the execution identity. A missing member never falls
back to the admin, the machine, or the service account.

## Model

```
environments   scope: "user"  userId, availability          (unchanged)
               scope: "team"  organizationId, projectIds, createdBy
               both: name, hostname, mode, apiKeyId (team: absent until enrolled),
                     isOnline, lastSeenAt, serviceInstanceId, createdAt, soft delete
               index by_organizationId_and_isDeleted
apiKeys        userId optional: absent on a team environment's key
cliLoginRequests  purpose gains "team-environment"; userCode optional (a team
               token has none); indexes by_purpose_and_expiresAt (the /start cap),
               by_purpose_and_environmentId (a team environment's token)
```

`projectIds` lists the projects allowed to use the environment. The form picks
exactly one until slice 7 (OS-2690) allows several, and slice 8 (OS-2691)
changes them after creation. Allowing a project does nothing yet: a project
admin connects it in slice 2 (OS-2685).

A team environment's `mode` is always `isolated`. An organization has at most
100 live team environments; Add refuses the 101st with "An organization can
have at most 100 team environments. Delete one first."

## Organization settings → Environments

A section of Organization settings, shown only with the **Team environments**
developer setting on. The route works without it.

Owners and admins manage environments (`OrgPermission.ENVIRONMENTS_MANAGE`).
Any other member sees "Only organization owners and admins can manage
environments." and no list; the section reads nothing for them beyond their
role.

Each row shows the name, the hostname when it differs, Online or "Last seen
…", the allowed project, and who added it. A row whose machine has not
connected yet (no heartbeat accepted) reads "Waiting for the machine" and
offers **New command** in its menu. Rename and Delete are in the menu for every
row and reuse the user environment dialogs: Delete asks for `delete` typed and,
once a machine has connected, shows the `convoy environment unenroll --id
<environmentId>` command (with `--env <name>` for a managed environment), as in
[user environments](cli-user-environments.md#deleting). `--id` makes unenroll
refuse when the machine's enrollment on that backend is another environment:
"This machine's enrollment on &lt;url&gt; is environment &lt;id&gt;, not
&lt;id&gt;. Nothing was removed." A row no machine has connected with shows no
command. An open Delete follows the live row, and closes if it goes.
Deleting works the same way: the key goes, sessions end, running turns fail
with "Environment deleted", unused enrollment tokens stop working, and the
machine's next heartbeat reports the environment deleted. Files stay.

### Add environment

**Add environment** opens a form:

- Name, required, up to 100 characters.
- Project: one active (not archived) project of the organization.
- What the admin should know before enrolling a machine:
  - Root on the machine can read every workspace on its disk.
  - The network is not isolated: runs can reach services on the machine's
    network that need no login, and a cloud provider's metadata endpoint.
  - Hooks and config an agent writes stay in that workspace and can affect
    later runs there.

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

### Creating has no CLI command

Rule 19 asks for a `convoy` command for every action. Creating a team
environment is web first by the plan's decision: the admin needs the project
list and the risks above in front of them, and the command that comes out has
to run on a different machine anyway. Rename and Delete are web actions as for
user environments; `convoy environment unenroll` deletes from the machine.

## Enrolling the machine

`convoy environment enroll --token <token> [--url <url>] [--env <name>]`
exchanges the token for the environment key with no browser step, saves the
enrollment in `~/.convoy/environment.json` as `enroll` does, and starts the
service. With `--env <name>` it runs on the host for a managed Docker
environment and hands the key to the container as `enroll --env` does; the
container needs CLI 0.239.0 or newer, whose enrollment record keeps the scope
below (an older container's strict schema refuses it).

The saved enrollment carries `scope: "team"`. With it the service mints no
worker keys from the team key, starts no registrations on it (leftover
projects from an earlier user enrollment stay stopped), and `enroll` prints no
worker-key renewal line.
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
environment's key; a team environment has no set-up requests, so that list is
always empty.

`unenroll` removes only the record it deleted on the backend: one another
`enroll` saved meanwhile stays, and the service stops only when the file ends
with no enrollment.

### Known limits

- Two enrollment writes on one machine at once can lose one, as the file's
  writer already notes. For a team environment that needs a stalled exchange
  on the same machine while an admin issues New command; if the stale key is
  the one saved, the row shows "Waiting for the machine" and New command
  recovers it, or Delete and Add once a newer key has connected.
- Backend URLs compare as normalized strings (trimmed, no trailing slash), as
  for user environments. `https://a.convex.cloud:443` and
  `https://a.convex.cloud` count as two backends. The web always prints the
  backend's own URL, so this needs a hand-typed spelling.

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

## Delivery

Slice 1 (OS-2684) is this spec. Later slices extend it: connect a project and
run threads in a member's Space (OS-2685), and the rest of the list in the
OS-2648 plan.
