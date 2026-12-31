import { GatewayError } from "@convoy/integrations";
import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { listAutomationsByProject } from "../automations/lib/automationsRepo";
import { getProjectsByIds, listActiveProjectsByOrganization } from "../projects/lib/projectsRepo";
import { gatewayMode, namedResource } from "../lib/contracts/integrations";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import { composioClient, composioMode, gatewayBinding } from "./lib/composio";
import { listGatewayConnections } from "./lib/connectorConnectionsRepo";
import { listEventProjects } from "./lib/connectorEventsRepo";
import { hasCurrentKey, seal } from "./lib/credentials";
import {
  auditGateway,
  deleteGatewayCatalog,
  deleteGatewayEvents,
  getGatewayAccount,
  insertGatewayAccount,
  listGatewayAccounts,
  updateGatewayAccount,
} from "./lib/gatewayAccountsRepo";
import { syncEvents } from "./lib/lifecycle";
import { requireGatewayName } from "./lib/naming";
import { authorizeGateways } from "./lib/permissions";
import { accountHealth, modeProblem, routeErrors } from "./lib/resolution";
import { gatewayAccountInfo, gatewayImpact } from "./lib/validators";

// Organization-owned gateway accounts: the key, and which projects may use it (docs/specs/connectors.md#gateway-accounts).

const organizationId = v.id("organizations");
const gatewayAccountId = v.id("gatewayAccounts");
const apiKey = v.optional(v.string());
const target = { organizationId, gatewayAccountId, apiKey };
/** The connections the caller saw would stop. Any other one that would stop refuses the change. */
const reviewed = v.optional(v.array(v.id("connectorConnections")));
/** The toggled projects only, so a stale form can't restore access another admin removed. */
const changes = {
  name: v.optional(v.string()),
  enable: v.optional(v.array(v.id("projects"))),
  disable: v.optional(v.array(v.id("projects"))),
  reviewed,
};
type Changes = {
  name?: string;
  enable?: Id<"projects">[];
  disable?: Id<"projects">[];
  reviewed?: Id<"connectorConnections">[];
};

/** A connected account of the organization the caller named and manages. Anyone else can't tell it from a missing one. */
async function requireAccount(
  ctx: QueryCtx,
  args: { organizationId: Id<"organizations">; gatewayAccountId: Id<"gatewayAccounts">; apiKey?: string }
) {
  const { userId } = await authorizeGateways(ctx, args).catch(() => {
    throw new ConvexError(errors.gatewayUnavailable);
  });
  const account = await ensure(getGatewayAccount(ctx, args.gatewayAccountId)).notNull(errors.gatewayUnavailable);
  ensure(!!account.sealed && account.organizationId === args.organizationId).isTrue(errors.gatewayUnavailable);
  return { account, userId };
}

export const list = query({
  args: { organizationId, apiKey },
  returns: v.object({
    /** Whether keys can be added or replaced: calls are on and there is a key to encrypt with. */
    available: v.boolean(),
    accounts: v.array(gatewayAccountInfo),
  }),
  handler: async (ctx, args) => {
    await authorizeGateways(ctx, args);
    const projects = await listActiveProjectsByOrganization(ctx, args.organizationId);
    const accounts = await listGatewayAccounts(ctx, args.organizationId);
    return {
      available: composioMode() !== null && (await hasCurrentKey()),
      accounts: await Promise.all(
        accounts.map(async (account) => {
          const connections = await listGatewayConnections(ctx, account._id);
          return {
            gatewayAccountId: account._id,
            provider: account.provider,
            name: account.name,
            identity: account.identity.name,
            keyHint: account.keyHint,
            health: accountHealth(account),
            projects: projects.map((project) => ({
              projectId: project._id,
              alias: project.alias,
              name: project.name,
              enabled: account.projectIds.includes(project._id),
              connections: connections.filter((row) => row.projectId === project._id).length,
            })),
          };
        })
      ),
    };
  },
});

