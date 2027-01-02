import type { CatalogTool, GatewayIssue, GatewayIssues, ToolEffect } from "@convoy/integrations";
import { v, type Infer, type Validator } from "convex/values";
import type { Doc } from "../../_generated/dataModel";

import { automationActionKindValidator, automationChange, automationTriggerValidator } from "../../lib/contracts/automations";
import { installationHealthValidator } from "../../lib/contracts/github";
import { alwaysAllowed, approvalStatus, approvalTool, callOutcome, catalogEvent, chosenTool, credentialKind, namedResource, sealedCredential, serviceAccess } from "../../lib/contracts/integrations";

export const connectionInfo = v.object({
  connectionId: v.id("connectorConnections"), provider: v.string(), name: v.string(),
  /** The service's name, when it comes from a gateway's catalog. */
  service: v.union(v.string(), v.null()),
  kind: credentialKind, resources: v.array(v.string()), operations: v.array(v.string()),
  /** How many operations are on. The list for agents leaves some of a long one out. */
  operationCount: v.number(),
  /** The listed operations that change data. Each run of one needs a person's approval, unless it is in `always`. */
  writes: v.array(v.string()),
  /** The listed operations that change data without asking, except in a thread that an automation started. */
  always: v.array(v.string()),
  /** What the resource IDs are called, in the same order. */
  resourceNames: v.array(v.string()),
  /** The verified external account, such as a Linear workspace. */
  identity: v.union(v.string(), v.null()),
  /** How to call the operations, when they take input. */
  usage: v.union(v.string(), v.null()),
});
export type ConnectionInfo = Infer<typeof connectionInfo>;

/** "Linear". A connection with Convoy's own reads has no name for its service, only its ID. */
export const toServiceName = ({ access, provider }: Pick<Doc<"connectorConnections">, "access" | "provider">) => access?.name ?? provider[0].toUpperCase() + provider.slice(1);

/** What can start an automation on one connection. */
export const connectionEvents = v.object({
  connectionId: v.id("connectorConnections"), name: v.string(), provider: v.string(), service: v.string(),
  /** People outside the team can write what its events say. */
  outsiders: v.boolean(),
  /** A save can say which settings it names (`chosen`). A CLI can't tell an older Convoy, which refuses that. */
  takesChosen: v.literal(true),
  /** Null when they couldn't be read. */
  events: v.union(v.array(catalogEvent), v.null()),
});
export type ConnectionEvents = Infer<typeof connectionEvents>;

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

/** An account's encrypted key and what it is bound to. It is opened in the action that calls the gateway. */
export const gatewayKey = v.object({ gatewayAccountId: v.id("gatewayAccounts"), sealed: sealedCredential, binding: v.string(), keyVersion: v.number() });
export type GatewayKey = Infer<typeof gatewayKey>;

/** Why a tool that is on can't run anymore. `unmarked`: turned on as a read, and not one now. `dropped`: only a newer version stops offering it. */
const toolProblem = v.union(v.literal("unmarked"), v.literal("paid"), v.literal("gone"), v.literal("dropped"));
export type ToolProblem = Infer<typeof toolProblem>;
/** Everything but a read needs a person's approval for each run, unless an admin allowed it for good. `destructive` can delete or overwrite something. */
export const toolEffect = v.union(v.literal("read"), v.literal("write"), v.literal("destructive")) satisfies Validator<ToolEffect, "required", string>;
/** One tool of a service in a gateway's catalog, without its input. */
export const toolInfo = v.object({
  operation: v.string(), name: v.string(), description: v.string(), effect: toolEffect, problem: v.union(toolProblem, v.null()),
});
export type ToolInfo = Infer<typeof toolInfo>;

export const toToolInfo = ({ slug, name, description, effect }: CatalogTool, problem: ToolProblem | null = null): ToolInfo => ({
  operation: slug,
  name,
  description: description.length > 400 ? `${description.slice(0, 399)}…` : description,
  effect,
  problem,
});

