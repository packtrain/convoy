# Project connectors

For planned gateway support, follow [ADR 0024](../adr/0024-connection-routes.md).
Discovery groups methods by service. Settings list named connections. A gateway
account alone grants no service access. The reference connector and GitHub
flows below do not require a gateway.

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
Only the settings UI manages credentials. This keeps secrets and privileged setup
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
