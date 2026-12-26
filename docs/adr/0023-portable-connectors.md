# Keep provider code independent of Convoy

Use a dependency-free TypeScript workspace package for provider operations,
resource discovery, credential lifecycles and event verification. Convoy owns
the caller, connection ID, grants, encrypted storage, refresh coordination,
audit and delivery. A host can run fixtures without Convex or a gateway.
The cost is an explicit adapter for each operation's public input and result.
We accept that cost to avoid exposing provider payloads or arbitrary HTTP calls.

[ADR 0024](0024-connection-routes.md) covers services available through multiple routes.

## One account, independent permissions (OS-3183)

Activepieces `action/action.ts` defines a runner. `trigger/trigger.ts` defines
separate enable, disable and run hooks. Neither definition tells Convoy who
may use a saved account. Keep those decisions in the host. A native view can
call the provider's site reader with an empty action map. A tools-only provider
can publish a read without a view. A declared event creates no subscription.

Convoy stores each permission on the connection and checks it alongside the
resource ceiling. A missing permission means off, even for older test accounts.
Admins must opt back in once. This prevents a new provider capability from
silently granting access and avoids copying secrets or synchronizing two grants.

## Service connections and gateway accounts

Projects own named service connections, their resources and their permissions.
The organization overview of those connections stays read-only. Personal
identities stay private.

Organizations own gateway accounts. Organization admins manage credentials
and project access in separate gateway settings. This lets projects use one
billing account while each project authorizes its own services. Convoy enforces
[gateway access](0024-connection-routes.md#gateway-access-v1) outside the
portable package. Spending caps are a [V2 proposal](0024-connection-routes.md#gateway-spending-v2-os-3306).

Convoy owns one directory, account switcher and detail shell. Providers supply
their own content in Convoy. Neither UI nor transport policy belongs in the
portable package. Agents use Convoy CLI/MCP regardless of upstream transport.

Only explicit connection references establish Automation dependencies (active
and paused). Recent activity requires successful operations, timestamps and
recorded attribution. Never count permissions, key changes or settings edits.
When available, show active dependencies separately from distinct threads in
the last 30 days before disconnect. Until then omit both sections.

## Provider references

We reviewed [Activepieces at a12c58d8f22b](https://github.com/activepieces/activepieces/tree/a12c58d8f22b/packages/pieces).
`framework/src/lib/action`, `property/authentication`, `property` and `trigger`
pair typed inputs with runners, authentication and trigger hooks. Keep typed
operations but leave forms, schedules and delivery to the host. The community
`google-search-console` piece illustrates site selection and date validation.
Its webmasters scope covers writes. Ask for read-only scopes for reports.
HubSpot's `deal-stage-updated` poller handles stage entry even if the deal
has since moved. Preserve event identity and distinguish entry from current
state. The `linear` piece's `issue-get`, `issues-list` and `issues-search` actions
return whole records. Ours return fixed fields and check the granted team.
There is no Sentry piece. Never share polling cursors across accounts. No code, assets, runtime
or license dependency came from any of these.

GitHub setup derives its AES-GCM key from the GitHub client secret. Rotating
that secret must not disable unrelated accounts. Use dedicated versioned keys
for new credentials. Bind service connection ciphertext to the provider,
project and connection ID. Bind gateway credential ciphertext to the provider,
organization and gateway account ID.

GitHub keeps its current format and refresh lease. The local connector needs
no lease because it refreshes without I/O in one transaction.
Real OAuth providers need a lease and conditional commit around the external
call. Evaluate oauth4webapi for the first real authorization code exchange.
