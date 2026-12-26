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
connection belongs to the project, and there are no organization-level ones. Search and filters survive the round
trip through `?connection=ID`. A stale or foreign ID never opens a substitute.
Switch between accounts of the same service from the breadcrumb, keeping
the supported tab. Use a popover on desktop and a bottom drawer on phones.
Keep the desktop service list at its V3 height even with few results. On
phones, open service selection, setup and site selection in bottom drawers.
GitHub's repository picker is the exception: the GitHub page shares it, so it
stays a dialog bounded to the viewport, with a scrolling list.
Offer Add connection in an empty project, after a search misses and on an
unavailable link. Keep Clear filters and Back to connections as recovery actions.
Inside each empty-state panel, place up to two service shortcuts below the actions. GitHub
starts its repository setup (below). Reference opens setup directly when available.
Show authentication type for the fixture: it has no remote account identity
or health probe. Automatic OAuth refresh is not an expired account. Show
read failures and recovery instructions, not invented health or usage.

In a development or test deployment, a project admin opens Settings → Connections,
names a reference account, chooses simulated OAuth or an API key and grants one
or both discovered resources. OAuth has North and South. The API key fixture
has South only. Names are unique within a project ignoring case.
Renames leave grants untouched. Resource edits must match the selection at
the time the form opened. Reopen the form after a conflict.
The form locks its fields while a save is pending.
Editing a grant or rotating a credential keeps its connection ID. Disconnect
deletes the credential and grant. Reusing the name never restores an old binding.
Organization and personal owners cannot grant access yet.

Native viewing and agent reads start off, including on rows with no permission
fields. Project admins use `convoy connectors permissions --project PROJECT`
or Settings to inspect accounts. `convoy connectors access --project PROJECT
--connection ID --capability agent --state on` changes one permission at a
time. Use `native` for viewing and `off` to revoke. Native reads require an
admin's browser session. Agent reads require project view access and explicit
permission. Both recheck the same resource grant on every read. Revocation
removes the account from agent discovery without changing native access.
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
  ignoring case. Convoy asks the gateway who the key belongs to and stores that
  identity, the encrypted key and its last four characters. No project starts
  enabled.
- **Replace key** checks the new key against the stored identity and refuses
  another account's key. Connections and project access don't change. A new or
  replacement key is stored only if `COMPOSIO_MODE` is still the mode it was
  checked in.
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
can add an account or replace a key, but keys stored earlier still work. Blocked and Expired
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
refuses the whole save and the admin reviews the new list. This check covers
connections, not Automations.

Every call names the organization, and the server refuses an account that
belongs to another one.

Every change is in `gatewayAudit` with its actor and the projects it enabled or
disabled. `connectorAudit` covers the connections. Neither holds keys.

`convoy gateways add` and `rotate` read the key from a masked prompt, `--stdin`
or `--from-env NAME`, never from an argument. There is no MCP tool: an agent has
no reason to manage an organization's credential.

## Composio

Linear is the first service. A project admin picks it in Add connection. One
panel shows **Connect via** with each account enabled for the project, or the
only one inline. There is no Native entry until a native Linear adapter exists.
With no enabled account the panel says to ask an organization admin and names no
account. It says that Convoy asks for read access only. **Connect Linear** goes
straight to sign-in through the selected account. Cancel returns to the page and
filters the panel opened on. After a sign-in the search and filters are gone:
the return address passes through Composio, so it doesn't carry them.

1. Convoy creates a setup that lasts 30 minutes, belongs to that admin and is
   bound to that account. It asks Composio for a sign-in link that requests
   Linear's `read` scope only.
2. The return address is built on the server. It names the account and carries a
   secret that only the browser finishing the sign-in receives. The secret works
   for that admin until the setup ends. Without the secret, an admin could send
   the link to someone else and connect that person's Linear.
3. On return, Convoy asks Composio about the exact authorization the setup
   started, never the ID in the URL, then reads the Linear workspace and teams.
   A cancelled or incomplete return reopens the panel on the same account. One that Composio
   doesn't report as limited to `read` is refused.
4. The setup must belong to the project on screen, since a project alias in the
   return address can be reassigned. The admin reviews the verified workspace,
   names the connection, picks one Linear team and decides on agent reads, which
   start off.

