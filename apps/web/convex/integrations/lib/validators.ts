import type { GatewayIssue, GatewayIssues } from "@convoy/integrations";
import { v, type Infer, type Validator } from "convex/values";
import type { Doc } from "../../_generated/dataModel";

import { installationHealthValidator } from "../../lib/contracts/github";
import { credentialKind, namedResource } from "../../lib/contracts/integrations";

export const connectionInfo = v.object({
  connectionId: v.id("connectorConnections"), provider: v.string(), name: v.string(),
  kind: credentialKind, resources: v.array(v.string()), operations: v.array(v.string()),
  /** What the resource IDs are called, in the same order. */
  resourceNames: v.array(v.string()),
  /** The verified external account, such as a Linear workspace. */
  identity: v.union(v.string(), v.null()),
  /** How to call the operations, when they take input. */
  usage: v.union(v.string(), v.null()),
});
export type ConnectionInfo = Infer<typeof connectionInfo>;

const nullableString = v.union(v.string(), v.null());
const nullableNumber = v.union(v.number(), v.null());
const linearIssueSummary = v.object({
  id: v.string(), title: v.string(), state: nullableString, assignee: nullableString,
  priority: nullableString, url: nullableString, updatedAt: nullableString,
});
const sentryIssue = v.object({
  id: v.string(), title: v.string(), culprit: nullableString, message: nullableString, file: nullableString,
  function: nullableString, level: nullableString, status: nullableString, priority: nullableString,
  assignee: nullableString, events: nullableNumber, users: nullableNumber,
  firstSeen: nullableString, lastSeen: nullableString, url: nullableString,
});
/** What a gateway read returns: one issue or a list, in the service's own shape. A field missing here fails to compile. */
export const issueResult = {
  one: v.union(linearIssueSummary.extend({ description: nullableString }), sentryIssue),
  many: v.union(v.array(linearIssueSummary), v.array(sentryIssue)),
} satisfies { one: Validator<GatewayIssue, "required", string>; many: Validator<GatewayIssues, "required", string> };

export const gatewayAccountOption = v.object({ gatewayAccountId: v.id("gatewayAccounts"), name: v.string() });
export type GatewayAccountOption = Infer<typeof gatewayAccountOption>;

/** `expired`: the key needs replacing. `off`: gateway calls are off, or in another mode than the account's. */
const accountHealth = v.union(v.literal("connected"), v.literal("expired"), v.literal("off"));
/** Blocked in one project: it lost access, or the account was disconnected. */
const health = v.union(...accountHealth.members, v.literal("blocked"), v.literal("disconnected"));
export type GatewayHealth = Infer<typeof health>;

export const managedConnection = v.object({
  ...connectionInfo.fields,
  native: v.union(v.boolean(), v.null()),
  agent: v.union(v.boolean(), v.null()),
  supportsEvents: v.boolean(),
  health,
  /** The external account's own ID, so two connections to one account can be told from two that share a name. */
  identityId: v.union(v.string(), v.null()),
  /** What the connection may be granted, when the grant was read at sign-in. */
  options: v.array(namedResource),
  /** Admins only: the gateway account the connection runs through. */
  route: v.union(gatewayAccountOption, v.null()),
});
export type ManagedConnection = Infer<typeof managedConnection>;

/** One project connection for organization admins: whether it works, never what it reaches (docs/specs/connectors.md#organization-overview). */
export const connectionOverview = v.object({
  /** `github-<installationId>` for GitHub, which two projects can share. */
  connectionId: v.string(),
  project: v.object({ projectId: v.id("projects"), alias: v.string(), name: v.string() }),
  provider: v.string(),
  name: v.string(),
  health: v.union(...health.members, ...installationHealthValidator.members),
  /** Null when it wasn't recorded or the user is gone. */
  connectedBy: v.union(v.object({ name: v.string(), avatarUrl: nullableString }), v.null()),
  /** The gateway account it runs through; null for a direct connection. */
  route: v.union(gatewayAccountOption, v.null()),
});
export type ConnectionOverview = Infer<typeof connectionOverview>;

export function toConnectionInfo(
  row: Doc<"connectorConnections">,
  operations: string[],
  usage: string | null = null
): ConnectionInfo {
  const { _id, provider, name, kind, resources } = row;
  const names = new Map(row.options?.map((option) => [option.id, option.name]));
  return {
    connectionId: _id, provider, name, kind, resources, operations, usage,
    resourceNames: resources.map((id) => names.get(id) ?? id),
    identity: row.identity?.name ?? null,
  };
}

export const gatewayAccountInfo = v.object({
  ...gatewayAccountOption.fields,
  provider: v.literal("composio"),
  identity: v.string(),
  keyHint: v.string(),
  health: accountHealth,
  projects: v.array(
    v.object({ projectId: v.id("projects"), alias: v.string(), name: v.string(), enabled: v.boolean(), connections: v.number() })
  ),
});
export type GatewayAccountInfo = Infer<typeof gatewayAccountInfo>;

/** What stops in one project when it loses a gateway account. */
export const gatewayImpact = v.object({
  connections: v.array(v.object({ connectionId: v.id("connectorConnections"), name: v.string(), provider: v.string() })),
  automations: v.array(v.object({ automationId: v.id("automations"), name: v.string(), paused: v.boolean() })),
});
export type GatewayImpact = Infer<typeof gatewayImpact>;
