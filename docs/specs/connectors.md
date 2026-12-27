# Project connectors

Gateway-backed connections follow [ADR 0024](../adr/0024-connection-routes.md)
and are described under [Gateway accounts](#gateway-accounts) and
[Composio](#composio). Discovery groups methods by service. Settings list named
connections. A gateway account alone grants no service access. The reference
connector and GitHub flows do not require a gateway.

## Project settings (V3)

Use the approved OS-3164 `connector-directory` and `connectors/pickers.tsx`
playgrounds on main. The existing Integrations URL hosts Connections. GitHub's
dedicated page and callback stay for preview-off users and old links. The old Connectors URL
remains a development alias, not a second navigation item. Production and
non-admin users retain the GitHub index. Development admins also see that index
by default. Enable User settings → Developer → Connections preview to switch
to the directory in this browser. Turning it off also hides connection details
on direct links without changing grants or agent access.

List named connections, not providers, in one list with no heading: every
connection belongs to the project, and there are no organization-level ones. The search survives the round
trip through `?connection=ID`. It is the only way to narrow the list: a filter on
permissions was removed, and an old link with `?filter=` opens the full list. A stale or foreign ID never opens a substitute.
Switch between accounts of the same service from the breadcrumb, keeping
the supported tab. Use a popover on desktop and a bottom drawer on phones.
Keep the desktop service list at its V3 height even with few results. On
phones, open service selection, setup and site selection in bottom drawers.
GitHub's repository picker is the exception: the GitHub page shares it, so it
stays a dialog bounded to the viewport, with a scrolling list.
Offer Add connection in an empty project, after a search misses and on an
unavailable link. Keep Clear search and Back to connections as recovery actions.
Inside each empty-state panel, place up to two service shortcuts below the actions. GitHub
starts its repository setup (below). Linear and Sentry open their connect panel.
Automatic OAuth refresh is not an expired account. Show read failures and recovery
instructions, not invented health or usage.

### The reference connector

The app never shows the reference connector: not in Add connection or the shortcuts,
and not as a row in a project or in the organization overview. A link to one of its
connections opens Connection unavailable. It is a backend fixture for tests, and
`REFERENCE_CONNECTOR_URL` also gates [Composio's fixture mode](#price-and-data-handling).
`convoy connectors` still lists its connections. A hidden connection counts toward
the project's 20 and keeps its name taken.

On a development or test deployment, `connectors.add` creates a reference account
with simulated OAuth or an API key and grants one or both discovered resources.
OAuth has North and South. The API key fixture has South only.

### Grants and permissions

Names are unique within a project ignoring case. Renames leave grants untouched. Resource edits must match the selection the
caller last read.
Editing a grant or rotating a credential keeps its connection ID. Disconnect
deletes the credential and grant. Reusing the name never restores an old binding.
Organization and personal owners cannot grant access yet.

Native viewing and agent reads start off, including on rows with no permission
fields. Project admins use `convoy connectors permissions --project PROJECT`
to inspect accounts. `convoy connectors access --project PROJECT
--connection ID --capability agent --state on` changes one permission at a
time. A gateway connection also needs `--operation` ([the catalog](#the-catalog)). Use `native` for viewing and `off` to revoke. Native reads require an
admin's browser session. Agent reads require project view access and explicit
permission. Both recheck the same resource grant on every read. No settings page
offers native viewing or credential rotation today. Revocation removes the account from agent discovery without changing native access.
The native-only fixture has no actions, the tools-only fixture has no native
view, and only the hybrid declares events. Events are never enabled here.

`convoy connectors list` and `list_connectors` show only the project's permitted
resources and read operations. `convoy connectors run --connection ID --resource north
--operation read` and `run_connector` use IDs, never display names. Save all three
arguments and the project ID for scheduled runs. Every invocation checks current
project permissions and the current grant. Multiple connections require a choice.
Only the settings UI manages a connection's credentials. This keeps secrets and privileged setup
out of shell history, tool arguments and agent transcripts.

The local provider generates disposable credentials server-side. It starts OAuth
expired so the first read exercises refresh. Local refresh, read and audit commit
in one serializable mutation. The sealed row holds the fixture issuer's only
active credential. Replacing or deleting it invalidates the previous token.
Disconnect works even when the provider is disabled or the key is lost.
An invalid current key disables setup. If refresh or rewrap cannot seal the
credential, audit a credential failure and keep the old row for retry.
No network call runs in a transaction. Save refreshes before the read. Return
expected failures as data so the refresh and audit commit even if the read fails.
CLI and MCP translate failures into errors. After project and connection checks,
audit the actor, project, connection, grant changes, known operation and outcome.
Omit untrusted IDs, credentials, provider responses and raw errors. Project
deletion removes up to 20 accounts immediately and purges audit rows in batches
of 100. A scheduled mutation continues the purge if a full batch was removed.
See [connector setup and recovery](../agents/connectors.md).

## Gateway accounts

A gateway account is an organization's credential for an intermediary, Composio
today. Organization owners and admins (`gateways:manage`) manage it in
Organization settings → Gateway accounts or with `convoy gateways`. An API key
limited to projects can't. The page shows with the Connections preview, in the
same development builds.

- **Add** takes a name and an API key. Names are unique in the organization,
  ignoring case. Convoy asks Composio which project the key opens and stores that
  project's ID, the encrypted key and its last four characters. It refuses a
  project that is already connected. No project starts enabled.
- **Replace key** checks the new key against the stored ID and refuses a key to
  another Composio project. Connections and project access don't change. A new or
  replacement key is stored only if `COMPOSIO_MODE` is still the mode it was
  checked in.
- **The project ID** (`pr_…`) comes from the storage path that Composio returns to
  a request for an upload link (`POST /files/upload/request`). Convoy never
  uploads the file. Composio's own identity call refuses project keys, and no
  field in its API reference gives a project key this ID. A Convoy-named auth
  config was the other candidate, but after someone deletes it the same project
  could be added twice and a new key couldn't be checked. The path has two costs:
  - Its format isn't guaranteed, and the documented example already differs from
    the real one. A path without exactly one project ID refuses the key, so a
    change stops adding and replacing keys but never mixes up two projects.
  - Each check leaves an entry in the Composio project's file list, for a file
    that was never uploaded. The API has no call to delete it.
- The account page shows the project ID, because a project key can't read the
  project's name.
- **Project access** turns single projects on and off. A save sends only the
  projects the admin toggled, so it can't restore access another admin removed.
  Each project shows its alias, since names can repeat. Deleting a project
  removes its access.
  A save with a new key applies the key, name and access together or not at all.
- **Disconnect** deletes the key and keeps the row, so blocked connections can
  still name their route. It is final: adding the same key again makes a new
  account and unblocks nothing. The service sign-ins stay at the gateway until
  someone removes them there, and the confirmation says so.

A connection is usable while its account has a key the gateway accepts and its
project is enabled. Convoy derives that on every read of the connection, so
revoking writes nothing to the connections and other projects are unaffected. A
connection shows Blocked when its project lost access, its account was
disconnected or gateway calls are off, and says which. It shows Expired until an
admin replaces the key when the gateway rejected it, on a read or a sign-in, or
when the deployment no longer has the encryption key it was stored with. The
account shows the same health in organization settings. Neither state can get
more access until it works again. Without a valid current encryption key nobody
can add an account or replace a key, and Convoy sends no key to the gateway to
check it. Keys stored earlier still work. Blocked and Expired
connections leave agent discovery and make no upstream call.

Before a project is turned off or an account is disconnected, settings and CLI
show the affected connections and the Automations that name them, active and
paused apart. An Automation names a connection when its Action contains the
connection ID, as [the recipe](../agents/connectors.md) asks. Convoy doesn't
guess from grants or past runs. Settings can't confirm before the list has
loaded. Without `--yes` the CLI prints it and stops; with `--yes` the result
includes it. Both ask for one project at a time, because a single project's
Automations can come close to what one Convex transaction may read. The change
sends the connections the admin saw. If any other one would stop, the server
refuses the whole save and the admin reviews the new list. The CLI reads the list
again with `--yes`, so it accepts whatever uses the account at that moment. This check covers
connections, not Automations.

Every call names the organization, and the server refuses an account that
belongs to another one.

Every change is in `gatewayAudit` with its actor and the projects it enabled or
disabled. `connectorAudit` covers the connections. Neither holds keys.

`convoy gateways add` and `rotate` read the key from a masked prompt, `--stdin`
or `--from-env NAME`, never from an argument. There is no MCP tool: an agent has
no reason to manage an organization's credential.

## Organization overview

Organization settings → Connections lists the connections of every project, so an
admin can find the ones that stopped working (OS-3135). It is read-only and gives no
access: the admin doesn't have to be a member of a project to see its rows, and
still can't open one there. The page shows with the Connections preview, in the same
development builds.

Each row is one connection in one project:

| Shown | Source |
|---|---|
| Name and service | The connection. For GitHub, the App installation's account |
| Project | Name and alias, since names repeat |
| Connected by | `connectedBy`, set when the connection is created. For GitHub, whoever connected the oldest repository that is still connected. "Not recorded" on connections made before OS-3135 |
| Route | "Composio · Production", or Direct |
| Status | The same rules as the project's page |

Rows are never merged. Two accounts of one service are two rows, and so is one
GitHub installation in two projects. Those two share a `connectionId`, so
`project.projectId` and `connectionId` identify a row together. A blocked connection keeps its row and route.
Gateway accounts are not rows. They have their own page.

`connectors.overview` returns nothing else: no verified identity of the external
account, resource, repository, permission, credential or key hint. A name can still
reveal the account. The connect panel suggests the workspace's name, and a GitHub row
is named after the installation's account. That is fine for an admin who has to
recognize the connection, and who could join the project anyway. It leaves out
connections with a personal or organization owner, and members' own GitHub accounts.
Archived projects are included, because their connections still work.

It needs `projects:manage_all`, which owners and admins hold, and checks it on every
request. A member, a project admin, an API key limited to projects and an admin of
another organization all get the same refusal.

The page reads the list once when it opens. It isn't a subscription, because every
repository sync in the organization would run the query again. Losing the role hides
a list that is already on screen. Search covers name, service, project, route and
person. Project, service and status filters add up. On phones the filters open as
sheets. Wherever the page is too narrow for columns, also on a tablet beside the
sidebar, each row stacks its route and person under the name.

`convoy connectors overview --org ORG` prints the same rows. Its `health` keeps apart
what the page shows as Blocked: `blocked` (the project lost access), `disconnected`
(the gateway account is gone) and `off`. `retained` is a GitHub installation with no
connected repository left. There is no MCP tool: reviewing an organization is an
admin's job, and an agent that is asked to do it has the CLI.

OS-3320 adds when a connection was last used.

## Composio

A project admin picks Linear or Sentry in Add connection. One panel shows
**Connect via** as one line, such as "Composio · Production", in the field and in its
list. With one account enabled for the project, it is shown without a choice and
used. With several, none is preselected and the admin has to choose. There is no
Native entry until a native adapter for the service exists. With no enabled
account the panel says to ask an organization admin and names no account. It
shows the route, the scopes the sign-in asks for and who handles the data.
**Connect SERVICE** goes straight to sign-in through the selected account. An
account on screen that loses its access, picked or the only one, is never
replaced for the admin. Cancel returns to the page and search the panel opened on. After a
sign-in the search is gone: the return address passes through
Composio, so it doesn't carry them.

1. Convoy creates a setup that lasts 30 minutes, belongs to that admin and is
   bound to that account and service. It asks Composio for a sign-in link that
   requests only the scopes in [the catalog](#the-catalog). It reuses the
   "Convoy read-only" auth config in the Composio project if that has exactly
   those scopes, and otherwise creates one.
2. The return address is built on the server. It names the service and account and
   carries a secret that only the browser finishing the sign-in receives. The
   secret works for that admin until the setup ends. Without the secret, an admin
   could send the link to someone else and connect that person's account.
3. On return, Convoy asks Composio about the exact authorization the setup
   started, never the ID in the URL, then reads the workspace and what it can
   grant. The service in the address has to be the setup's own. A cancelled or
   incomplete return reopens the panel on the same account. A sign-in that
   Composio reports with a scope missing or added is refused.
4. The setup must belong to the project on screen, since a project alias in the
   return address can be reassigned. The admin reviews the verified workspace,
   names the connection, picks one Linear team or Sentry project and turns on
   reads, one by one or with **All tools**. All start off.

Setup and saving both check that the account still has access to the project, so
access revoked during a sign-in stops it. A project with 20 connections can't
start one.

When a connection in this project already reaches the same external account, the
review names it with its route, and the admin has to confirm before creating
another. The match uses the service and the account's own ID, never a name. The
two connections share nothing: each has its own sign-in, resource and reads. The
server doesn't enforce the confirmation, because a second connection gives nobody
more access than its own grant.

Connecting a service has no CLI command or MCP tool: a person has to sign in and
agree in a browser. The CLI runs, lists, refreshes, permits and denies the connection
after that.

Each row in Connections shows its route, such as
"Composio · Production", with the granted team or project's name under it, such as
"Engineering". A long name is cut to one line. A row with several resources, or
one whose name Convoy doesn't have, shows the count instead, such as "1 team". On
phones only the route shows. The Connection tab adds where data goes. Only admins
see the route. Agents see the service, workspace and granted resource.

### Refreshing the list

The list of teams or projects, up to 100, is read at setup and again when a project
admin presses **Refresh** beside it or runs `convoy connectors refresh --project PROJECT
--connection ID`. Convoy never refreshes it on its own.

A refresh uses the connection's own sign-in and reads the workspace once: one Composio
call for Linear, two for Sentry. It saves the new list with its names, and the
workspace's name. The connection's ID and name, the allowed team or project and the
reads stay as they are.

- **The allowed one is gone from the list.** The grant stays, and the page says so
  until the admin chooses another one. Until then its name isn't known, so the row
  shows the count and agents see its ID. The command returns it in `missing`.
- **The list is full.** With 100 entries, one that isn't listed may still exist. The
  allowed one then stays in the list with its last known name, without a notice.
- **The sign-in opens another account.** Convoy compares the account's own ID, refuses
  and saves nothing.

It runs in the same three steps as [a read](#the-reads). The last one saves only if the
caller is still a project admin, the connection exists, the project may still use the
gateway account and its key wasn't replaced meanwhile. A failed call keeps the old list, and Convoy
doesn't repeat it. The button is off while a refresh runs and while the connection
isn't Connected. `connectorAudit` records each refresh as `refresh:resources` with its
outcome and no names. There is no MCP tool, because agents don't manage grants.

### Disconnecting

An abandoned setup and a disconnected connection delete the authorization at
Composio and ask it to revoke the service's token. This is best effort: a failure
is logged and the connection is already gone in Convoy. Convoy skips it when the
gateway account is disconnected or calls are off, and it fails when the key
expired. The confirmation says when to remove the sign-in in Composio by hand.

Composio revokes in the background and can't for every service. Linear has a
revocation endpoint. Sentry's documentation names none, and its access tokens last
30 days, so a deleted authorization may stay valid at Sentry that long. The
confirmation says to remove the access there too.

### The catalog

`gatewayServices` in `packages/integrations` declares each service: its Composio
toolkit and version, the scopes, how to verify the workspace, and the reads.
Nothing comes from Composio's own catalog, so a tool Composio adds is never
offered.

| Service | Scopes | One connection grants | Reads |
|---|---|---|---|
| Linear | `read` | One team | `linear.get_issue`, `linear.list_issues` |
| Sentry | `org:read`, `event:read` | One project | `sentry.get_issue`, `sentry.list_issues` |

A connection stores the reads an admin turned on by name. A read added in a later
version is off on every existing connection. Turning reads on has to name each one,
and an unknown name refuses the whole change. Turning them off without a name turns
all of them off:

    convoy connectors access --project PROJECT --connection ID \
      --capability agent --operation sentry.get_issue sentry.list_issues --state on

Settings shows one switch for each read, and **All tools** above them. All tools
turns every read in the list on or off in one save, and shows as on only while all of
them are. It is a shortcut, not a standing grant: it sends the names on screen, so
after a new read ships it shows as off until an admin turns that read on. A connection with no read on leaves agent
discovery. A blocked or expired connection can only lose reads.

Sentry is the second service because its sign-in is limited to one organization and
its scopes separate reading from writing. Notion has no read-only scopes to check.
Airtable identifies a person, not a workspace. Jira needs more scopes and an extra
site ID. Activepieces' Linear actions were read for comparison at the revision in
[ADR 0023](../adr/0023-portable-connectors.md#provider-references). It has no
Sentry piece. No code was copied.

### The reads

| Read | Input | Returns |
|---|---|---|
| `linear.get_issue` | `{"issue":"ENG-123"}` | Title, description, state, assignee, priority, link, last update |
| `linear.list_issues` | None | The team's 50 open issues updated last, without descriptions |
| `sentry.get_issue` | `{"issue":"WEB-4V"}` | Title, error message, file and function, level, status, counts, dates, link |
| `sentry.list_issues` | None | The project's 25 unresolved issues seen last, with the same fields |

An agent lists what is open, picks one and reads it, or picks up a task that names
an issue. `usage` in `convoy connectors list` describes each read that is on.

    convoy connectors run --project PROJECT --connection ID --resource TEAM_ID \
      --operation linear.get_issue --input '{"issue":"ENG-123"}'

Convoy checks that an issue belongs to the granted team or project and otherwise
answers as if it didn't exist. A list that contains an issue of another team or
project is refused whole, since the filter didn't apply. Only the service's own
error for a missing issue counts as missing. Any other refusal says that the
request was refused. Sentry has one text for everything it can't find, so a
deleted organization or project also reads as a missing issue.

Each read is one call to one Composio tool, pinned to a reviewed version. Linear
reads send a fixed query through `LINEAR_RUN_QUERY_OR_MUTATION`, because the
dedicated issue tool doesn't document a team ID to check. The query is never taken
from input, and the token can only read. Sentry reads use
`SENTRY_GET_ORGANIZATION_ISSUE_DETAILS` and `SENTRY_LIST_AN_ORGANIZATIONS_ISSUES`.
Stack traces need a second call, so they are left out.

A read runs in three steps: check and record it, call Composio, then check again
and record the outcome. A grant or read that is off when the call returns withholds
the result. One removed and restored meanwhile doesn't. The first step records
`uncertain`, so a crash or timeout stays uncertain. Convoy never retries it. No
lock is held during the call, so two projects can read through one account at
the same time.

`api.integrations.connectors.execute` runs every connector read. The older `run`
mutation stays for published CLIs. It can't call a network, so it answers a
gateway connection with a request to update and records it as denied.

### Price and data handling

Reviewed 26 December 2026 against Composio's pricing, terms and API reference.

- **Price:** the Hobby plan includes 100,000 calls a month and stops there. Pro
  bills calls past the same allowance, from $0.0003. Convoy can't tell the plan
  from the API, so the price is unknown until an operator vouches for it.
- **Custody:** Composio stores the services' tokens and, for up to a year, the
  arguments and results of each call, unless Zero Data Retention is on. That
  includes an issue outside the granted team or project, which Convoy fetches
  before it can check where it belongs. Composio doesn't train on any of it. The connect panel says
  that data passes through Composio.
- **Key:** a project API key. Consumer keys (`ck_`) belong to a different
  product and are refused. The key reaches everything in its Composio project,
  so use a project made for Convoy.

**`live` is verified for Linear, and for Sentry only up to the sign-in.** Checked on
26 December 2026 with a real project key.

For both services:

- the project ID, the same on repeated calls
- the pinned tool versions exist and both services have Composio-managed sign-in
- a sign-in link on `connect.composio.dev`, with one auth config per service
  after several sign-ins
- `requested_scopes` on an account whose sign-in isn't finished
- revoking such an account

For Linear, with a connected workspace that has one team:

- a finished sign-in and its return address, and `requested_scopes` on the active
  account
- the workspace, `linear.list_issues` and `linear.get_issue`, the reads through
  `convoy connectors run`
- an unknown issue number, team key and UUID each answer as a missing issue.
  Composio rewrites Linear's error as one line, "Message: … | Code: … | Path: …",
  and Convoy reads the message and the path from it. Any other error is a refusal.

The sanitized answers are replayed in `packages/integrations/test.mjs`. Not
checked yet:

- an issue in another Linear team, which needs a workspace with two teams
- revoking a finished sign-in
- for Sentry: a finished sign-in, the shape of tool output, the not-found message,
  and whether an organization in the EU region is reachable

Record one sanitized response per call and replay it before relying on `live` for
Sentry reads. Expect its not-found message to differ from the documented one, as
Linear's did.

`COMPOSIO_MODE` controls dispatch. Unset, nothing is dispatched and settings can
still disconnect. `live` calls Composio, and by setting it the operator confirms
that the Composio plans of every organization on the deployment don't bill per
call. Convoy has no read limit yet, so don't set it where organizations the
operator can't vouch for add their own accounts. OS-3306 covers spending. An
account works only in the mode it was added in. The other mode shows its
connections as Blocked and never calls or revokes for it. `fixture` answers from
a local fixture and works only where the reference connector does. Its keys look
like `demo_acme_1234`, and the middle part stands for the Composio project.

## GitHub

Each GitHub App installation with repository links in the project is one
directory row (OS-3200). The links are the source of truth: no connector
account, credential copy or new grant. The row ID is `github-<installationId>`,
so a stale or foreign ID opens Connection unavailable, never another account.
The row shows the account login, "App installation", the active repository's
`owner/name` or, with several, their count ("3 repositories"), and health: Connected, Importing, Sync failed, Unavailable when the
deployment has no GitHub App, or Disconnected once every link is retained.
Search matches every listed repository name, retained ones included. GitHub
rows have no agent reads.

The detail page uses the shared breadcrumb, switcher and tinted hero. It lists
the installation's repositories first: active and retained links with Sync
again, a confirmed Disconnect repository, and Delete now, as on the GitHub page.
Its sync line and Manage on GitHub link follow the list. The sync line counts
only importing repositories, and says so when a first import failed. The ···
menu disconnects every repository of this installation only. Show Issues and
Your GitHub account sit below. The personal account never affects sync, and
linking it returns to this page with the directory's search.
Without the App, the page explains that an operator must restore it and keeps
only the Convoy-side actions: disconnect and Delete now. Sync again, the synced
check, Add repositories and Your GitHub account need the App and are hidden.

Project admins start `beginSetup` with a `returnTo`: the page they are on,
search included. `beginSetup` keeps it only when it is an app path.
The callback reopens that page with `?setup=ID`, and the picker closes back to
it. Add repositories returns to the installation's page. Its picker asks GitHub
for that installation's repositories only (`installationId`) and changes only its
links. If the user no longer reaches the installation, the picker says so and
points to Add connection. Add
connection → GitHub and the switcher's Add another return to the directory with
every installation listed. Without the App, or for a member who cannot manage
it, Add connection opens the GitHub page instead. The GitHub page starts setup
without `returnTo`, so its callback returns there as before.

The picker searches by full name. It changes only repositories the user
toggled: additions by repository, removals by the link the user unchecked.
Undoing a toggle drops it, so a link someone else adds while the picker is open
stays connected. Selections survive search and Refresh. Save adds only
repositories the latest listing still offers with admin access. Each listing
page returns the installation IDs the user reaches. With none it says to install the App. With
some but no visible repositories it says to give the App more access, even
when project links the user cannot see on GitHub are listed for removal. A
search miss says nothing matches. The dialog fits the viewport, and its list
scrolls. Saving keeps the admin checks of
[GitHub integration](github-integration.md#connecting). `get` adds each link's
`installationId`, read from the link it already loads. There is no CLI
command: GitHub setup needs the browser's OAuth round trip, and `convoy` has no
GitHub settings to extend.
