# Keep provider code independent of Convoy

Use a dependency-free TypeScript workspace package for provider operations,
resource discovery, credential lifecycles and event verification. Convoy owns
the caller, connection ID, grants, encrypted storage, refresh coordination,
audit and delivery. A host can run fixtures without Convex or a gateway.
The cost is an explicit adapter for each operation's public input and result.
We accept that cost to avoid exposing provider payloads or arbitrary HTTP calls.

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
