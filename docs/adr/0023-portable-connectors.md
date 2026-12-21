# Keep provider code independent of Convoy

Use a dependency-free TypeScript workspace package for provider operations,
resource discovery, credential lifecycles and event verification. Convoy owns
the caller, connection ID, grants, encrypted storage, refresh coordination,
audit and delivery. A host can run fixtures without Convex or a gateway.
The cost is an explicit adapter for each operation's public input and result.
We accept that cost to avoid exposing provider payloads or arbitrary HTTP calls.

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

## Project ownership and settings (V3)

Projects own named connections. The future organization overview is read-only.
Personal identities stay private. An installation grants no other project access.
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
state. Never share polling cursors across accounts. No code, assets, runtime
or license dependency came from either project.

GitHub setup derives its AES-GCM key from the GitHub client secret. Rotating
that secret must not disable unrelated accounts. New connections use dedicated
versioned keys and authenticate the provider, project and connection ID with
the ciphertext. GitHub keeps its current format and refresh lease. The local
connector needs no lease because it refreshes without I/O in one transaction.
Real OAuth providers need a lease and conditional commit around the external
call. Evaluate oauth4webapi for the first real authorization code exchange.
