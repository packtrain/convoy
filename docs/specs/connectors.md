# Project connectors

In a development or test deployment, a project admin opens Settings → Connectors,
names a reference account, chooses simulated OAuth or an API key and grants one
or both discovered resources. OAuth has North and South. The API key fixture
has South only. Names are unique within a project ignoring case.
Renames leave grants untouched. Resource edits must match the selection at
the time the form opened. Reopen the form after a conflict.
The form locks its fields while a save is pending.
Editing a grant or rotating a credential keeps its connection ID. Disconnect
deletes the credential and grant. Reusing the name never restores an old binding.
Organization and personal owners cannot grant access yet.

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