/** What stops if the project loses the account. One project at a time, as its Automations can near a transaction's read limit. */
export const impact = query({
  args: { ...target, projectId: v.id("projects") },
  returns: gatewayImpact,
  handler: async (ctx, args) => {
    await requireAccount(ctx, args);
    const connections = await listGatewayConnections(ctx, args.gatewayAccountId, args.projectId);
    if (connections.length === 0) return { connections: [], automations: [] };
    // An Automation depends on a connection when its Trigger or Action names the ID (docs/agents/connectors.md).
    const automations = (await listAutomationsByProject(ctx, args.projectId)).filter((automation) => {
      const rule = JSON.stringify([automation.trigger, automation.actions]);
      return connections.some((row) => rule.includes(row._id));
    });
    return {
      connections: connections.map(({ _id, name, provider }) => ({ connectionId: _id, name, provider })),
      automations: automations.map(({ _id, name, paused }) => ({ automationId: _id, name, paused })),
    };
  },
});

/** Asks Composio which project the key opens, before anything is stored. */
async function identify(value: string) {
  const key = value.trim();
  ensure(key.length > 0 && key.length <= 500 && !key.startsWith("ck_")).isTrue(errors.gatewayKeyKind);
  const mode = await ensure(composioMode()).notNull(errors.gatewayOff);
  ensure(await hasCurrentKey()).isTrue(errors.gatewayEncryption);
  const identity = await composioClient(key)
    .identify()
    .catch((error: unknown) => {
      if (!(error instanceof GatewayError)) throw error;
      // Any other refusal is about how Convoy asked, not about the key.
      if (error.reason === "credential") throw new ConvexError(errors.gatewayKey);
      throw new ConvexError(error.reason === "uncertain" ? errors.gatewayUnreachable : errors.gatewayProject);
    });
  return { key, mode, identity: await ensure(identity).notNull(errors.gatewayProject), keyHint: key.slice(-4) };
}

export const checkAdd = internalQuery({
  args: { organizationId, name: v.string(), apiKey },
  returns: v.null(),
  handler: async (ctx, args) => {
    await authorizeGateways(ctx, args);
    await requireGatewayName(ctx, args);
    return null;
  },
});

/** `mode` is the one the key was checked in, which may have changed since. */
const checkedKey = { gatewayKey: v.string(), mode: gatewayMode, identity: namedResource, keyHint: v.string() };

/** `gatewayKey` is the Composio key; `apiKey` is the caller's Convoy key, as everywhere. */
export const add = action({
  args: { organizationId, name: v.string(), gatewayKey: v.string(), apiKey },
  returns: gatewayAccountId,
  handler: async (ctx, args): Promise<Id<"gatewayAccounts">> => {
    const { gatewayKey, ...target } = args;
    await ctx.runQuery(internal.integrations.gateways.checkAdd, target);
    const { key, ...checked } = await identify(gatewayKey);
    return ctx.runMutation(internal.integrations.gateways.insert, { ...target, ...checked, gatewayKey: key });
  },
});

export const insert = internalMutation({
  args: { organizationId, name: v.string(), apiKey, ...checkedKey },
  returns: gatewayAccountId,
  handler: async (ctx, args) => {
    const { userId } = await authorizeGateways(ctx, args);
    const name = await requireGatewayName(ctx, args);
    const existing = await listGatewayAccounts(ctx, args.organizationId);
    ensure(existing.some((row) => row.identity.id === args.identity.id)).isFalse(errors.gatewayTwice);
    ensure(args.mode === composioMode()).isTrue(errors.gatewayOff);
    const id = await insertGatewayAccount(ctx, {
      organizationId: args.organizationId,
      mode: args.mode,
      provider: "composio",
      name,
      identity: args.identity,
      keyHint: args.keyHint,
      rejected: false,
      keyVersion: 1,
      projectIds: [],
    });
    const binding = gatewayBinding({ _id: id, organizationId: args.organizationId });
    await updateGatewayAccount(ctx, id, { sealed: await seal({ kind: "apiKey", token: args.gatewayKey }, binding) });
    await auditGateway(ctx, { gatewayAccountId: id, organizationId: args.organizationId, userId, operation: "add" });
    return id;
  },
});

export const checkRotate = internalQuery({
  args: target,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { account } = await requireAccount(ctx, args);
    const problem = modeProblem(account);
    if (problem) throw new ConvexError(routeErrors[problem]);
    return null;
  },
});