Connecting Linear has no CLI command or MCP tool: a person has to sign in and
agree in a browser. The CLI runs, lists, permits and denies the connection after
that.

An abandoned setup and a disconnected connection delete the authorization at
Composio and ask it to revoke the Linear token. This is best effort: a failure
is logged and the connection is already gone in Convoy. Convoy skips it when the
gateway account is disconnected or calls are off, and it fails when the key
expired. The confirmation says when to
remove the sign-in in Composio by hand.

The team list is a snapshot from setup, up to 100 teams. A team created later
needs a new connection. The Connection tab names the account and where data
goes. Only admins see the route. Agents see the service, workspace and teams.

### The read

`linear.get_issue` takes one issue ID such as `ENG-123` and returns its title,
description, state, assignee, priority, link and last update. The workflow is an
agent picking up a task that names a Linear issue.

    convoy connectors run --project PROJECT --connection ID --resource TEAM_ID \
      --operation linear.get_issue --input '{"issue":"ENG-123"}'

Convoy checks that the issue belongs to the granted team and otherwise answers
as if it didn't exist. Only Linear's error for a missing issue counts as that.
Any other refusal, such as another missing entity, says that the request was
refused. Convoy sends a fixed query through Composio's documented
`LINEAR_RUN_QUERY_OR_MUTATION` tool, pinned to a reviewed version, because the
dedicated issue tool doesn't document a team ID to check. The query is never
taken from input, and the token can only read.

A read runs in three steps: check and record it, call Composio, then check again
and record the outcome. A grant that is missing when the call returns withholds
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
- **Custody:** Composio stores the Linear tokens and, for up to a year, the
  arguments and results of each call, unless Zero Data Retention is on. That
  includes an issue outside the granted team, which Convoy fetches before it can
  check the team. Composio doesn't train on any of it. The connect panel says
  that data passes through Composio.
- **Key:** a project API key. Consumer keys (`ck_`) belong to a different
  product and are refused. The key reaches everything in its Composio project,
  so use a project made for Convoy.

**`live` is unverified.** The client and the fixture follow Composio's API
reference. No real response has been checked, above all the shape of tool
output, `requested_scopes`, Linear's not-found message and how Composio extends
the return address. Record one sanitized response per call and replay them in
`packages/integrations/test.mjs` before turning it on.

`COMPOSIO_MODE` controls dispatch. Unset, nothing is dispatched and settings can
still disconnect. `live` calls Composio, and by setting it the operator confirms
that the Composio plans of every organization on the deployment don't bill per
call. Convoy has no read limit yet, so don't set it where organizations the
operator can't vouch for add their own accounts. OS-3306 covers spending. An
account works only in the mode it was added in. The other mode shows its
connections as Blocked and never calls or revokes for it. `fixture` answers from
a local fixture and works only where the reference connector does. Its keys look
like `demo_acme_1234`, and the middle part is the account identity.
## GitHub

Each GitHub App installation with repository links in the project is one
directory row (OS-3200). The links are the source of truth: no connector
account, credential copy or new grant. The row ID is `github-<installationId>`,
so a stale or foreign ID opens Connection unavailable, never another account.
The row shows the account login, "App installation", the active repository
count and health: Connected, Importing, Sync failed, Unavailable when the
deployment has no GitHub App, or Disconnected once every link is retained.
Search matches every listed repository name, retained ones included. GitHub
rows count as native viewing on while a repository is connected and have no
agent reads.

The detail page uses the shared breadcrumb, switcher and tinted hero. It lists
the installation's repositories first: active and retained links with Sync
again, a confirmed Disconnect repository, and Delete now, as on the GitHub page.
Its sync line and Manage on GitHub link follow the list. The sync line counts
only importing repositories, and says so when a first import failed. The ···
menu disconnects every repository of this installation only. Show Issues and
Your GitHub account sit below. The personal account never affects sync, and
linking it returns to this page with the directory's search and filter.
Without the App, the page explains that an operator must restore it and keeps
only the Convoy-side actions: disconnect and Delete now. Sync again, the synced
check, Add repositories and Your GitHub account need the App and are hidden.

Project admins start `beginSetup` with a `returnTo`: the page they are on,
search and filter included. `beginSetup` keeps it only when it is an app path.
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
