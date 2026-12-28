# Bind each named connection to one account and one route

Convoy can offer broad coverage through optional gateways such as Composio
and hosted Treg while building native integrations where demand warrants it.
Self-hosters must be able to use native connectors with both gateways disabled.
Customers supply their own credentials. Verify each upstream operation, its
terms, scopes, data handling and price before offering it. For tools from a gateway's
catalog, the checks under [What a connection allows](#what-a-connection-allows) replace
that review. Activepieces is a
design reference, not a runtime dependency.

Keep the [portable TypeScript framework](0023-portable-connectors.md) in this
repo and independent of Convoy so it can move out later. Convoy owns settings,
authorization, encrypted credentials, refresh coordination, audit and Automations.

## What the administrator connects

- **Service** is what the user looks for, such as Linear. Show it once in
  Add connection. Offer only compatible methods. Recommend native when it
  meets the need. Skip the method picker for a single choice, but still show
  who receives data and what access is requested. V2 adds what it can cost.
- **Connection** is a named authorization for one external account or workspace.
  List every connection separately. A project can use several accounts for
  the same service. Warn only when the external identity matches a verified
  account in this project. A matching label alone is insufficient. Allow both
  connections and keep their grants separate.
- **Route** is how Convoy reaches that account: directly, through a specific
  gateway account, or later through a managed upstream MCP server. Show the
  route to admins. Do not offer methods that have no working adapter.
- **Gateway account** belongs to the organization and holds its credential
  for an intermediary. An organization can have several accounts with the
  same gateway. Each gateway-backed connection stays bound to the account
  used to authorize it. Key rotation must preserve that identity.

Projects own their service connections. The organization overview of those
connections shows only permitted metadata. Personal accounts, including
GitHub identities, stay private. Never use them for a project run.

## Gateway access (V1)

Organization admins connect a gateway once. New accounts start with no
project access. An admin explicitly enables each project. Project admins can
select only accounts enabled for their project. They authorize each service
separately. Gateway access reveals neither the credential nor another
project's connections, resources or grants.

V1 has no budgets, so it never spends. Dispatch only an operation that is free
on this deployment. Deny a paid one, and deny one whose price
Convoy can't know. An operator opts in to live calls, because Convoy can't
read an account's plan. See [the spec](../specs/connectors.md#composio).

Before revoking access, show the affected connections and their active and
paused Automations. Revoking one project removes the account from its picker
and blocks calls and event deliveries for that project's dependent connections.
Disconnecting the gateway account applies the same rule across all projects.
Work already queued is checked when it runs, so it is blocked too.
Keep blocked connections visible on their original route. Disconnecting one
service connection leaves the gateway account and other connections intact.

A replacement key must open the same upstream account. Reject any other key,
because every connection's upstream authorization lives in that account.

## Gateway spending (V2, OS-3306)

This is the proposal OS-3304 reviews. None of it is built. The organization
admin sets a monthly cap on the account and one for each project on it.
Track monthly spend in USD per gateway account and per project on that account.
All of a project's connections through the account count toward its project
cap. All projects count toward the account cap. Before a paid call, reserve
the quoted cost against both caps atomically. Block the call if the price is
unknown or either budget cannot cover it. Reaching a project cap leaves other
projects' allowances intact. Reaching the account cap stops paid calls for all
projects on that account. Separate service fees fall outside these caps.

## What a connection allows

Distinguish provider support from project grants. Enable native product views,
agent operations and incoming events independently, within selected resources.
New capabilities start off. GitHub can show repositories and PRs without a
tool catalog. Linear could render tickets and separately allow agent reads.
Neither example implies a gateway supports those features.

Agents call Convoy CLI or MCP. A locally installed MCP server is outside
Convoy's control. Publish Convoy's own operations such as `linear.get_issue`
only where input, result, scope and side effects match. Give different behavior
a distinct contract. Never expose a raw proxy. Keep upstream secrets and payloads
out of agent discovery and logs.

A gateway's catalog can be offered without a review of each service. This replaces
the rule "Never mirror a gateway catalog automatically" (decided 27 December 2026,
OS-3364). Reviewing about 200 services by hand would have kept most of them out, and
the accepted cost is that an agent can read everything the connected account can. OS-3208
added the tools that change data, on the same day.
These limits come with it:

- The admin is told so before the sign-in, and that a separate account with limited
  access is safer. Convoy asks for read-only scopes where the service has them and
  says when it doesn't.
- A tool that the gateway marks as read-only and not destructive runs when an agent calls
  it. Any other tool needs a [person's approval](../specs/connectors.md#approvals) for each
  run. Tools that cost extra aren't offered. The server checks when a tool is turned on
  and again before each run.
- Only a person approves, in the app. The CLI and MCP can ask and run what was
  approved, never approve, because agents use them with the user's own access.
- A sign-in that only reads is never widened. Access to change data takes a new sign-in
  that the admin chooses.
- Every tool starts off, and a project admin turns it on by name. A tool that appears
  later is off.
- A connection keeps the tool version it was made with until an admin accepts a newer
  one.
- A connection limited to one resource never gets these tools, because Convoy can't
  hold them to it. Granting the whole account takes a new connection.

The mark is the gateway's own claim. If a tool is wrongly marked read-only, it could change
data without an approval where the sign-in allows changes.

Ask which named connection to use when several match. Save project, connection,
resource and operation IDs, not labels. Recheck the binding and grants at execution.
Renaming is safe. Losing access, hitting a limit or timing out must never send
the request down another route. That could expose data, charge twice or repeat
a write. Record an uncertain outcome as uncertain, never retry it blindly, and
audit every run against its connection. V2 also reserves spend before dispatch. For writes, require single-use
approval for the exact actor, project, account, route, operation, target,
payload and quoted cost.

Bind each Automation trigger to one source connection, resource and event.
Verify delivery, check event permission, durably accept and deduplicate before
dispatch through the [internal event bus](0021-trigger-events-arrive-on-the-internal-event-bus.md).
Do not subscribe the same workflow to the same source through two routes.
Show configured subscriptions separately from observed agent activity.

## When a native route becomes available

Offer a migration review, never an automatic switch. Authorize the new account,
verify identity and compare resources, grants, operations, costs and affected
workflows. Test compatibility before the admin explicitly rebinds selected runs
and subscriptions. Avoid overlapping deliveries and invalidate old approvals.
Leave incompatible or unselected bindings on their original route. A stable
operation name alone is not consent to change where data goes.
