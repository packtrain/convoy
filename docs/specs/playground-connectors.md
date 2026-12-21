# Connectors playground

OS-3164 previews the OS-3099 settings design at `/playground/connectors`.
The playground index links to both rounds. They use in-memory fixtures only.
Refresh resets the demo. No credentials, provider requests, CLI commands or
production settings are involved.

Switch between Convoy project and OpenSana organization settings. Browse and
filter providers, choose a simulated account, name a connection and restrict
resources. Open a row to adjust access, reconnect or confirm disconnection.
Organization admins choose selected projects or all current and future projects.
The project shows inherited connections separately. Project overrides may
narrow access but cannot change the organization's credentials or grants.

Keep the editor title and actions visible while the body scrolls. Resources,
agent tools and project access have separate tabs with selection counts. Long
lists support search without clearing selections. The HubSpot demo exercises
all three long lists.

## Split-view alternative

At `/playground/connector-layouts`, OpenSana organization settings and Convoy
project settings have separate connection lists. The project can restrict tools
on shared connections but cannot change organization grants or credentials.
On small screens the editor replaces the list. Use standard underline tabs
without metrics at every width. Put Disconnect and its inline confirmation
beside the connection identity. Show the scope and name in one heading.

GitHub previews organization installations, project repository sync and a
personal account per organization. Sharing an installation makes repositories
available for project authorization, not readable by default. Simulate the
admin check before adding a repository. Personal disconnect stops writes as
the member without affecting sync. Keep PR and issue settings separate.

List connected repositories only. Each row has a compact menu to disconnect
that repository. Choose repositories opens a searchable multi-select during
setup and editing. Keep changes local until Save. Link to GitHub installation
settings and simulate refresh without losing selections. Shared installations
remain limited to the organization's grants. Use Empty demo to preview each
scope without connections and Reset demo to restore the fixtures.

Add connection sits at the right of the page header. The picker has a category
rail on desktop and a horizontal category strip on mobile. Search by service or
task and use the arrow keys and Enter to choose a service. Results scroll
independently. Setup shows a compact list of accounts with no gaps between rows.
Back preserves both filters. Expired connections show a secondary Reconnect button
with Disconnect in its chevron menu. Keep one divider above the personal account.
Access matrix
lets an organization admin compare and change project grants across accounts.
Start with 12 organization connections. Search either axis and page through
four connections at a time, keeping project names and column headers visible.
All-project grants include future projects and lock individual cells until
the admin switches to selected projects. Changes apply immediately to the demo.
The original dialog version stays available separately.

## V3 · Directory & detail (OS-3164)

At `/playground/connector-directory`, help people find the right account and
change it without affecting another. Keep both older prototypes. See the
OS-3099 design brief `x973z2vdn34rfdhjr904chvt1n8mfz8v` for the rationale.

Each named connection has a directory row and a stable URL fragment. Open
its full page directly. The last breadcrumb shows the connection name. Make
it an outlined switcher only for multiple accounts of the same service in
this project. Open the picker in a bottom drawer on mobile and an anchored
popover on desktop. Preserve the tab.
Use a large service mark, subtle brand tint and compact lists. Give GitHub
repository controls, HubSpot deal stages and Linear issue previews. Show only
supported tabs. List configured automations including paused ones separately
from successful activity. Show agent names only when recorded. Disconnect
shows active automation impact and distinct threads over the past 30 days.

At `/playground/connector-overview`, organization admins can search and filter
project-owned connections by project, service and health. Show who connected
each account and when it was last used. No personal accounts, organization
grants or inherited access. Keep personal GitHub identity separate from sync.
Changes last for the current page session. No CLI or real authentication:
this is a visual prototype.