/** `expired`: the key needs replacing. `off`: gateway calls are off. The last two: the account was added in the other mode. */
const accountHealth = v.union(v.literal("connected"), v.literal("expired"), v.literal("off"), v.literal("addedInTest"), v.literal("addedInLive"));
/** Blocked in one project: it lost access, or the account was disconnected. */
const health = v.union(...accountHealth.members, v.literal("blocked"), v.literal("disconnected"));
export type GatewayHealth = Infer<typeof health>;

export const managedConnection = v.object({
  ...connectionInfo.fields,
  always: v.array(alwaysAllowed),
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
  /** Set when the grant is the whole account and the tools come from the gateway's catalog. */
  access: v.union(serviceAccess, v.null()),
});
export type ManagedConnection = Infer<typeof managedConnection>;

/** One project connection for organization admins: whether it works, never what it reaches (docs/specs/connectors.md#organization-overview). */
export const connectionOverview = v.object({
  /** `github-<installationId>` for GitHub, which two projects can share. */
  connectionId: v.string(),
  project: v.object({ projectId: v.id("projects"), alias: v.string(), name: v.string() }),
  provider: v.string(),
  service: v.union(v.string(), v.null()),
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
  const { _id, provider, name, kind, resources, access } = row;
  const names = new Map(row.options?.map((option) => [option.id, option.name]));
  return {
    connectionId: _id, provider, service: access?.name ?? null, name, kind, resources, usage,
    operations, operationCount: operations.length, writes: operations.filter((id) => row.writes?.includes(id)),
    always: operations.filter((id) => row.always?.some(({ operation }) => operation === id)),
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

/** A catalog tool's own answer, as JSON. `note` says when it was cut. */
export const toolResult = v.object({ connectionId: v.id("connectorConnections"), resourceId: v.string(), result: v.string(), note: nullableString });

/** The answer of an approved change. `operation` says which: the call had only the approval's ID. */
export const changeResult = v.object({ ...toolResult.fields, operation: v.string() });

/** What an agent gets for a change it asked for. `next` says what to do. */
export const approvalState = v.object({
  approvalId: v.id("connectorApprovals"), status: approvalStatus,
  /** Where the person can decide, also outside the thread. */
  url: v.string(),
  next: v.string(),
});
export type ApprovalState = Infer<typeof approvalState>;

/** The tool changes data, so nothing ran yet. */
export const approvalAsked = v.object({ connectionId: v.id("connectorConnections"), resourceId: v.string(), approval: approvalState });

/** What already happened to a change that is asked for again. The person approves with its `revision`. */
export const changeHistory = v.object({
  revision: v.string(),
  entries: v.array(v.object({ at: v.number(), outcome: v.union(v.literal("success"), v.literal("uncertain"), v.literal("provider"), v.literal("declined")) })),
});
export type ChangeHistory = Infer<typeof changeHistory>;

/** One requested change as the person who decides sees it: everything the approval is bound to that can be shown. */
export const approvalCard = v.object({
  approvalId: v.id("connectorApprovals"), operation: v.string(), status: approvalStatus, outcome: v.union(callOutcome, v.null()),
  /** The service's ID, for its logo. Null for a request that was made before it was kept. */
  provider: nullableString,
  tool: approvalTool,
  /** The exact input, as JSON. */
  input: v.string(),
  names: v.object({ connection: v.string(), service: v.string(), gateway: v.string(), resource: v.string(), project: v.string() }),
  /** The external account's name. Null when the service doesn't tell Convoy whose it is. */
  identity: nullableString,
  /** False for a service that needs no account. */
  signIn: v.boolean(),
  /** Whether to name the project before the details: it isn't the one of the thread that shows the card. Always on the request's page. */
  showProject: v.boolean(),
  /** What the person could allow from here on, besides this one change: the tool in this thread, or for its admins in the project or the automation that started the thread. */
  offers: v.object({ thread: v.boolean(), always: v.boolean(), automation: v.union(v.object({ name: v.string(), outsideAuthors: nullableString }), v.null()) }),
  /** For `tools.allow`. */
  projectId: v.id("projects"), connectionId: v.id("connectorConnections"), version: v.string(),
  history: changeHistory,
  /** Whether the decision reached the thread whose agent asked. */
  told: v.boolean(),
  expiresAt: v.number(),
});
export type ApprovalCard = Infer<typeof approvalCard>;

export function toApprovalCard({ _id, projectId, connectionId, version, provider, operation, status, outcome, tool, input, names, identity, route, told, expiresAt }: Doc<"connectorApprovals">, history: ChangeHistory, showProject: boolean, offers: ApprovalCard["offers"]): ApprovalCard {
  return { approvalId: _id, projectId, connectionId, version, offers, provider: provider ?? null, operation, status, outcome: outcome ?? null, tool, input, names, identity: identity?.name ?? null, signIn: route.accountId !== undefined, showProject, history, told: told ?? false, expiresAt };
}

const shownTool = chosenTool.extend({ connection: v.string(), provider: v.string(), service: v.string() });

/** The event an automation starts on, as an admin allows it. `ambiguous`: as for a tool below. */
const startingEvent = v.object({ name: v.string(), connection: v.string(), provider: v.string(), service: v.string(), ambiguous: v.boolean() });

/** What an automation's threads use without asking, by tool. */
export const automationToolList = v.object({
  /** What saving or confirming the list needs, to know that the admin saw this one. */
  review: v.string(),
  /** What people who aren't admins changed. Until an admin confirms it, nothing on the list counts. */
  paused: v.union(v.array(automationChange.extend({ by: v.string() })), v.null()),
  tools: v.array(shownTool),
  /** The name of the connection whose event it starts on. */
  connection: nullableString,
  /** What an agent asked for and no admin decided on yet. It counts for nothing. */
  requested: v.array(shownTool),
});
export type AutomationToolList = Infer<typeof automationToolList>;

/** A card that asks an admin for one automation's tools. */
export const automationRequest = v.object({
  automationId: v.id("automations"),
  /** Who asked: the thread, or the person for a call from outside one. An automation has a card for each. */
  card: v.string(),
  name: v.string(),
  /** Stands for everything here, so a click covers only what was shown. */
  review: v.string(),
  /** Allowing also confirms these changes, and then `tools` has what is on the list too. */
  paused: automationToolList.fields.paused,
  /** `ambiguous`: the project has another connection of the same service, so the service alone doesn't say which account it uses. */
  tools: v.array(shownTool.extend({ ambiguous: v.boolean() })),
  /** Set for an automation that starts on a connection's event. `asked`: that is part of what the admin allows here. */
  event: v.union(startingEvent.extend({ asked: v.boolean() }), v.null()),
  trigger: automationTriggerValidator.fields.kind,
  actions: v.array(automationActionKindValidator),
  hasConditions: v.boolean(),
  /** Where people outside the team can write what its threads read, such as "GitHub issues" or a service. */
  outsideAuthors: nullableString,
  prompt: v.string(),
  askedBy: v.string(),
  /** Who the automation runs as. Null when it's the viewer. */
  runsAs: v.union(v.string(), v.null()),
  /** Whether they asked while creating the automation. */
  created: v.boolean(),
  project: v.object({ name: v.string(), alias: v.string(), organizationSlug: v.string() }),
});
export type AutomationRequest = Infer<typeof automationRequest>;

/** One request with the thread whose agent asked. Null for a call from outside one, and once the thread is gone. */
export const approvalPage = v.object({
  ...approvalCard.fields,
  /** Approved with another history than the change has now, so it can't run. */
  outdated: v.boolean(),
  /** Declined, but the project's setting, the automation's list or what its person allowed in the thread runs the same change without a card. */
  stillRuns: v.union(v.literal("always"), v.literal("automation"), v.literal("thread"), v.null()),
  thread: v.union(v.object({ organizationSlug: v.string(), projectAlias: v.string(), threadId: v.id("cliThreads") }), v.null()),
});
export type ApprovalPage = Infer<typeof approvalPage>;
