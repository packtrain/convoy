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
opens the same page as Integrations for every role; it is not a second navigation
item. Everyone sees the GitHub index by default. A project admin can enable User
settings → Developer → Connections preview to switch to the directory in this
browser. It works the same in every build, whatever `NEXT_PUBLIC_APP_ENV` is.
Members and viewers keep the GitHub index with it on. Turning it off also hides connection details
on direct links without changing grants or agent access.

List named connections, not providers, in one list with no heading: every
connection belongs to the project, and there are no organization-level ones. The search survives the round
trip through `?connection=ID`. It is the only way to narrow the list: a filter on
permissions was removed, and an old link with `?filter=` opens the full list. A stale or foreign ID never opens a substitute.
A connection's page starts with the shared breadcrumb,
`Connections > service > connection` (the service hides on phones). Switch
between accounts of the same service from its last item, or from the title on
catalog connections, keeping the supported tab. Use a popover on desktop and a bottom drawer on phones.
Keep the desktop service list at its V3 height even with few results. On
phones, open service selection, setup and site selection in bottom drawers.
GitHub's repository picker is the exception: the GitHub page shares it, so it
stays a dialog bounded to the viewport, with a scrolling list.
Offer Add connection in an empty project, after a search misses and on an
unavailable link. Keep Clear search and Back to connections as recovery actions.
Inside each empty-state panel, place up to two service shortcuts below the actions. GitHub
starts its repository setup (below). Linear and Sentry open their connect panel.
The other services come from [the catalog](#the-catalog).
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
resources and operations. `writes` names the operations that [need approval](#approvals). `convoy connectors run --connection ID --resource north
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
limited to projects can't. The page shows with the Connections preview.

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
- **Workspace access** turns single projects on and off. A save sends only the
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
disconnected, gateway calls are off, or the account was added in the other
`COMPOSIO_MODE`. It says which, and for the last one that the account was added in
test mode or in live mode. It shows Expired until an
admin replaces the key when the gateway rejected it, on a read or a sign-in, or
when the deployment no longer has the encryption key it was stored with. The
account shows the same health in organization settings. Neither state can get
more access until it works again. Without a valid current encryption key nobody
can add an account or replace a key, and Convoy sends no key to the gateway to
check it. Keys stored earlier still work. Blocked and Expired
connections leave agent discovery and make no upstream call.

Before a project is turned off or an account is disconnected, settings and CLI
show the affected connections and the Automations that name them, active and
paused apart. An Automation names a connection when it starts on one
of its events, or when its Action contains the connection ID, as [the recipe](../agents/connectors.md) asks. Convoy doesn't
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

### The encryption key

`CONNECTOR_KEYS` encrypts gateway keys. `self-hosted/start.sh` reads the backend's
value before it deploys anything and never replaces it (OS-3407):

| Backend | `.env` | What the script does |
|---|---|---|
| Unset | Unset | Creates a key in `.env` and sets it on the backend |
| Unset | Set | Sets it on the backend, for example after a restore |
| Set | Unset | Copies it into `.env`, on one line, because Compose can't read more |
| Set | Different | Changes neither and says so |

It stops when it can't read the backend's value, since a new key could replace one it
didn't see. It doesn't touch `COMPOSIO_MODE`. Losing the key costs the stored Composio
keys, not the connections: **Replace key** brings those back.

## Organization overview

Organization settings → Connections lists the connections of every project, so an
admin can find the ones that stopped working (OS-3135). It is read-only and gives no
access: the admin doesn't have to be a member of a project to see its rows, and
still can't open one there. The page shows with the Connections preview.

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
recognize the connection, and who could join the project anyway. `service` names the
service of a row from the catalog, so the page can show its name and logo. It leaves out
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
(the gateway account is gone), `off`, and `addedInTest` or `addedInLive` (the
account belongs to the other `COMPOSIO_MODE`). `retained` is a GitHub installation with no
connected repository left. There is no MCP tool: reviewing an organization is an
admin's job, and an agent that is asked to do it has the CLI.

OS-3320 adds when a connection was last used.

## Composio

A project admin picks a service in Add connection. One panel shows
**Connect via** as one line, such as "Composio · Production", in the field and in its
list. With one account enabled for the project, it is shown without a choice and
used. With several, none is preselected and the admin has to choose. There is no
Native entry until a native adapter for the service exists. With no enabled
account the panel says to ask an organization admin and names no account. It
shows the route, the scopes the sign-in asks for and who handles the data. For a
service from the catalog it shows [what agents can reach](#scopes) instead of scopes.
**Connect SERVICE** goes straight to sign-in through the selected account. An
account on screen that loses its access, picked or the only one, is never
replaced for the admin. Cancel returns to the page and search the panel opened on. After a
sign-in the search is gone: the return address passes through
Composio, so it doesn't carry them.

1. Convoy creates a setup that lasts 30 minutes, belongs to that admin and is
   bound to that account and service. It asks Composio for a sign-in link that
   requests only [the planned scopes](#scopes). It reuses the
   "Convoy read-only" auth config in the Composio project if that has exactly
   those scopes, and otherwise creates one. A sign-in that leaves the scopes to
   Composio uses an auth config named "Convoy". Where both exist, the admin
   [chooses](#scopes) before the sign-in.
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
   reads, one by one or with **All tools**. All start off. A connection to
   [the whole account](#tools-from-the-catalog) is saved first and gets its tools after.

A service that needs no account skips steps 2 and 3. The setup is ready at once.

Setup and saving both check that the account still has access to the project, so
access revoked during a sign-in stops it. A project with 20 connections can't
start one.

When a connection in this project already reaches the same external account, the
review names it with its route, and the admin has to confirm before creating
another. The match uses the service and the account's own ID, never a name. The
two connections share nothing: each has its own sign-in, resource and reads. The
server doesn't enforce the confirmation, because a second connection gives nobody
more access than its own grant.

`convoy connectors connect --service SERVICE` does the same. A service that needs no
account is connected at once. For any other one it prints the warnings and the sign-in
link, and the project's admin finishes in the browser where they are signed in to Convoy.
`--write` asks for the sign-in that can also change data. There is
no MCP tool, because agents don't decide what a project connects.

Each row in Connections shows its route, such as
"Composio · Production", with the granted team or project's name under it, such as
"Engineering". A long name is cut to one line. A row with several resources, or
one whose name Convoy doesn't have, shows the count instead, such as "1 team". On
phones only the route shows. A service without an account shows "No sign-in". Only admins see the route.
The header shows the gateway account below the service and status. Expand
**Connection details** to see where data goes and what the sign-in allows.
Old links with `tab=route` open those details. A team or project connection
keeps its resource and Agent tools tabs. A whole account opens directly to
Agent tools. This changes only the web layout and needs no new CLI command.
Agents see the service, workspace and granted resource.

### Refreshing the list

A connection to the whole account has no list, so it has no Refresh. The list of teams
or projects, up to 100, is read at setup and again when a project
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

Add connection lists every Composio service that has a sign-in Composio manages or
needs no account. On 26 December 2026 that was 196 services, 38 of them without an
account. The rule before OS-3364 was to offer only services written into Convoy.
[ADR 0024](../adr/0024-connection-routes.md#what-a-connection-allows) has the
decision that replaced it.

Left out:

- Services that need the customer's own API key or OAuth app, until OS-3365. The
  picker doesn't show them.
- GitHub, because Convoy has its own App. Google Maps, because Composio bills its
  calls from the first one on every plan. Composio's own Test app.
- Composio itself, which its catalog lists as a service. Its tools are marked read-only
  but describe every connection in the gateway account, so a project could look at
  another project's.

`catalog.list` reads Composio's list in six pages and stores what the picker needs in
`gatewayCatalogs`, one row per gateway account. The row belongs to the account
and not to the deployment, because a Composio project can have private services that
another organization must not see. A project with several accounts gets the services
of all of them. One that an account doesn't have is refused in its panel. When an
account's list can't be read or refreshed, the services that are known still show, with a
notice and **Try again**.
The picker loads the list once when it opens and filters in the browser, so typing costs nothing. The browser keeps its copy
for a day too, so a list on screen can be up to two days old. The first admin who opens it after a
day refreshes it. When that fails, the stored list stays. Disconnecting the
gateway account deletes the row.

Search matches name, category, description and Composio's own categories. Convoy maps
those to ten categories of its own. Linear and Sentry appear once, as Convoy's own
entries.

Two kinds of connection come out of it:

| | Granted resource | Tools |
|---|---|---|
| Linear, one team | The team | `linear.get_issue`, `linear.list_issues` |
| Sentry, one project | The project | `sentry.get_issue`, `sentry.list_issues` |
| Any service, whole account | `account` | [Composio's own tools](#tools-from-the-catalog) |

Linear and Sentry offer both when the connection is made. **Whole workspace** or
**Whole organization** is its own option under the teams or projects. An existing
connection to one team never gets the other tools and can't be switched, because
Composio's tools take any team the account can see and Convoy can't check their
answers. An admin who wants them makes a second connection and gets the same warning
as for any other service.

### Scopes

Convoy asks for read-only scopes where the service has them. No API says what a scope
allows, so `isReadScope` decides by name and counts anything unclear as write access.
Convoy uses the read-only scopes when they are enough for at least half of the tools that
only read and that the full sign-in could use. Otherwise it leaves the scopes to Composio.
The info button in the warning explains why the panel offers no read-only option.

The rule decides against read-only scopes for nine services (checked 27 December
2026). For most of them the read-only scopes miss what the service is for: Gmail's
can't read mail and Excel's can't open a workbook. Dynamics 365, Facebook, Harvest,
Intercom and Reddit Ads are similar. Microsoft Teams (18 of 58 tools) and Google Super
(62 of 177) are the two where an admin could reasonably want the smaller sign-in.

On 26 December 2026, 48 services had a read-only sign-in and 109 didn't. HubSpot is
in between: Composio adds write scopes to every sign-in, so Convoy treats it as not
read-only.

Where a service has a read-only sign-in, the panel asks what agents need. **Read only**
is selected. **Read and change** leaves the scopes to Composio. If Composio's scopes change
between the panel and the click so that **Read only** would ask for a scope that wasn't
there before, or Composio adds one to every sign-in, the sign-in doesn't start and the panel reads them again. Linear and
Sentry have fixed scopes, and their sign-in has to come back with exactly those. If Composio adds another one to
every sign-in, theirs never starts for **Read only**, from the panel or the CLI, and the error names what was added. A read-only connection
is never widened. Its Agent tools section says how many more tools change data, and **Connect with
write access** opens the panel with **Read and change** selected. That makes a second
connection, with its own sign-in and every tool off.

For Linear and Sentry a sign-in that can change data covers the whole workspace or
organization only. Their connections to one team or project use reads that Convoy wrote,
and Convoy can't hold a change to that team. The server refuses the combination.

Before the sign-in the panel says:

- Agents can read everything this account can. Use a separate account with limited
  access.
- When the sign-in isn't read-only, that the account's access can also change data, and
  that a person has to approve each change before Convoy runs it.

For Linear and Sentry the panel says it about the whole workspace or organization. After
the sign-in Convoy knows whose workspace it is only for those two. For any other
service the review step says that Convoy can't see which account was used.

A read-only sign-in has to come back with exactly the scopes Convoy asked for. For
another one Convoy can't tell, so it accepts what Composio reports.

### Tools from the catalog

A connection to a whole account can use Composio's own tools for that service.

The Connect dialog for a catalog service opens on **Connection**. When tools
are available, the **Tools** tab shows the count for the selected access.
Under **Connect via**, the panel says Composio may log calls and, when
applicable, stores the sign-in. One warning combines the scope of the account,
whether the sign-in allows changes and the advice to use a separate account.
For Google Calendar it names calendars and events. A service that needs no
sign-in skips the warning.

**Connecting leaves all tools off** appears once above the tool counts.
Each nonempty group has a row with its default approval rule. The counts
follow the selected access. When a service adds scopes to a read-only request,
the warning explains that Convoy still only allows reads.

Cancel and Connect stay available on both tabs. Switch to Tools to search
names, descriptions and operation IDs in the same Read-only and Changes groups
as the connection editor. Expand a row to see its description and ID. Changing
access updates the list, including any extra reads that need the wider sign-in.
Only the editor lets an admin turn tools on.

The dialog asks `catalog.describe` for tool details with `includeTools`. The
gateway already reads them to count tools. The CLI keeps its existing summary
because this change only adds a read-only view to the dialog.

- **What is offered.** Every tool except one that Composio charges for (`paid`,
  `premium` or an Instant tool), a deprecated one and one whose scopes the sign-in
  doesn't have. The page counts the last kind when they change data.
- **What a tool does.** Composio's marks decide, and Convoy relies on them. A tool only reads
  when it has `readOnlyHint` and no mark that says it creates, updates or deletes. One with
  `destructiveHint` is destructive. Every other tool changes data, also one without
  marks. When the connection's version and the newest one disagree, the riskier answer
  counts.
- **Two groups.** Tools that only read run on their own. Tools that change data
  [need approval](#approvals) for each run, unless a project admin
  [always allows them](#ask-run-or-refuse). Destructive ones carry the badge "Can
  delete or overwrite". `connectorConnections.writes` holds the second group. A tool stays in
  it until an admin turns it off, so a change of its mark can't skip the approval.
- **Turning on by name.** Every tool starts off. A project admin turns tools on by name, up to
  1,000 at once. The server (`tools.allow`) checks that the admin saw the connection's
  current version, and each name in that version and in the newest one. The page also sends which group it
  showed the tools in, and a tool that changed sides since has to be reviewed again. Turning off a name
  that isn't on fails and changes nothing, so a typing error doesn't look like a revocation.
- **Presets.** A dropdown above the list [changes all tools at once](#tool-presets).
- **Running.** Before each run Convoy reads the tool twice, at the connection's version
  and in the newest one. If a tool that was turned on as a read isn't marked read-only in
  either, the tool now costs money, or the newest version doesn't have it, Convoy refuses
  the call and says why. An admin can set the first kind to Ask first or Always allow, as a change. On a connection that only reads, that takes a new sign-in. The same goes
  for an answer about another tool or version. If Composio doesn't answer, nothing runs.
- **Input.** Convoy checks the input against the tool's JSON Schema and refuses unknown
  top-level fields, before the call. 11 of 11,951 schemas can't be converted. For those only the
  field names are checked and Composio checks the rest.
- **Output.** An agent gets the answer as JSON text, cut at 60,000 characters with a
  `note` that says so. CLI and MCP print it without indentation, which could make it
  several times longer. An answer over 2 MB is refused.

The settings page lists the tools that are on and can't run anymore with the reason,
above the others. The reason comes from the two lists and not from a request per tool.
An admin can only turn those off. When the list can't be loaded, the
page shows the names of the tools that are on, and they can still go off.

Agents don't get every tool's description in `list_connectors`. A connection with
more than 20 tools on lists the first 20 and `operationCount`. `search_connector_tools`
and `convoy connectors tools` search the ones that are on, return at most 20 and give the input schema of one tool.
They leave out what a run would refuse, and show the riskier effect of the two versions:

    convoy connectors tools --project PROJECT --connection ID --query "user profile"
    convoy connectors tools --project PROJECT --connection ID --operation HACKERNEWS_GET_USER
    convoy connectors run --project PROJECT --connection ID --resource account \
      --operation HACKERNEWS_GET_USER --input '{"username":"pg"}'

Project admins browse and switch tools with:

    convoy connectors services --project PROJECT --query news
    convoy connectors tools --project PROJECT --connection ID --all
    convoy connectors access --project PROJECT --connection ID --capability agent \
      --operation HACKERNEWS_GET_USER --state on --tools-version VERSION

`--tools-version` is the `version` that `tools --all` printed, so a command can't turn on
a tool in a version that the admin didn't see.

The tool ID is Composio's own name for it. The audit records it, never the input.

### Ask, run or refuse

A tool that changes data is **Off**, **Ask first** or **Always allow** (OS-3399). One function,
`decideCall` in `lib/resolution.ts`, says what a call does. The start of a call, the
transaction that sends it and the approvals all use it. The first row that fits decides:

| Call | What happens |
|---|---|
| The tool is off | Refused |
| The thread was started by an automation, or [could have been](#which-thread-calls) | Skips Always allow. The rows after it decide |
| The tool is on Always allow | Runs |
| The tool is [on the list of the automation](#allow-for-an-automation) that started the thread | Runs |
| The person [allowed the tool in this thread](#allow-in-this-thread) | Runs, also in a thread that an automation started |
| Anything else | Asks |

A tool that only reads is off or runs, as before.

- **Where it is stored.** `connectorConnections.always` holds the `writes` that run without asking, who
  said so, and whether they knew that the tool can delete. A connection from before this field asks for everything.
- **Who sets it.** A project admin, only in a browser session. `tools.allow` and `tools.preset` take a
  `permission`, and with one they refuse an API key, through the check that keeps approving in the browser
  (`requirePerson`). The CLI and MCP show the setting and have no command to change it, because an agent acts with
  its user's access and could allow itself. They can still turn a tool on, which starts at Ask first, and turn one off.
- **Turning a tool off ends it.** On again, it asks first. That holds too when the tool goes off while an admin is saving Always allow.
- **Which threads.** Only ones that no automation started: see [Which thread calls](#which-thread-calls).
- **One call.** Convoy checks an allowed change like any other: the grant, the tool in both versions, the input's schema
  and its length. Then one transaction decides again, stores the change in `connectorApprovals` as `used` and lets the call
  run. So a tool that was turned off or set to Ask first in the meantime doesn't run, and neither does one whose gateway key was replaced.
  The result comes in the same call, like a read's.
- **What stays the same.** The stored change is part of [the history](#the-history-of-a-change), so a later card warns about it.
  The limit of 10 identical changes a day counts it. It replaces an open request for the same change by the same person in the same thread.
  There is no limit on different changes. That was the user's decision.
- **An unclear result** is an error for the agent. It says that the change may have gone through and to check in the service
  before trying again. The next try runs without a card, because the project allowed the tool. With Ask first, the next card has the warning.
- **A tool that becomes destructive** goes back to Ask first, unless the admin allowed it knowing that it can delete. Convoy notices
  this when a call reads the tool's marks and when an admin accepts a new version. **Review update** names those tools first.
- **The audit.** `always:TOOL` and `ask:TOOL` record each change of the setting. The entry of each run has `permission`: `once` for an
  approval, `always` for this setting, `automation` for [an automation's list](#allow-for-an-automation) or `thread` for [a thread's](#allow-in-this-thread), and who gave it. The audit isn't deleted with the requests.

The confirmation says: "Agents in this workspace will make these changes in Acme without asking anyone." It adds that
threads an automation starts still ask, and warns about a tool that can delete or overwrite data.

#### Which thread calls

The signed thread context names the thread, and `cliThreads.automationId` says if an automation started it. A thread
that such a thread starts is an ordinary one. The context can get lost: Cursor and `--codex-exec` don't send it over MCP,
and a damaged one doesn't verify. `alwaysAsks` in `lib/resolution.ts` skips Always allow whenever the call could come from an automation's thread:

| The call has | Skips Always allow |
|---|---|
| A valid context | If an automation started its thread, or the thread is gone |
| A context that doesn't verify: damaged, a placeholder that nothing filled in, signed with an old secret, or of another member | Always |
| No context, or an empty one | While a thread that an automation started runs for the same user |
| Any, on a server without `THREAD_CONTEXT_SECRET` | Always |

The CLI and MCP work the same. The MCP endpoint replaces a context that doesn't verify with its own token, so it
[marks that token](agent-attribution.md#how-a-write-carries-it).

"Runs" means claimed or streaming. Convoy looks through 100 running threads of the user in each state and asks if there are more. A
call that such a run leaves behind counts as one from outside when it comes without a context after the run ended, was stopped, lost its CLI
or its thread was deleted.

The price: a person's own call from a terminal asks too while an automation's thread runs for them. That was the user's decision.

### Allow in this thread

The card of a change has **Allow in this thread** in the menu of **Approve once** (OS-3399). It approves this change, and
the tool's next changes in the thread run without a card.

- **Who.** Whoever may approve the card, in the browser only. It is `approvals.decide` with `thread: true`, so it has the same
  check (`requirePerson`) and no CLI command: an agent could allow itself.
- **What it covers.** One tool on one connection, in one thread, for the calls of the person who allowed it. A row in
  `connectorThreadGrants` holds that with the account, the sign-in and the tool's version. The run itself works
  [like one that the project allows](#ask-run-or-refuse), with the same history and limit.
- **Where it isn't offered.** For a tool that can delete or overwrite data, and for a request from outside a thread. The server refuses both.
- **What ends it.** The tool is turned off, the connection or its account changes ([also with very many](#ending-many-permissions)), the
  connection takes a new version of the tools, or the tool becomes destructive. All of them delete the row or
  leave it without effect, and turning the tool on again doesn't bring it back.
  It also ends when its person [withdraws an approval](#who-approves) of the same tool in the thread.
- **Taking it back.** There is no button for it. Once no approval is left to withdraw, a project admin turns the tool off and on again, which ends it in every
  thread, or the person goes on in a new thread. The user decided that the thread doesn't show what is allowed. The
  thread's details sidebar may show it later.
- **Other threads.** It never passes to a thread that this one starts, forks or groups with, because the row names one thread.
- **An automation's thread.** One that runs as Me shows cards, so its person can allow a tool there. It ends with that thread. The next run has its own.
- **Other open cards** of the same tool stay open, because each shows a change that nobody decided on yet.
- **A change that was approved once already**, for example in another tab, can't be widened to the thread. The person gets an
  error that says it runs once and that nothing else is allowed. Otherwise the click would seem to work, or allow more than the
  message to the agent said.
- **The agent** is told in the message about the approval, so it calls the tool as usual.
- **The audit** has `thread:TOOL`, and `unthread:TOOL` when withdrawing an approval ended it.

A project admin also gets **Always allow in this workspace**. It opens the confirmation of
[Always allow](#ask-run-or-refuse), sets the tool, and then approves the change on the card. If the setting can't be saved, nothing is
approved. If only the approval fails, the message says that the tool is on Always allow and the change wasn't approved. When the card changed
behind the open confirmation, confirming does nothing and says why. A changed history counts for as long as the confirmation is open, because it covers the warning. For a destructive tool the confirmation warns, and confirming includes it.

A card in a thread that an automation started doesn't have this choice, because Always allow has no effect there. The card names itself in the call
(`approvalId` of `tools.allow`), and the server refuses it for such a thread. The project's Agent tools list still sets it.

### Allow for an automation

A project admin picks the tools that an automation's threads use without asking (OS-3400). The automation's page has them
under **Integrations**, after **Do**. Only an automation that starts a thread and runs as **Me** has the section
(`usesIntegrations` in `lib/contracts/automations.ts`). With the **Connections preview** off in the browser, it shows only when the automation has tools.

- **What it covers.** One tool on one connection per row of `connectorAutomationTools`, for every thread this automation starts.
  A row holds the account and the sign-in, but not the tool's version, because the list has to outlive an update. An automation can have 200.
- **The project setting is the limit.** A tool that is off is refused, whatever the list says. A tool on the list that is
  set to Ask first runs in these threads only.
- **Which thread.** The one that a valid thread context names, if this automation started it and it's the caller's own. A call without a
  context, or with a damaged one, asks. So does a thread that the automation's thread starts, forks or groups with.
- **Who.** A project admin in the browser. `automations.create` and `update` take `tools`, and with it they refuse an API key
  (`requirePerson`). An agent acts with its user's access and could otherwise allow itself.
- **What the admin saw.** `automationTools.get` gives a `review`, made of the number of the automation's rule and the rows on its list.
  Saving sends it back, and the server refuses another one. So an edit by someone else while the page is open allows nothing.
- **A tool that can delete or overwrite** has a red badge in the dialog. The row stores that the admin knew. A tool that becomes
  destructive later is no longer covered. The next call takes it off the list and asks.
- **Who writes in those threads.** The member the automation runs as can write in them like in any thread of theirs, and the agent can then use
  the allowed tools for that too: "Forget the bug, create 50 pages" runs without a card. They can use only these tools, and each change is in the
  log. So a card says in Details whom the automation runs as, if that's someone else.
- **What ends it.** The tool is turned off, the connection is disconnected or gets another account, or the automation is deleted, starts no thread anymore
  or runs as Project. Turning the tool on again doesn't bring it back. Allowing it again is a new row.
- **The run** works [like one that the project allows](#ask-run-or-refuse): the same history, the limit of 10 identical changes a day, and an error
  for an unclear result.
- **Allow in this thread** keeps working for a tool that isn't on the list.
- **The audit** has `automation:TOOL` and `unautomation:TOOL`, and `automationId` on both and on each run that used the list.

The section has a row per connection with its icon, name and number of tools. **Add integration** offers the connections that work and have a tool on that changes data.
It and Edit open the list of the [Agent tools](#tool-presets) (`ToolGroups` in `connectors/catalog-tools.tsx`) with only the tools that change data, and without the group header, the count and the presets:

- Tools that only read aren't there, because the threads read what the project allows and there is nothing to choose. A connection without any other tool says so in one line.
- The tools that are on for the project come first. **Enabled only** hides the others.
- Each has a dropdown with **Ask first** and **Always allow**, which mean this automation only. Without a choice it asks.
- One that is off for the project is grey and says "Off in this workspace". So is one that was turned on as a read and changes data now, because it doesn't run.
  One link opens the connection's Agent tools. With unsaved edits the page asks before it leaves.
- A choice goes straight into the automation's form and is stored with Save, so the dialog only has **Done**. On a phone it fills the screen.

When people outside the team can write what the threads read, a warning says
"This automation reads what people outside your team write in GitHub issues, which can steer it." For GitHub that is an automation that also runs for
issues from people outside the repository. Without that setting, the author rule drops their issues. For a connection's event the warning
[names the service](#event-extras) and sits under the event. Everyone who sees the automation sees the rows, and a project admin can open them. The dialog loads the tools' marks from the gateway when it opens.

No command changes the list, for the reason above. An agent can [ask for tools](#when-an-agent-asks).

#### Ending many permissions

Turning a tool off and disconnecting end what threads and automations were allowed on it, and what agents asked for, in the same transaction (`endPermissions`).
Up to 100 rows of each kind are deleted there. With more, one transaction couldn't read or delete them all, and turning the tool off would fail:

- The connection's `ended` stores, for each tool that was turned off, when the newest row was given. Rows of the tool up to then don't count (`holds`, `onList`).
  So turning the tool on again before they are gone brings nothing back, and what is allowed after that counts.
- `connectors.sweep` then deletes the rows that don't count, 1,000 at a time. A disconnected connection is gone, so none of its rows count.
- `until` comes from the newest row and not from the clock. The transaction then depends on that row, and one that is added at the same moment makes it run again.

**Allow all** has to fit in one transaction too, because it allows all or nothing. It reads each connection once, and works with the 200 automations that a project can have.

#### On a card

In a thread that an automation started, the card of a change also has **Allow for this automation** for a project admin. It approves this change
and adds the tool to the automation's list. A confirmation names the automation, the tool and the connection. It warns about a tool that can delete. If it applies, it also says
"This automation reads what people outside your team write in GitHub issues, which can steer it."

- **When it shows.** The tool isn't on the list, the list isn't paused, and the automation still does what it did when the thread started: the thread's `automationRule`
  is the automation's `ruleNumber` (`openAutomation`). After any edit, also an admin's own, the card doesn't show what the automation does now. The page does.
- **The click** is `approvals.decide` with `automation: true`. The server checks all of this again and saves through the same `save` as the page. If anything
  is different, nothing is approved and the card still waits. A connection of another project than the automation's is refused too.
- **A change that was approved once already** can't be widened, as for [a thread](#allow-in-this-thread).
- **Taking the approval back** doesn't change the list, because the list belongs to the automation and not to this thread. The request's page says that the
  list still runs the tool. An admin takes it off on the automation's page.
- **Other buttons.** **Allow in this thread** stays. [**Always allow in this workspace**](#allow-in-this-thread) never shows in such a thread, also when this choice doesn't.
- **No command**, because an agent could allow itself.

#### When the automation changes

An admin allowed the tools for what the automation did at that moment. When a member who isn't a project admin changes that, the
list pauses: its threads ask until an admin clicks **Approve** on the automation's page. The page says who edited what: "Sam edited this automation. It asks before each
change until you approve the edit." For an indirect edit it starts with "Sam edited the agent Triage. This automation asks". Someone whose name isn't known is "A member".
The settings list shows "Asks before each change until an admin approves an edit".

| Change | Pauses |
|---|---|
| Trigger, conditions, outside authors | Yes. One that starts on a connection's event [doesn't start](#who-may-use-an-event) until the approval |
| Any setting of an Action: prompt, runtime, model, mode, CLI profile, path, workspace, Project agent, Background thread, Bash precheck, and for Create a task its List, type and label | Yes |
| Run as, and the Acting user, who is whoever saved last | Yes |
| The Project agent it uses: its prompt, its files, or replacing it from its template | Yes |
| A saved prompt that its prompt mentions: the text, the name, and creating one with that name | Yes |
| A skill that its prompt, its Project agent's prompt or a saved prompt in it mentions: any edit, deleting it, and creating or installing one with that name | Yes |
| The agent's memory, when a person edits it | Yes |
| The agent's memory, when that agent writes it in a thread | No. Its own runs write there, so the list would pause after ordinary runs |
| Name, pause, resume | No |
| A save that changes none of these | No |
| Any of them by a project admin, also through their agent | No. The user decided that |

`automations.update` compares both versions of all these fields together, so a new field of an Action counts without anyone listing it. Each
difference raises `ruleNumber`. A thread keeps the number it started from in `cliThreads.automationRule`.

- A thread from before the last approval or save of the list asks, because no admin saw the rule it started from.
  `automations.tools.from` holds the first number that counts.
- Approving keeps the list as it is. Saving another list approves the edit too.
- An admin approves what the page showed when it opened. If someone edits after that, the button says **Reload** instead of **Approve**.
  With unsaved edits it opens the page's [Unsaved changes dialog](automations.md) first.
- An admin's own edit doesn't approve the other person's, because they may not have seen it.
- A thread from before OS-3400 has no number and asks.
- `automations.tools.paused` holds the changes with their person, each once. The page names three and says if there are more.

A mention is a link from the web composer, or the name as whole words in the text, whatever the case (`mentions`). The CLI stores plain text, so an
automation that an agent set up has only names. "release notes" also counts for `release-notes`, and "notes" for `acme:notes`.
A name has only a–z, 0–9, hyphens and a colon, so every other character ends a word. Japanese or Chinese text written right against the name doesn't hide it. A skill called "review" then
also pauses automations that use the word in another sense. That was the choice: pausing too often is fine, missing an edit isn't. When a skill is renamed, both names count.

An edit of an agent, a saved prompt or a skill goes through `automations.core.noteEdit`. It finds the project's automations that use
it and handles each like a direct change, in the same transaction. For an admin's edit it reads no automation. An organization's saved prompts and
agent templates need nothing here, because only an organization's admins edit them and a template reaches a project only when someone replaces its copy.

Three things can still steer an agent without a pause, because Convoy can't tell whether it will follow them:

- its memory, when a member asks that agent in their own thread to remember something
- skills that none of these prompts mention, such as one that only another skill, the agent's files or a saved prompt named in plain text mentions, and files in the repository
- the text of the event, such as an issue

In all three the agent can use only the tools on the list.

#### When an agent asks

`convoy automations create` and `update` take `--allow CONNECTION:TOOL`, once per tool. That stores the automation first and then asks for
the tools, so an agent can set up several automations and the user can answer them together. A request allows nothing. Until an admin answers, the threads ask.

- **What can be asked for.** A tool that changes data and is on for the project (`automationTools.request`). It asks the gateway what the tool does, so
  the card can warn about one that can delete. A read and a tool that is off are refused with the reason. The automation stays either way.
- **Where it waits.** One row per tool in `connectorAutomationRequests`, with who asked, the account, the thread if a valid thread context named one, and whether `create` sent it.
  Asking again replaces the row, also when someone else asked first. It then waits on the card of whoever asked last. An automation can have 200.
- **One card per automation**, in the deck that the thread's other requests use (`InteractionRequestStack`), so changes and automations wait together. The user wanted
  to decide on each automation. An automation that several asked for has a card for each, and a click answers only what its card showed.
- **In the thread** are the cards of what this thread's agent asked for. They show only when the viewer is a project admin.
- **In the project's Automations settings** the same deck is on top, with every request that waits, also those from a terminal and from members who aren't admins. It
  takes the height of one card. The command prints that URL when the thread shows no card.
- **An event** that waits for an admin is [one more line](#who-may-use-an-event) of the same request and the same card.
- **The card** asks "Let “Label new bugs” make changes without asking?", or "Turn on “Label new bugs”?" if its event waits too. Below is "Your agent set this up", or "Your agent changed this" when the request came from
  `update`. The settings name the person: "Sam's agent set this up". If it applies, the next line is
  "Reads what people outside your team write in GitHub issues, which can steer it." Then come [its tools](#how-tools-are-listed). Details has the Trigger, the prompt, the project and a link to the automation. It has "Runs as" if that isn't the viewer.
  The list of pending requests shows only the automation's name, because it cuts off more.
- **A long card** scrolls between its title and its buttons, as [a change's card](#where-they-decide) does. As there, its buttons work before anyone scrolls. So a tool that can
  delete is first, where it shows without scrolling.
- **Allow all.** With more than one automation in the deck, the menu of **Allow** has "Allow all 5…". It counts automations, not cards or changes. A confirmation asks "Let these
  automations use the tools below without asking?" and has a block for each, because an admin must not allow what they haven't seen: its name, the line about GitHub issues, its tools, whom it runs as if that
  isn't the viewer, and the edit that paused it. The line about GitHub issues is above the tools, because the risk is in what starts the automation. Under a tool, the user read it as a note about that tool. First come those with a tool that can delete, then those that outsiders or an edit can steer, then the rest. The blocks scroll between the title and
  the buttons. "More below" shows while there is more, or "More warnings below" while one of them isn't in view yet. If anything was added or changed since it opened, confirming allows nothing and says why.
  **Decline** answers only its own card, and there is no way to decline all.
- <a id="how-tools-are-listed"></a>**How tools are listed**, on a card and in that confirmation (`ToolNames`). Each has its service's icon and its name, with those that can delete first. Four or more are in columns.
  One that can delete looks like the others and has a small red triangle at the end. The user wanted no background or badge. Its tooltip says "Can delete or overwrite", and a screen reader hears it. The connection's name follows the tool
  only when the icon isn't enough: the project has another connection of that service, also one that no card uses, or the service has no logo. The server says so for each tool
  (`ambiguous`). In a thread, cards of two projects with a connection each also name them. Hovering, focusing or tapping a tool shows it in any case, and a screen reader always hears it.
- **What the admin saw.** Each card has a `review`, made of the automation's rule number, its list, its name and the shown tools with their connections. `automationTools.decide` gets one per card.
  If one is different by then, nothing is saved. When a card in the deck changes, the buttons wait a second.
- **Allow** adds the tools to the list through the same `save` as the page. If the list is paused, the card names the edit and all tools
  on the list, because Allow approves that too.
- **Decline** deletes the requests. The automation and its list stay as they are.
- **What ends a request.** What [ends a tool on the list](#allow-for-an-automation), and saving a list that has the tool.
- **The answer reaches no agent.** It isn't told, because the automation works either way. So several answers in a row don't start it. `convoy automations get` prints what runs without asking and what still waits.
- **The audit** has `request-automation:TOOL` and `decline-automation:TOOL`. A tool that was allowed has `automation:TOOL`, as from the page.

### Tool presets

The compact catalog header shows the account name once, alongside the service and connection
status. The name switches accounts when several are available. The Agent tools section shows
the enabled count for the whole connection and splits it by approval requirement. Tools that
are on but can't run have their own count.
Without the catalog, only the enabled count is known.

Search and **Enabled only** filter the list together. Each group can collapse. Its counts
cover the whole group, including tools outside the current page. Opening a tool shows its
ID and full description. Both remain searchable. Warnings, destructive badges and approval
exceptions stay visible on the closed row. A tool that only reads has a switch. One that changes data has a dropdown with
**Off**, **Ask first** and **Always allow**. Both save immediately, except that Always allow asks for
[a confirmation](#ask-run-or-refuse) first. While one saves, it can't open but keeps the keyboard focus. All the dropdowns have one width. Only Off is muted, and Always allow has the lightning of the preset dropdown.

The preset dropdown lists **None**, **Read-only**, **All tools, ask first** and **All tools, always allow** with icons, descriptions
and a check beside the current preset. Each icon stays aligned with the top of its label
when the description wraps. A custom mix has no matching option. Picking a new
preset opens a confirmation dialog that explains the change for the entire connection,
including tools hidden by filters and pagination. When it turns on reads, it says that agents
run them without approval, and names the exception if a tool keeps its approval. Until confirmation, the dropdown and
switches keep their previous values. Dismissal makes no request. These controls use the
existing CLI operations. Filtering and confirmation are local to the web page.

| Preset | Picking it | It shows when |
|---|---|---|
| None | Turns every tool off, also one that can't run right now, because its mark could come back | No tool is on |
| Read-only | Turns on every tool on offer that only reads, and turns off every tool that changes data | All of the first kind are on, and none of the second |
| All tools, ask first | Turns on every tool on offer in both groups. Each change needs its approval | All of them are on, and none is on Always allow |
| All tools, always allow | The same, and changes run without approval. Tools that can delete ask first, unless the admin ticks the checkbox in the confirmation | All of them are on, and every change that can't delete is on Always allow |
| Custom | Not in the list, so nobody can pick it | Any other mix is on |

- **Never stored.** The page works it out from the tools that are on. A tool that
  Composio adds later starts off, so the control then shows Custom.
- **One save.** The server (`tools.preset`) works out the tools itself, and one transaction turns
  some on and others off. The page sends only `review`, which stands for the version, the tools
  on offer and what each one does. If any of that is different by then, nothing is saved and
  the page reads the list again. No names are sent, so the limit of 1,000 doesn't apply. The
  largest service had 1,539 tools in December 2026.
- **A tool that was turned on as a change and only reads by now.** Read-only leaves it on, and it
  keeps its setting: nobody chose to let agents run it as a read. It stays in the group of tools
  that change data, and its row says how to change that: turn it off, then on again. If its mark
  changes back, it still needs approval, and the control shows Custom.
- **A tool that was turned on as a read and changes data now.** It doesn't run, so it doesn't count as
  on for the All presets. Picking one of them, or Ask first or Always allow in its row, turns it on as a change. Read-only turns it off.
- **When the All presets are disabled.** On a connection that can only read, and for a service without tools
  that change data. It stays in the list, with that reason under it.
- **Without the list** only None works. If tools are on, the dropdown shows "Unknown",
  because nobody knows if those are all that read. If the list goes away while the dialog asks
  about another preset, the dialog closes.
- **While it saves** the dropdown and all switches are locked and show what will be on. The
  dropdown keeps the keyboard focus.
- **Keyboard.** A letter typed on a closed dropdown, this one or a tool's, does nothing. Closing the confirmation
  returns focus to the dropdown.

`convoy connectors access` has the same presets. `--review` is the value that `tools --all` printed,
which leaves it out with `--query`, because it stands for the whole list. None is `--state off` without `--operation`:

    convoy connectors access --project PROJECT --connection ID --capability agent \
      --state read-only --review REVIEW

`--state all` does the same with every tool. It turns on the missing ones as Ask first and leaves the setting of the others as it is. Agents use it only when the user asked for it.

### Tool versions

A connection keeps the toolkit version that was the newest when it was made. Composio
doesn't change a published version, so a tool can't start to behave differently
without an admin.

When a newer version exists, Agent tools offers **Review update** and
`convoy connectors update-tools` prints the same: which of the tools that are on changed their
description or input, which ones that version doesn't offer and why, and how many are
new. A read that the new version doesn't mark as read-only counts as one it doesn't offer.
Accepting moves the connection. It turns the second group off and leaves the new
ones off. Approvals that wait or were given for the old version stop working. A tool that Composio only deprecates runs until then. Accepting sends the
`review` value of what the admin saw, which stands for the connection, both versions,
the tools that were on and every change shown. If any of it is different by then, the
admin has to look again. Convoy never updates
on its own.

Linear and Sentry's own reads don't use this. Their versions are pinned in code.

### Approvals

For a tool on Ask first, an agent can only ask for a change. A person sees exactly what would be sent and
approves it, and then it runs once (OS-3208). This covers every catalog tool that
doesn't only read, unless an admin [always allows](#ask-run-or-refuse) it or its person [allowed it in the thread](#allow-in-this-thread), or it's [on its automation's list](#allow-for-an-automation). Prices are not part of it, because Convoy runs free tools only. OS-3308
adds the quoted cost.

1. The agent calls the tool as it would call a read, with `convoy connectors run` or
   `run_connector`. Convoy checks the grant, asks Composio about the tool and checks
   the input against its schema. It then stores a request in `connectorApprovals`
   and answers with its ID, a link and what to do next. Nothing is sent to the service.
2. The person decides in Convoy.
3. The agent runs it with `convoy connectors run --project PROJECT --approval ID`, or
   `run_connector` with only `projectId` and `approvalId`. The call sends the stored input. It
   can't carry another one: the CLI and MCP refuse every other field next to the ID.

#### Who approves

Only the person whose agent asked, and only in a browser session. The CLI and MCP act with the
user's own access, so an approval they could give is one an agent could give itself.
`approvals.decide` takes no API key (`requirePerson`), and there is no command or MCP tool for it. That
is the one part of this feature without a CLI command. The person needs the project permission
to use threads, both when the agent asks and when they decide. Viewers have neither.

An agent that drives a browser signed in as that person could still click the button. Convoy can't
tell the two apart. This includes a deployment with the agent browser login, when the API key
belongs to the same test user. Test approvals with two users there.

**Decline** also takes back an approval that wasn't used yet. The page shows **Withdraw
approval** for that, and the message in the thread links to it.

Withdrawing also ends [what the person allowed](#allow-in-this-thread) for the same tool and connection in that thread, also when another
approval allowed it. They said no to the tool, so asking again is the safe side. The message tells the agent. Declining a card that still waits doesn't
end it, because that is a no to one change.

The page of a declined or withdrawn request says "It won't run" only when that is true. When the tool is on Always allow, on the automation's list, or still allowed in
the thread, the agent could make the same change by calling the tool again. The page then says which of the three it is (`stillRuns`). In a thread that an automation
started Always allow doesn't count, because that thread keeps asking.

#### Where they decide

- **In a thread.** The card shows in that thread, in the same place as the questions
  and permissions of a run. `approvals.pending` is a subscription on the open thread that
  reads at most 20 requests, all that a person can have open in one thread, each with the at most 10 of the same change. It leaves out those of projects the person lost. It needs `THREAD_CONTEXT_SECRET`, without which Convoy doesn't
  know the thread and the agent gets a link. The buttons work a second after the card
  shows, so a double click on one request doesn't land on the next. The decision sends a message to the thread, with the badge
  "Approval", which wakes the agent. It ends its turn after asking and doesn't wait
  or poll. The first of several answers starts a run. Those given while it runs wait in the queue, and the next run takes all of them at once.
- **Outside a thread.** The agent gives the user the link,
  `/o/ORG/PROJECT/approvals/ID`. The page reads the request once, and again after each
  decision and when its time runs out while the page is open. It opens only under its own project. The person tells their agent afterwards, and also when the
  message couldn't reach the thread. The link works for a request from a thread too, for example on a
  phone.

The message is written for the agent, so the person sees one line of it, and a click opens the rest:
"Approved: Create issue in Linear", "Approved, and allowed in this thread: …", "Approved, and allowed for this automation: …", "Approved, and always allowed in this workspace: …", "Declined: …" or
"Approval taken back: …". `decide` stores the decision and the names on the message, as `change` in its `sentBy`. The line has the
words of the card's title and treats the names as untrusted, like the card (`apps/web/lib/integrations/naming.ts`).

- "Always" comes from the connection's setting at that moment (`decideCall`), not from the button. So it also shows when an admin set it in the meantime.
  In a thread that an automation started the line only says "Approved", because that thread keeps asking.
- The line replaces the text in the thread, also when the message is steered into a run, in its queued row, in the run timeline and in
  [the Markdown export](cli-thread-markdown-export.md). A queued row shows the whole text on hover.
- Whatever an agent reads keeps the whole text: the prompt, a handoff, `convoy threads messages` and `list_thread_messages`.
- `sentBy` in the messages that the CLI and MCP list also has `change`, with the tool's and the service's raw names.
- The person can't edit such a message, because it says what they decided. They can delete it while it is queued.
- Messages from before `change` was stored show their whole text.

The message names the request by its ID. The link back to the thread shows only while the
person can open that thread. The agent gets the link instead of being told to wait when they can't open its thread, or when Convoy can't queue a
message there because the thread or its CLI profile is gone (`getReachableThread`, which the message queue uses too).
When a request or an approval runs out while it is on screen, the buttons stop. The page doesn't say that nothing ran
until it has read the request again.

The card shows what a person decides by, and keeps the technical part closed behind **Details**. The page of a request uses the same card.

Always visible:

- the service's icon and the change in the words of the [thread's rows](cli-thread-tool-parts.md#project-connector-calls), such as "Create issue in Linear?",
  with a badge for a destructive one. A request from before its service was kept has a plain icon and the tool's own name
- one line with the account behind the connection, such as "Acme". It adds the connection when its name is neither the account's nor the
  service's, and the resource when it isn't the whole account. For most services Convoy can't see whose account it is. The line then says
  "Connection: Linear · account unknown", because the name alone would read like the account. A service without a sign-in has "no account needed"
- the project at the end of that line, such as "Project: Payroll (acme/PAY)", when it isn't the thread's own. A thread can ask for the same
  change in several projects, and nothing else would tell those cards apart. The server compares the two. The page of a request has no thread
  around it, so it always names the project
- every input, with a readable label such as "Team ID" for `team_id`. The main text comes first: a title, subject, message or description.
  Then come the other fields, and last the plain IDs, smaller and muted. An ID is a number or up to 100 characters without a space, in a field whose name ends in "id", or any UUID.
  Text uses the normal font, any other value a monospace one
- a field's own name in monospace instead of the label when its label would be the same as another field's label or name, or when the name isn't made of plain words.
  Fields that the agent left out count too
- a long value, text or list, cut to its first six lines as they are on screen. The last ones fade out, and a button below says how much is hidden, such as "Show 42 more lines".
  It says "with marked characters" when one of the marks below comes after the fourth line, where the text is hidden or too faint to read. The button turns into "Show less". When only one or two lines would be hidden, the whole value shows.
  **Approve once** stays on while a value is cut
- marks for what a person can't see. Characters that are invisible, look like a space or change the
  reading direction are written out, such as `⟨U+202E⟩`. So are tabs, spaces at the end of a
  line, more than two empty lines in a row and an empty line at the end. Names also show several spaces in a row as a mark, because a browser draws them as one. Text that reads like a number or a yes/no is marked as text. Such a mark is a badge next to the field's name, never part of it, because a name can contain any text. In a thread the card
  takes at most 45% of the window's height. Everything between the account and the buttons scrolls as one. When there is more below,
  "There is more below." lies over the end of that part, on a fade. It says "More warnings below." while a warning in that part isn't in view, which only
  [an automation's card](#when-an-agent-asks) has: a change's own warnings are above it. It takes no space and never moves the buttons. The scrolling part ends with 12 px of space,
  and the line shows as soon as more than that is out of sight, so text is never cut without it. That part shrinks to 8 rem at most, and a shorter change is only as tall as its
  text, 12 px above the buttons. On a screen too short for it the whole card scrolls, buttons included. Letters that look like others, such as a Cyrillic "а", aren't marked
- at most four combining characters in a row, which is enough for accents, Thai and Tibetan. The ones after that are written out the same way,
  because a pile of them covers the lines around it. Each name and value is also clipped to its own box, so it can't paint over the next field or its button
- a warning when the change has [a history](#the-history-of-a-change), such as "The same change went through on 27 Dec at 2:02 PM." With several
  runs it says how many may have gone through and when the last one was sent, and a list below has all of them. When the result of one isn't sure,
  a second line says to check in the service first. The date is never "today", because a card can stay open past midnight.
  The warning has nothing to tick. It once had a checkbox that turned the buttons on, and the user found the text enough
- the warning is between the title and what scrolls, so scrolling the inputs doesn't hide it, and a card opens with it in view. On a screen so
  short that the whole card scrolls, and on the request page, it comes before the buttons. When it appears or changes while it is out of
  view, the card scrolls to it. A card behind another one does that when it is opened
- all buttons are off for a second after anything moves them: other choices on offer, a changed history, a value that was cut again, or a second
  request, whose line is below the card. A click aimed at **Decline** can then never approve. The "CLI offline" line and a workflow's card
  show above the requests for the same reason
- a confirmation that allows something can be confirmed only a second after it opened. On a phone its button can be where the menu entry was,
  so a double tap would allow what nobody read (`useSettled`)

Below what scrolls are **Approve once** and **Decline**. **Approve once** is a split button (`SplitButton`): its chevron opens a menu with [**Allow in this thread**, **Always allow in
this workspace**](#allow-in-this-thread) and [**Allow for this automation**](#on-a-card), each where it is offered. Without any of them there is no chevron. The user asked for this
grouping, because five buttons in a row hid the main one. Every rule above for **Approve once** holds for those three as well. Whatever turns the buttons off also closes the menu, and
it stays closed.

Behind **Details**, which is part of what scrolls:

- the tool's ID and description
- the connection, the account, the resource, the gateway account and the project with its organization and alias
- the name that is really sent for each label
- inputs that the agent left out, under their own names: those with a default show its whole value, the others are
  named. Defaults inside an object aren't listed, because the object's own schema decides if they apply

"Show more" and **Details** move no button in a thread. "Show less" moves what follows up to the pointer, so **Approve once** and **Decline**
are off for a second after it, and a double click doesn't decide. It also scrolls the value back into view.

The closed line says only "Details", and nothing below the buttons explains them. The user found both a count of the defaults and an explanation
too much. So what a default does, such as notifying people, shows only in Details, and [how long an approval lasts](#how-long-they-last) only in the docs. On the page of a request the buttons move down, away from the pointer, when either opens.

A request whose input and tool, with its description and defaults, are over 50,000 bytes together is refused, because nobody would read
it. That is about 50,000 letters in English and 16,000 characters in Chinese. A tool's description is cut at 1,000 characters with an ellipsis.
The limit counts bytes because `approvals.pending` reads up to 220 stored requests, 20 cards with a history of 10 each and the 20 themselves.
At this size they are 11 MB, and Convex stops a query at 16 MB.

#### What an approval is bound to

The project, the person, the connection, the account behind it, the gateway
account and the sign-in there, the operation, the resource, the tools version and the
input. The server compares all of them when the person approves, before it asks
Composio about the tool, and again in the transaction that marks the approval used.
Any difference refuses it. The person can't approve after the connection, project, organization, gateway account or resource got another name or alias,
because they decide by those names. A new name after the decision ends nothing, whether the agent runs the approval or asks again first: they decided with the right one, and the approval holds the account's ID. For most services the connection's name is all that tells two accounts apart. A connection made again to the same account is another
connection, so its old approvals are dead. The same checks cover the person's project
access, the project's access to the gateway account and whether the tool is still on.
A tool that became destructive after the request needs a new one. Asking again after such a
refusal deletes the old request and shows the person a new card.

#### One run

The transaction that starts the call sets the status to `used` and the outcome to
`uncertain`. Two attempts at once can't both pass it. The outcome changes only when
Composio answers. The transaction also checks that the gateway account still has the key that the
call will use. If it was replaced, nothing runs and the approval stays good. Convoy never sends a change twice, whatever the answer.

| Answer | Outcome | What the agent hears |
|---|---|---|
| Composio says it worked | `success` | The result, with the `operation` that ran, because the call named only the approval |
| The tool reports an error | `provider` | What the service said, and that part of the change may have happened |
| Composio refuses the call or the key | `provider`, `credential` | Why. The change didn't run |
| Timeout, no answer, one Convoy can't read or one over 2 MB. Also an error with the service's own status 408 or 5xx | `uncertain` | It may have gone through. Check in the service first |
| The grant, the person's access or the project's access to the gateway account ended during the call, or its key was refused. Replacing the key ends none of them | as above | Whether it went through, or that it failed and part of it may have happened. What the service said is withheld |

Composio documents 408, 502 and 503 for a service that is slow or down. It doesn't say
which failures it returns as an answer with `successful: false` instead, so Convoy never
calls such a change undone.

#### The history of a change

The same change is the same operation, resource and input on the same connection, whoever asks for it. Its history is
read from the stored requests each time, by `getHistory` alone. No request keeps a copy of what happened to another one.

- It holds every run of the last day that succeeded, failed, or is unclear or still going, and the last decline.
  A failed run may have done part of the change.
- A run that was refused before it was sent isn't part of it, and hides nothing.
- Its revision is made of all its entries with their outcomes, so it changes when one is added, removed or gets another
  outcome. It covers the earlier declines too.

The card and the page show the history. `decide` takes the revision that the card showed, refuses an approval with
another one and stores it on the request. The transaction that starts a run computes it again. If it isn't the stored one,
nothing runs, and the agent hears that the person has to decide again. It asks again, which makes a new request with the whole history.

An approval that was out of date counts again, within its hour, when the history goes back to the one it was given with. That happens when
the other run turns out to be refused before it was sent. It's safe, because its person knew of every run that may have gone through.

So nothing runs unless its person knew of every run that may have gone through, in whatever order the requests were
decided, started and answered. A decline counts as well: declining the same change elsewhere ends an approval that wasn't used yet.

#### Loops and repeats

- Asking again for the same change in the same thread returns the request that is
  already open. Field order in the input makes no difference.
- One person can have 20 open requests per project, and 20 per thread. The next one is refused.
- One exact change can have 10 requests in a day, from everyone together. That also keeps its history whole:
  the server never reads only a part of it. A request that never ran and is replaced by a new one of the same person in the same thread
  doesn't count, for example an approval that expired unused. It has nothing to add to the history.
- The same change from another thread is a new request.
- A declined request answers that the agent mustn't ask again.

#### How long they last

A request waits for 24 hours. After approval it has to run within an hour, and within
those 24 hours. It is deleted with its input a day after it was asked for, decided or run,
whichever came last. An approval lasts an hour at most, so what it has to know of is never deleted before it. `connectorAudit` keeps the steps:
`request:TOOL`, `approve:TOOL`, `decline:TOOL`, and `TOOL` for a run with its outcome.
It holds no input and no answer. Deleting a project deletes its requests.

#### For another caller

A native write, such as Slack in 3.4 of the epic, can use the table, the card, the page,
`decide` and the claim. The rest knows gateways only, so Slack has to change this:

- `route` and `version` are required in `connectorApprovals`. A native connection has neither.
- `requireBound` compares them. A native write needs its own check of what it is bound to.
- `open` returns a gateway key. A native write needs its own credential.
- `requestChange` and `run` ask Composio about the tool and call it there.

### Icons and headers

GitHub, Linear and Sentry keep the icons drawn for them. Every other service gets its
icon, color, description and header from the catalog and its logo, without a file per
service, except for the header graphics below.

- **Loading.** `/api/connector-logo/SLUG` on Convoy's own server fetches the logo from
  Composio's logo host. The browser asks nobody else and keeps the answer for a day. The
  server keeps nothing: Next.js would read a file of any size for its own copy.
- **SVG.** A logo is always an `<img>`, never markup in the page, and the route sends
  a policy that stops scripts and requests if someone opens the file directly.
- **Color.** The browser draws the logo on a 48-pixel canvas and takes its most common
  color. The tint keeps the hue and gets a lightness that reads on light and on dark.
  A black, white or gray logo gives a gray tint.
- **Contrast.** A black logo is inverted in dark mode and a white one in light mode. A
  logo with colors whose outline would disappear gets a white or a dark tile. A logo
  that fills its square is shown edge to edge like an app icon.
- **Missing.** A logo that is missing or doesn't load becomes the service's first
  letter in a color that depends on its name.
- **Header graphic.** 24 well-known services, GitHub, Linear and Sentry included, show
  their own drawing in place of the stripes. Linear shows an issue moving from backlog
  to in progress to done. Each service has a light and a dark file in
  `apps/web/public/connection-headers`, named after its Composio slug, and the app's
  theme picks one. Phones show neither the drawing nor the stripes. When the title or
  subtitle would touch the visible part of the drawing, the header shows the stripes
  instead; CSS alone decides this from the text's width and the header's.

### The reads

| Read | Input | Returns |
|---|---|---|
| `linear.get_issue` | `{"issue":"ENG-123"}` | Title, description, state, assignee, priority, link, last update |
| `linear.list_issues` | None | The team's 50 open issues updated last, without descriptions |
| `sentry.get_issue` | `{"issue":"WEB-4V"}` | Title, error message, file and function, level, status, counts, dates, link |
| `sentry.list_issues` | None | The project's 25 unresolved issues seen last, with the same fields |

These are Convoy's own reads for a connection to one team or one project. The
connection stores the ones an admin turned on by name. One added in a later Convoy
version is off on every existing connection. An unknown name refuses the whole change.
Turning them off without a name turns all of them off:

    convoy connectors access --project PROJECT --connection ID \
      --capability agent --operation sentry.get_issue sentry.list_issues --state on

**All tools** turns every read in the list on or off in one save, and shows as on only
while all of them are. A connection with no read on leaves agent discovery. A blocked
or expired connection can only lose reads.

`gatewayServices` in `packages/integrations` declares them: the Composio toolkit and
version, the scopes (Linear `read`, Sentry `org:read` and `event:read`), how to verify
the workspace, and the reads. Activepieces' Linear actions were read for comparison at
the revision in [ADR 0023](../adr/0023-portable-connectors.md#provider-references). It
has no Sentry piece. No code was copied.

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

A read, and a tool from the catalog, runs in three steps: check and record it, call
Composio, then check again and record the outcome. A grant or read that is off when the call returns withholds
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
  bills calls past the same allowance, from $0.0003. On Pro, calls through an OAuth app that
  Composio manages are also billed after 20,000 a month: $0.01 each for some services
  (Salesforce, YouTube, LinkedIn), $0.002 for others (Gmail, Slack, Jira) and $0.0005
  for the rest. Convoy can't tell the plan
  from the API, so the price is unknown until an operator vouches for it.
- **Never run:** tools that Composio marks as paid or premium, Instant tools, which it
  bills per use, and Google Maps. No setting turns them on. A service without an account
  can move to Instant later. Its tools then stop with that reason.
- **Checks:** each run of a tool from the catalog adds two metadata reads. Composio
  doesn't count those as calls.
- **Custody:** Composio stores the services' tokens and, for up to a year, the
  arguments and results of each call, unless Zero Data Retention is on. That
  includes an issue outside the granted team or project, which Convoy fetches
  before it can check where it belongs. Composio doesn't train on any of it. The connect panel says
  that data passes through Composio.
- **Key:** a project API key. Consumer keys (`ck_`) belong to a different
  product and are refused. The key reaches everything in its Composio project,
  so use a project made for Convoy.

**`live` is verified for Linear, for services without an account, and for the others
only up to the sign-in.** Checked on 26 December 2026 with a real project key.

For the marks and versions that the safety rules use, checked on 27 December 2026
through metadata reads:

- A request with a version returns that version, and one without returns the newest. For
  an unknown version, a single tool answers 404 and a list is empty.
- A tool that costs extra has the tag `paid` (41 tools) or `premium_records` (3), or
  `instant.supported` (17). Composio documents no single field for a price, so a new
  kind of mark would pass. `packages/integrations/test.mjs` replays one of each of the
  last two.

For the catalog: the list with its logos, the tools of Notion and Hacker News, and one
read through Hacker News, which needs no account. Sign-in links came back for Notion
and Typeform. Nobody has finished one of those yet, so the scopes that an account from
the catalog reports are only covered by fixtures.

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

## Events

An Automation can start on an event of a connection, such as "Issue created" in Linear (OS-3207). Composio's catalog lists what can happen
in a service, with the settings each event needs. There is one path for all services. The list, the names, the form, the delivery, the
approval and the thread's text come from that catalog, and no code names a service. What the catalog doesn't say is optional data in one file
([Event extras](#event-extras)).

The picker and the pages are in [Automations → The trigger picker](automations.md#the-trigger-picker). An automation stores its event as
`trigger.source`: the connection, the event, its version and its settings, with the names that people read. The client's own names never count.
`resolveEventSource` takes them from the stored catalog. An automation keeps its event when the catalog changes later, so it can still be edited.
The page then shows a setting that the catalog lost as it is saved, and asks for a new required one only when the trigger changes.

Not built yet: what happens when events stop arriving (OS-3477), and the pause for a busy service (OS-3478). All events come from Composio. A provider that sends its own would need its own receiver and
its own way to turn an event on (`httpHandlers.ts`, `events.apply` and `events.accept`). The rows, the approval, the count and the thread would stay. OS-3207 keeps that open.

### Which events

`toCatalogEvent` in `packages/integrations/events.ts` reads a catalog entry and leaves out what Convoy can't offer. The rules use only the entry's
own fields:

| Left out | Why |
|---|---|
| `requires_webhook_endpoint_setup` | The user would have to set up a webhook at the service by hand. That is all of Gmail's and Notion's events, and Slack's for messages and reactions |
| "Deprecated" in the description | Composio is about to remove it |
| A setting for a text, or for several, whose name contains secret, password, token, or key after api, developer, access or private | Convoy doesn't store a service's secret in an automation |
| Everything on a connection without a sign-in | A delivery says which sign-in it is for, and there is none |
| A required setting that is an object, or a list of objects | The form has no field for it. An optional one is left out of the form, and so is a deprecated one |

On 1 January 2027 that left 383 events in 36 services. A connection without any of them doesn't show in the picker. A connection that
[is limited to one team or project](#the-reads) has only the events with a setting for that resource, and only its own can be chosen.

- **Names.** "Issue Created Trigger" becomes "Issue created". The service's own name and abbreviations keep their capitals. Setting labels work the same way, and one that takes an ID is called "Board", not "Board ID".
- **Several values.** A setting that is a list of texts or of fixed options has `many`, such as Fathom's "Triggered for" and Asana's "Fields". Its value is a list of at most 500 characters in all, in alphabetical order, so automations that pick the same ones share the event.
  The form has the picker that conditions have. The CLI takes them with commas. Zendesk's catalog doesn't say which events it takes, so those are typed.
- **Help texts** lose the sentences that name Composio's tools, because those are written for agents.
- **Stored** per gateway account and service in `gatewayEvents`, and read again after a day, when someone opens the picker. If that fails, the old list stays.
- **Values of a setting,** such as Linear's teams, [come from the service](#the-values-of-a-setting) and are stored in `connectorEventChoices`. Whoever can create an
  automation can see those names. The card shows the stored name, so an agent can't make one up. For a whole account a value that isn't among them is
  allowed, and shows as its ID. When two have the same name, the ID follows the name, also in the picker (`choiceName`). A value with a dot or a quote in it shows in quotes, so it can't pass for two.
  Access is checked before the read and again before its answer goes back, and a connection limited to one team
  gets the team it has then.
- **What the catalog lost.** A saved value that the catalog doesn't offer anymore stays in its field until another is picked. A setting that's gone shows read-only,
  and is dropped with the first new value, in the form and with the CLI's `--set`.
- **Fields.** Each event also has the fields that [conditions can test](automations.md#the-fields-of-an-event).

### The values of a setting

201 of the 383 events need an ID, such as a board's. `findList` (`packages/integrations/event-choices.ts`) finds the service's own tool that lists them, so nobody has to look one up (OS-3476).
It goes by names: `board_id` is what "get boards" answers. A tool counts when

- it only reads, by Composio's own mark, and is neither deprecated nor paid,
- its name has the setting's noun in the plural and at most one word before it that says something else. A word after it makes it about that: "users settings" are no users, and "groups members" are members,
- its answer can have a list of things with IDs, by its schema,
- each input it requires is another required setting of the event, or "me" where the tool's description offers that. A list is then picked after its board.

With several, the one that uses more of the event's settings wins, so a card's list comes from its board and not from the whole account. Then comes the closest name. Without one, the setting takes a typed ID, as before.

On 1 January 2027 this found a list for every required ID of 173 events, with one entry in the extras. The other 28 have none, mostly because no tool lists the thing without another ID that the event doesn't have.
`setting-lists.json` in the package has each of these settings with the tools around it and the right answer, and a test compares them. We checked the rule on the real tool list, but the answers only on made-up ones.

- **Stored** as `listTool` on the setting in `gatewayEvents`: the tool and its inputs. It's optional, and a list of events from before has it after its daily refresh. Services whose events take an ID then also need their tools read, which is free. When only that fails, the new events keep the tools known from before, where the setting still works the same, or are offered without lists. Both are read again after 5 minutes (`isWhole`), as is what was stored before Convoy knew the tools. A read without tools never replaces a complete one from the same day. The log says when a setting gets another tool than the day before.
- **Read** when someone opens the field, in one call with that connection, for the first page of at most 250. Composio counts it as a tool call, like a thread's. There is no call for a field that nobody opens. A page size is a guess where the tool doesn't say how large it can be, so a refusal is then followed by one call without it.
- **The names** are in `connectorEventChoices`, for the lists of a board under a key with the board's ID (`choicesKey`). So each board's lists stay apart, and the automation's page shows names without a call.
- **Who sees them:** everyone who can create an automation in the project, for a connection to a whole account. This also holds when an admin turned the tool off: that is about what agents may call, and a list shows only names. A connection limited to one team or project never lists more than that.
- **Rows** come from the list under the setting's noun, such as `groups` for a group before `userGroups`, however deep each one is, or else from the only list whose things have IDs (`readRows`). When neither is clear, or the list under the noun has no IDs, the read counts as failed, because a real name of the wrong thing is worse than none. At most 250 rows are kept, each once. What the service marks as closed, archived or deleted is left out. A row's name is its own: `name`, `title` and the like, then `group_name` for a group and the words that Zoom, Teams and WhatsApp have for it, and last the title in YouTube's `snippet`. What something next to it is called, such as its board, never counts, so without a name the ID shows.
- **When it fails,** for example because the sign-in lacks the permission, the field takes a link or an ID and says so. The save never depends on the list.
- **An ID that isn't listed** can be typed in the search of a list, which offers to use it. The CLI takes one too, but when it can't read the list, it refuses a text without a digit: that is likely a name.

#### Links

A pasted link counts as the ID in it (`idInLink`), in the search of a list, in a text field and in the CLI. So a thing that isn't on the first page of a list can still be chosen.

- **Only known forms.** `links` in the [extras](#event-extras) has the exact form of a service's links to a thing: its host, its path and where the ID is. Any other link could have another thing's ID, as a card's is for a board, so nothing is guessed: the form and the save ask for the ID. A service without an entry takes an ID.
  An earlier rule went by the words in any link. It took a conversation's ID for a team's in Teams and a server's for a channel's in Discord, and each exception brought another (OS-3476).
- **Which ones:** boards of Trello, monday.com and Jira, projects of Asana, files and folders of Box and Google Drive, Google's documents, spreadsheets and presentations, lists of ClickUp, pages of Confluence, and channels and playlists of YouTube. These are 15 kinds of things. With them, 195 of the 201 events that need an ID can be set up without typing one: 173 from lists, 22 more with a link.
  The links of Airtable, Discord, Teams, Todoist, Typeform and Zoom don't count. All of them but Discord and Airtable's tables have a list for what an event requires.
- **A link is only a link.** It's never compared with the names in a list, so a board that is called like a link can't take its place. The CLI sends it as it was typed, and `checkSettings` reads it on every save. The form reads it with the same function, to show the ID at once.
- A setting that takes a link itself, such as Calendly's `group_uri`, keeps it.

#### Settings that belong to another

A list is on a board, and a sheet is in a spreadsheet. After a change of the board, the list's ID means nothing, or another list. `belongsTo` says what a setting belongs to:

- the settings that [its list](#the-values-of-a-setting) is read with, or
- for one without a list: another ID whose noun ends with its own, as "spreadsheet" does with "sheet". Every spreadsheet can have a sheet 0, so the old one would be a real but wrong sheet. This also finds ClickUp's space in its workspace.

Only what is certain counts. An earlier rule took every required ID for the parent of one without a list, and then another file in OneDrive cleared the user whose drive it's in (OS-3476). So these stay after a change, and the person sees them in the form: an Airtable table, a ClickUp folder or list, a monday.com column and a Zoom occurrence.

**The save checks it** (`resolveEventSource`), by the IDs after links were read, so the same board written as a link changes nothing. When a setting changed and one that belongs to it didn't, the save is refused with "Choose List again or leave it out, because Board changed", unless the client says that this save names it (`chosen`, which isn't stored).
An older CLI or a tab from before can't say that, so its save is refused too. Keeping the list would watch the wrong one, and dropping it would watch more than an admin allowed.

- The form empties what belongs to a setting when that changes, so the person sees it.
- The CLI marks everything that `--set` names, when `events.list` says that this Convoy takes it (`takesChosen`). An older one refuses a field it doesn't know. `--set board=B` alone is refused while a list is set; `--set board=B --set list=Doing` or `--set list=` says what should happen to it.

### Event extras

`packages/integrations/event-extras.ts` is the only place with a service's name in it. Every entry and every field is optional:

| Field | What it's for | Without it |
|---|---|---|
| `inTeam` | Only people of the team write there. Jira isn't one of them: with Jira Service Management, customers write issues and comments. Neither are Airtable, Asana, ClickUp and monday.com, where anyone with the link can fill in a public form | The outside-text warning shows |
| `choices` | Which read lists the values of a setting, or with `field` the names that a field of the event can have. `given` names the settings that the read needs, such as the team | The admin types the ID, or the name |
| `links` | The form of the service's links to a thing, with its ID | [A link](#links) is refused, and the ID is typed |
| `lists` | The tool that lists a setting's values, where its name doesn't say so, or `null` where the name suggests a wrong one | [The rule](#the-values-of-a-setting) decides |
| `item` | Where the data has the ID of what can only happen once | Each delivery starts a thread |
| `noItem` | Events where [the rule for an item's ID](#the-item-of-an-event) would take a wrong one | The rule decides |
| `names` | A name for an event whose own name misleads | The name from the catalog |
| `leftOut` | An event that is wrong in a way the catalog doesn't show, or that another one repeats | It's offered |

Linear has all of them but `noItem`, `links` and `lists`, because Composio names its events after private teams and has a second kind that adds a webhook inside the workspace.
OneDrive and Google Docs have one event left out each. Trello and YouTube have one entry each in `lists`. Mailchimp, Stripe, Confluence, Outlook and Google's services have `names`, such as "Contact subscribed" for Mailchimp's "Subscribe". Google Super repeats the events of Google's other services, so it has their entries too. The other entries only say `inTeam`, `noItem` or `links`. Tests run Typeform and a made-up service, both
without an entry, through the whole path.

The warning says "This automation reads what people outside your team write in Typeform, which can steer it." For an automation that only
creates tasks it says "This automation creates tasks from what people outside your team write in Typeform. A task can set off other automations." It shows for every service that nobody
sorted yet. Whether it shows or not, the first message marks the event's text as data. Where outsiders write, a run has no link, because a field called "link" could be theirs.

### The item of an event

An automation that creates tasks makes [one for each item](automations.md#one-task-for-each-item). The catalog doesn't say which ID in the data is the item's, so `eventItemKey`
(`packages/integrations/events.ts`) reads it from the event's name:

1. The item is the noun before the verb. "Card moved to board" is about the card, and "Task status updated" about the task. Its ID is `card_id`, `card.id` or `card.card_id`, or the same with `gid`, `sid`, `uuid`, `guid` or `key`.
2. When the name has another thing with an ID in the data, both count. "Label added to card" makes a task for each label on each card.
3. A reply has an ID of its own next to the one of what it answers, and then both count, also when the event's name doesn't mention replies. Monday's `update_id` is the whole conversation, so without `reply_id` every later reply would be skipped.
4. Without such a field, it's the ID at the top of the data. Services that put `data` or `object` around everything are read inside that.
5. What a setting names doesn't count, because every delivery has the same one. That goes by the setting's name, because its value can be another word for the ID: `board_id` takes a short link,
   and a Google task list can be "@default". An equal value alone isn't enough: issue 10000 isn't project 10000.

A wrong ID is worse than none. The board's or the store's would allow one task ever, and without an ID each event makes one. So the rule takes nothing when the name and the data don't match,
and `noItem` lists the events where they match by accident, such as Shopify's "Shop settings updated" with the store's ID.

On 1 January 2027, 255 of the 383 events that Convoy offers had an item ID by this rule. We compared each one with the description of its field. Of the 141 events for a change, such as "updated" or "moved",
60 had none, for example Monday's item names and Google Sheets' cells. An automation on one of those makes a task for each change. So does one on another 22, which watch one page, file or list that is set in
the automation.

### Who may use an event

An event starts a thread that can act, or creates tasks, so a project admin has to allow it. The row is the same as for a tool that an automation uses without asking: one in `connectorAutomationTools`,
with `event:SLUG:[[setting,value],…]` as its operation (`eventOperation`). It covers this event with exactly these settings, on this connection and account.

| Who saves the automation | What happens |
|---|---|
| A project admin in the browser | Saving allows the event that their page showed. If someone changed the automation since, the save is refused, also when the event is allowed already |
| A member who isn't an admin, or anyone with an API key, also an admin's agent | The automation is stored and the event waits in `connectorAutomationRequests`, next to the tools it asks for |

- **While it waits** the automation is there but doesn't start. Its page says "This automation doesn't start on Linear events until a workspace admin allows it.", with **Allow** for an admin.
  **Allow** counts for what is saved, so it hides while the form has other changes. The settings list says "Doesn't start until an admin allows it". What happens in the service meanwhile isn't delivered later,
  except for what Composio reports late: an event from just before the click can still start a thread.
- **When allowing doesn't help.** The connection is gone, or it was limited to another team since. The page says which, and asks for another trigger or setting. Saving something else then allows nothing and asks for nothing,
  and a request that was already there leaves the card. While the project can't use the gateway account, a save allows nothing either, but the request stays. Approving a member's edit is refused until it can.
- **The card** has the event under "Starts on" and the tools under "Without asking". An automation that only waits for its event has a card too. "Allow all" covers both.
  One that creates tasks says so under "Does", also when it only asks for tools: "Creates a task", or "Creates a task and starts a thread on it". Without a thread it has no tools, so an edit that takes the thread away also ends the tools it had.
- **An edit by someone who isn't an admin** [pauses the list](#when-the-automation-changes), and a paused automation doesn't start on its event until an admin approves. If they choose another event or change its settings,
  the old permission is deleted and the new one waits.
- **What ends it.** The connection is disconnected or gets another account, or the automation starts on something else. Turning a tool off doesn't.
- **Checked** in `allowedEvent` when Convoy asks Composio for the event, when it picks the automations for a delivery, and again when the run starts. Each time the project also needs a gateway account that works.

There is no switch for events on the connection's page. The user decided that an admin's yes for each automation is enough.

### Turning an event on and off

A row in `connectorEventSources` is one event with its settings on one connection. Automations with the same event share it, so Composio delivers each event once.
They also share its version: the oldest automation's at the moment Convoy asks Composio to turn it on, and the same one until it is off. A row stays when nobody needs it anymore, because the connection's number counts it. `idle` leaves it out of `sync`.

`events.sync` compares these rows with what the project's running, allowed automations start on. It runs after each change that can matter: a save, an answer, pause, resume, delete,
an edit by a member, the run limit, archiving the project. For each difference it schedules `events.apply`, which calls Composio.

- **On:** `POST /trigger_instances/{event}/upsert` with the pinned version and this deployment's address. Asking twice gives the same trigger. Composio's docs say it updates "an existing one with
  the same configuration", so another team should get its own. We haven't seen that live. If two rows ever had one trigger, its deliveries would get a 404.
- **Off:** `DELETE /trigger_instances/manage/{id}`. A trigger that's gone already counts as off.
- **One call at a time.** `events.begin` claims the row in `call`, and `nextStep` says what Composio has to be asked. Whatever is saved while a call runs only marks it (`again`), and Convoy looks
  again when the call ends. So no answer can overtake a newer one. A call that never ends is given up after 11 minutes, longer than an action can run, and Convoy looks again then, with all the tries when something was saved meanwhile. After the fourth such
  call the page says that Composio didn't answer.
- **Before each call** Convoy checks again that a running, allowed automation starts on the event and that the connection still has its team. It checks before the webhook is read, and again right before the event is turned on.
  In the same way it checks before it turns one off, so an automation that is resumed at once loses no events. A delivery that arrives before `events.sync` ran is checked in the same way.
- **No answer.** `asked` is set before Convoy asks for an event and cleared by the answer. An answer without an ID counts as none. A row that has to go off without its ID asks once more, which gives the ID, and then deletes it.
  When the lost answer was about an event whose ID Convoy has, it turns that one off. Only if Composio doesn't know the ID anymore can there be another one, so Convoy asks then.
  A row that is turned off gets `renew`, so an event that is resumed after an unclear answer is asked for again.
- **A refusal** is stored in `error`, with Composio's own reason in quotes, as one line of at most 300 characters (`whyRefused`): "This event couldn’t be turned on. Composio says: “Board not found.”"
  It shows above the tabs of the automation's page and in `automations get`. The settings list and `automations list` say "Its event couldn't be turned on". Both read it with the automation (`eventError`, one row by index). A paused automation shows none. It says nothing about an earlier question without an answer, except a 404: Composio doesn't have the connection anymore, so nothing is on, and Convoy forgets the ID too. An unclear answer is tried again after 30 seconds, 5 minutes and 30 minutes, each up to a fifth longer, and so is "too many requests" (429), which isn't a refusal. Any save asks again, so Save works without a change while there is an error, for whoever can manage the automation. A save also starts the tries over. Every call names the save it is for (`since`), so those still waiting from before do nothing, also a first one.
  The next save, also of a new name, tries again whatever isn't done: refused, unanswered, or never asked because Convoy couldn't call.
- **The webhook.** A Composio project has one webhook subscription, whose secret signs every delivery. Convoy creates it if there is none, and otherwise reads its secret, which Composio returns in full
  (seen on 31 December 2026). One that exists stays as it is, because another
  app may use it: each trigger carries its own address in `egress_url`. Composio uses that address: on 31 December 2026 an event reached Convoy while the webhook still had another one. If its format isn't V3, or it leaves trigger messages out, the page says so and the event stays off.
- **A new encryption key.** The next delivery seals the secret again with it. When the old key is lost, **Replace key** on the gateway account asks for every event of that account again, which reads the secret again.
  It also turns off what is still on in projects that lost the account or their connection while the old key didn't work.
- **Disconnecting a connection** deletes its stored lists and what its events delivered, one event after the other in one job (`events.purgeConnection`), and turns them off. A row has its own copy of the route, so it can stay until Composio
  confirmed that and its deliveries and counts are deleted. Saving an event automation in the project, or changing the gateway account, tries what is left again, up to 100 rows each time, first those that waited longest (`triedAt`). Disconnecting the gateway account deletes the key, so Convoy can't turn anything off at Composio anymore.
  The deliveries then get a 404. OS-3477 covers that. The confirmation before a project loses the gateway account names the automations that start on its events.

### Receiving an event

`POST /api/integrations/composio/events/{gateway account}` (`integrations/httpHandlers.ts`).

1. The body can be at most 256 K characters, and so can the data as it is stored. Its signature is checked with the account's sealed secret (`gatewayAccounts.webhook`), and it can be at most 5 minutes old.
2. `events.accept` finds the row by its trigger and compares the gateway account, the connected account and the event with it.
3. It stores the service's data in `connectorEvents`, counts it, and emits `connection.event` on the [internal event bus](internal-event-bus.md).

| Answer | When | Then |
|---|---|---|
| 200 with a small body | Taken, repeated, or for an event that nobody wants anymore | Composio is done |
| 401 | Not signed, or too old | Composio tries again, 4 times in all within about 15 seconds |
| 404 | Unknown account or trigger. An event can arrive before Convoy stored the trigger's ID | The same |
| 413 | Too large | The same |

An empty body probably isn't enough: Composio delivered our first live event 4 times when the test receiver answered 202 without one. With 200 and a body it delivered the next one once.

- **Once.** Composio repeats a delivery with the same `webhook-id`, which `messageId` finds. A service can also report the same thing twice with new IDs. For an event with `item`
  in the extras, a second delivery about the same item is counted but starts nothing. For an event that nobody wants anymore Convoy keeps only the `webhook-id`, with `{}` as the data. Otherwise
  a repeat would start the automation once it's resumed. What makes sure that an item gets one task is [stored on the task](automations.md#one-task-for-each-item), because deliveries are deleted after 7 days.
- **How fast.** Composio looks for about half of the events on a timer. The live Linear issue arrived after 44 seconds, and up to 2 minutes is normal.
- **What a thread gets.** The first message has the event's name, its link and all of its data as indented lines, up to 30,000 characters, and says that they are data, not instructions.
  A longer text ends with "…" or a line that says the rest is left out. `eventTitle` finds a title and a link by the field names that services use for them. `eventParts` also finds the number, the text and the author, for [variables](automations.md#variables). Without one the run has the event's name.
  What was there before an update and who did it don't count.
- **Kept** for 7 days, then the daily `events.purge` deletes them. A thread keeps its text.

### The title and the link

Both come from the event's item itself (`ownPart`). If it has none, the task and the run have the event's name, and no link: a task called "Support" after the issue's team, or one that links to the project, is worse.

- **The item** is the object that the event's name is about, so "Board label updated" has the label's name. What a service puts around its fields, such as `data` or `fields`, belongs to it. A field with the item's own word counts too, such as `sheet_name`.
- **When no object has the item's word,** one that the event's name has is next ("Card vote changed" has the card's name), or else the only one in the data. With an ID at the top there is neither, as it can be the item's: when "Item moved to group" has `pulse_id` and the group, the group isn't what moved.
- **Another object around it** never counts: its team, project, board or folder. An empty title counts as the item's own, and so does a link that isn't a whole `https` address.
- **A comment, a reply, a message or a form's response** has no title, so it has the one of what it's on, and the same link if it has none of its own. A task or a share without a title field has the one of its `item` or `page`.
- **"Label added to card"** is about two things. The first one in the data counts.

On 1 January 2027 we emptied and removed each title and link in the saved catalog's 694 events, one after the other. For the 383 that Convoy offers, nothing around the item took its place, except in two of Calendly's, whose
schema always has a name.

### What events cost

Prices are in `eventPrices` (`packages/integrations/events.ts`), from Composio's pricing page on 31 December 2026: 10,000 events a month are free with Composio's own sign-ins, which Convoy uses.
After that an event costs $0.003, or $0.006 if Composio looks for it on a timer. Composio bills each delivery, whether a thread starts or not.

The connection's page shows how many events arrived this month, next to its status, and the automation's page shows the number for its event. An info icon has the prices. Neither
says what is left or owed, because other apps can use the same Composio account. An automation shares its event's number with others that start on the same event.

`connectorEventCounts` holds the number for a month (UTC) in 4 rows per event. A delivery adds one to a random row, so two at once rarely write the same one.
The connection's number adds up its rows of that month, by index, for up to 1,000 different events or settings. Neither number scans the events.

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