/** Takes `update`'s changes too, so a form saves the key and access together or not at all. */
export const rotate = action({
  args: { ...target, ...changes, gatewayKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const { organizationId, gatewayAccountId, apiKey } = args;
    await ctx.runQuery(internal.integrations.gateways.checkRotate, { organizationId, gatewayAccountId, apiKey });
    const { key, ...checked } = await identify(args.gatewayKey);
    return ctx.runMutation(internal.integrations.gateways.replaceKey, { ...args, ...checked, gatewayKey: key });
  },
});

export const replaceKey = internalMutation({
  args: { ...target, ...changes, ...checkedKey },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { account, userId } = await requireAccount(ctx, args);
    ensure(args.mode === account.mode && args.mode === composioMode()).isTrue(errors.gatewayOff);
    ensure(args.identity.id).eq(account.identity.id, errors.gatewayOther);
    const { fields, added, removed } = await resolveChanges(ctx, account, args);
    await updateGatewayAccount(ctx, account._id, {
      ...fields,
      identity: args.identity,
      keyHint: args.keyHint,
      sealed: await seal({ kind: "apiKey", token: args.gatewayKey }, gatewayBinding(account)),
      rejected: false,
      keyVersion: account.keyVersion + 1,
    });
    await record(ctx, account, userId, "rotate", { added, removed });
    return null;
  },
});

async function record(
  ctx: MutationCtx,
  account: Doc<"gatewayAccounts">,
  userId: Id<"users">,
  operation: string,
  changes: { added?: Id<"projects">[]; removed?: Id<"projects">[] } = {}
) {
  // Events come only through an account that works, so they start or stop with it. A new name changes nothing for them.
  // Any other change also counts for projects that lost the account: what couldn't be turned off there is tried again.
  const { added = [], removed = [] } = changes;
  const changed = [...added, ...removed, ...(operation === "update" ? [] : [...account.projectIds, ...(await listEventProjects(ctx, account._id))])];
  for (const projectId of new Set(changed)) await syncEvents(ctx, projectId, operation === "rotate" ? account._id : undefined);
  return auditGateway(ctx, { gatewayAccountId: account._id, organizationId: account.organizationId, userId, operation, ...changes });
}

/** `seen` is what the caller was shown, so nothing stops that no admin knew about. */
function requireSeen(stopping: Doc<"connectorConnections">[], seen: Id<"connectorConnections">[] = []) {
  ensure(stopping.every((row) => seen.includes(row._id))).isTrue(errors.gatewayStale);
}

async function resolveChanges(ctx: QueryCtx, account: Doc<"gatewayAccounts">, args: Changes) {
  const { organizationId } = account;
  const name =
    args.name === undefined ? account.name : await requireGatewayName(ctx, { organizationId, gatewayAccountId: account._id, name: args.name });
  const enabled = [...new Set(args.enable)].filter((id) => !account.projectIds.includes(id));
  const projects = await getProjectsByIds(ctx, enabled);
  ensure(projects.every((project) => project && !project.isDeleted && project.organizationId === organizationId)).isTrue(
    errors.gatewayProjects
  );
  const projectIds = [...account.projectIds, ...enabled].filter((id) => !args.disable?.includes(id));
  const removed = account.projectIds.filter((id) => !projectIds.includes(id));
  requireSeen((await Promise.all(removed.map((id) => listGatewayConnections(ctx, account._id, id)))).flat(), args.reviewed);
  return { fields: { name, projectIds }, added: enabled.filter((id) => projectIds.includes(id)), removed };
}

export const update = mutation({
  args: { ...target, ...changes },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { account, userId } = await requireAccount(ctx, args);
    const { fields, added, removed } = await resolveChanges(ctx, account, args);
    await updateGatewayAccount(ctx, account._id, fields);
    await record(ctx, account, userId, "update", { added, removed });
    return null;
  },
});

export const disconnect = mutation({
  args: { ...target, reviewed },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { account, userId } = await requireAccount(ctx, args);
    requireSeen(await listGatewayConnections(ctx, account._id), args.reviewed);
    await updateGatewayAccount(ctx, account._id, { sealed: undefined, webhook: undefined, projectIds: [] });
    await deleteGatewayCatalog(ctx, account._id);
    await deleteGatewayEvents(ctx, account._id);
    await record(ctx, account, userId, "disconnect", { removed: account.projectIds });
    return null;
  },
});
