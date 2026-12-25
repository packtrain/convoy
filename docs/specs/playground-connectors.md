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

## Gateway accounts and services exploration, OS-3209

At `/playground/connector-gateways`, use V3's project directory and full-page
details. Keep search, service filtering, Expired only, stable URL fragments and
the breadcrumb switcher. Show the route on each named connection. List gateways
enabled for the current project below its connections. Label external
resources by service. Linear teams belong to the connected Linear workspace. Convoy access uses projects.
The Connection tab shows the destination and links to the gateway credential.

Add connection follows the existing split-view picker. Keep the category rail,
account counts, arrow keys, Enter and Escape. On phones use a bottom drawer
with a horizontal category strip. Search 240 mock services by name, task or
method. Show each service once. Keep the search and category on Back.
The first 12 services use familiar names. The remaining 228 are fictional.

Select Linear to open a single Connect panel. Connect via lists Native and
each compatible gateway account enabled for the project. Use a provider mark,
the account name and its external identity in both the trigger and the menu.
Describe direct access for Native and flag expired keys. Show a sole option
inline. Show the selected route and service destination. Connect Linear
simulates sign-in directly. Keep the selected route on
denial or Back from review. Show the verified workspace after sign-in. Allow
switching to a different demo workspace from duplicate review.
Use the shared Input and Select controls with full-width
fields, 8 px between labels and controls and 20 px between groups.
Keep optional guidance in info popovers beside labels. Show access changes,
blocking conditions and disconnect warnings without requiring a tap.

A missing or expired credential links to OpenSana settings. A denied
authorization can be retried. Verify the service identity before warning about
duplicates. Require a distinct name and explicit confirmation to keep both.
Review one resource and independent grants, initially off. Keep the warning at
the top and the action visible while the body scrolls.

This demo explores organization ownership without changing the production
permission model or the read-only V3 overview. In OpenSana, add a gateway,
enter a demo API key and choose which projects can use the account.
Use the same branded header as connection details. Place Disconnect in the
header menu. Give Account name and API key separate full-width rows and show
only the saved key suffix. Keep each project on one line with its connection
count and access switch. Show linked service icons when space allows.
Save the account and project access together.
Expand project counts to inspect dependent connections. Defer gateway usage,
pricing, caps and spending history to OS-3304. Keep V1 focused on access.

No project starts enabled on a new account. Revoking a project blocks its
existing bindings and removes that route from its picker. Other projects keep
their connections and grants. Each project authorizes services separately.
A replacement key keeps the original account identity. Before disconnect,
separate active and paused automations
from historical thread counts. Keep dependent connections blocked on their
original route. Never fall back, migrate or merge grants. Removing a single
connection leaves its siblings alone.

Use Empty demo or Catalog error to try recovery. Reload resets the demo.
All support and authorization results are illustrative. This
visual exploration has no CLI command, backend, real secrets or provider calls.
