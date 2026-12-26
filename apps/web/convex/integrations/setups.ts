import { GatewayError, gatewayServices } from "@convoy/integrations";
import { ConvexError, v, type Infer } from "convex/values";
import { appRoute } from "../../lib/navigation/routes";
import { href } from "../../lib/navigation/target";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { action, internalAction, internalMutation, internalQuery, mutation, type ActionCtx, type QueryCtx } from "../_generated/server";
import { connectionRoute, gatewayServiceId, sealedCredential, serviceWorkspace } from "../lib/contracts/integrations";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { errors } from "./errors";
import { composioMode, gatewayBinding, openComposio } from "./lib/composio";
import { audit, insertConnection, limit, listConnections } from "./lib/connectorConnectionsRepo";
import { deleteConnectorSetup, getConnectorSetup, insertConnectorSetup, setupLifetimeMs, updateConnectorSetup } from "./lib/connectorSetupsRepo";
import { getGatewayAccount, rejectGatewayKey } from "./lib/gatewayAccountsRepo";
import { discardSetup } from "./lib/lifecycle";
import { requireConnectionName } from "./lib/naming";
import { authorize } from "./lib/permissions";
import { gatewayHealth, reviewedRead } from "./lib/resolution";
import { gatewayAccountOption } from "./lib/validators";

// Sign in to a service through a gateway account, verify it, then connect it (docs/specs/connectors.md#composio).

const setupId = v.id("connectorSetups");
/** The project the admin is looking at, which the setup has to belong to. */
const target = { projectId: v.id("projects"), setupId };
const workspace = v.union(serviceWorkspace, v.null());
const signIn = v.object({ gateway: gatewayAccountOption, workspace });
/** The encrypted key and what it is bound to. It is opened in the action that calls the gateway. */
const access = { sealed: sealedCredential, binding: v.string(), keyVersion: v.number() };

function toAccess(account: Doc<"gatewayAccounts">) {
  return { sealed: account.sealed!, binding: gatewayBinding(account), keyVersion: account.keyVersion };
}

async function hashState(state: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(state));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The error to show. A refused key also stops the account, as it does for a read. */
async function failure(ctx: ActionCtx, error: unknown, key: { gatewayAccountId: Id<"gatewayAccounts">; keyVersion: number }) {
  if (!(error instanceof GatewayError)) return error;
  if (error.reason === "credential") await ctx.runMutation(internal.integrations.setups.rejectKey, key);
  const messages = { credential: errors.expired, rejected: errors.refused, uncertain: errors.gatewayUnreachable };
  return new ConvexError(messages[error.reason]);
}

export const rejectKey = internalMutation({
  args: { gatewayAccountId: v.id("gatewayAccounts"), keyVersion: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await rejectGatewayKey(ctx, await getGatewayAccount(ctx, args.gatewayAccountId), args.keyVersion);
    return null;
  },
});

/** The project admin's own live setup, on an account the project may still use. `now` because a query has no clock. */
async function requireSetup(ctx: QueryCtx, args: { projectId: Id<"projects">; setupId: Id<"connectorSetups"> }, now: number) {
  const setup = await ensure(getConnectorSetup(ctx, args.setupId)).notNull(errors.setup);
  const { userId, project } = await authorize(ctx, args, true);
  ensure(setup.projectId === project._id && setup.userId === userId && setup.expiresAt > now).isTrue(errors.setup);
  const account = await getGatewayAccount(ctx, setup.gatewayAccountId);
  ensure(gatewayHealth(account, project)).eq("connected", errors.gatewayUnavailable);
  return { setup, project, userId, account: account! };
}

export const begin = action({
  args: { projectId: v.id("projects"), gatewayAccountId: v.id("gatewayAccounts"), service: gatewayServiceId },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const setup = await ctx.runMutation(internal.integrations.setups.open, { ...args, stateHash: await hashState(state) });
    try {
      const client = await openComposio(setup.sealed, setup.binding);
      const { gatewayAccountId: gateway, service } = args;
      const params = { service, gateway, setup: setup.setupId, state };
      const returnTo = getAppUrlBase() + href(appRoute.projectConnections(setup.organizationSlug, setup.projectAlias, params));
      const { accountId, url } = await client.connect(gatewayServices[service], `convoy:${setup.setupId}`, returnTo);
      await ctx.runMutation(internal.integrations.setups.attach, { setupId: setup.setupId, accountId });
      ensure(composioMode() === "fixture" || new URL(url).protocol === "https:").isTrue(errors.refused);
      // The caller never sees `state` on a live gateway: only the browser that finishes the sign-in gets it.
      return { url };
    } catch (error) {
      throw await failure(ctx, error, { gatewayAccountId: args.gatewayAccountId, keyVersion: setup.keyVersion });
    }
  },
});

export const open = internalMutation({
  args: { projectId: v.id("projects"), gatewayAccountId: v.id("gatewayAccounts"), service: gatewayServiceId, stateHash: v.string() },
  returns: v.object({ setupId, organizationSlug: v.string(), projectAlias: v.string(), ...access }),
  handler: async (ctx, args) => {
    const { userId, project } = await authorize(ctx, args, true);
    const account = await getGatewayAccount(ctx, args.gatewayAccountId);
    ensure(gatewayHealth(account, project)).eq("connected", errors.gatewayUnavailable);
    ensure((await listConnections(ctx, project._id)).length).lt(limit, errors.limit);
    const organization = await ensure(getActiveOrganizationById(ctx, project.organizationId)).notNull(errors.organization);
    const id = await insertConnectorSetup(ctx, { ...args, userId, expiresAt: Date.now() + setupLifetimeMs });
    await ctx.scheduler.runAfter(setupLifetimeMs, internal.integrations.setups.expire, { setupId: id });
    return { setupId: id, organizationSlug: organization.slug, projectAlias: project.alias, ...toAccess(account!) };
  },
});

export const attach = internalMutation({
  args: { setupId, accountId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await updateConnectorSetup(ctx, args.setupId, { accountId: args.accountId });
    return null;
  },
});

/** Runs on the sign-in's return. Null when it wasn't finished, so the panel can offer the same account again. */
export const complete = action({
  args: { ...target, service: gatewayServiceId, state: v.string() },
  returns: signIn,
  handler: async (ctx, args): Promise<Infer<typeof signIn>> => {
    const { gateway, route, sealed, binding, keyVersion, ...setup } = await ctx.runQuery(internal.integrations.setups.returned, {
      projectId: args.projectId,
      setupId: args.setupId,
      service: args.service,
      stateHash: await hashState(args.state),
      now: Date.now(),
    });
    if (setup.workspace) return { gateway, workspace: setup.workspace };
    try {
      const client = await openComposio(sealed, binding);
      const service = gatewayServices[args.service];
      const status = await client.signIn(service, route.accountId);
      if (status === "unfinished") return { gateway, workspace: null };
      ensure(status).eq("ready", errors.scope);
      const verified = await client.workspace(service, route);
      await ctx.runMutation(internal.integrations.setups.verify, { projectId: args.projectId, setupId: args.setupId, workspace: verified });
      return { gateway, workspace: verified };
    } catch (error) {
      throw await failure(ctx, error, { gatewayAccountId: route.gatewayAccountId, keyVersion });
    }
  },
});

export const returned = internalQuery({
  args: { ...target, service: gatewayServiceId, stateHash: v.string(), now: v.number() },
  returns: v.object({ gateway: gatewayAccountOption, route: connectionRoute, workspace, ...access }),
  handler: async (ctx, args) => {
    const { setup, account } = await requireSetup(ctx, args, args.now);
    // The panel on screen names the service, so it has to be the one that was signed in to.
    ensure(setup.stateHash === args.stateHash && setup.service === args.service).isTrue(errors.setup);
    const accountId = await ensure(setup.accountId).notNull(errors.setup);
    return {
      gateway: { gatewayAccountId: account._id, name: account.name },
      route: { gatewayAccountId: account._id, accountId, userId: `convoy:${setup._id}` },
      workspace: setup.workspace ?? null,
      ...toAccess(account),
    };
  },
});

export const verify = internalMutation({
  args: { ...target, workspace: serviceWorkspace },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { setup } = await requireSetup(ctx, args, Date.now());
    await updateConnectorSetup(ctx, setup._id, { workspace: args.workspace });
    return null;
  },
});

export const create = mutation({
  args: { ...target, name: v.string(), resourceId: v.string(), operations: v.array(v.string()) },
  returns: v.id("connectorConnections"),
  handler: async (ctx, args) => {
    const { setup, userId } = await requireSetup(ctx, args, Date.now());
    const { projectId, gatewayAccountId, service } = setup;
    const { identity, resources: options } = await ensure(setup.workspace).notNull(errors.setup);
    const accountId = await ensure(setup.accountId).notNull(errors.setup);
    ensure(options.some((option) => option.id === args.resourceId)).isTrue(errors.resources);
    const operations = [...new Set(args.operations)];
    ensure(operations.every((id) => reviewedRead(service, id))).isTrue(errors.unknown);
    const connectionId = await insertConnection(ctx, {
      projectId,
      owner: { kind: "project", projectId },
      provider: service,
      name: await requireConnectionName(ctx, { projectId, name: args.name }),
      kind: "oauth",
      resources: [args.resourceId],
      operations,
      route: { gatewayAccountId, accountId, userId: `convoy:${setup._id}` },
      identity,
      options,
      connectedBy: userId,
    });
    await deleteConnectorSetup(ctx, setup._id);
    await audit(ctx, { projectId, connectionId, userId, operation: "add", added: [args.resourceId] });
    for (const id of operations) await audit(ctx, { projectId, connectionId, userId, operation: `enable:${id}` });
    return connectionId;
  },
});

export const cancel = mutation({
  args: { setupId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const setup = await getConnectorSetup(ctx, args.setupId);
    if (!setup) return null;
    const { userId } = await authorize(ctx, setup, true);
    ensure(setup.userId).eq(userId, errors.setup);
    await discardSetup(ctx, setup);
    return null;
  },
});

export const expire = internalMutation({
  args: { setupId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const setup = await getConnectorSetup(ctx, args.setupId);
    if (setup) await discardSetup(ctx, setup);
    return null;
  },
});

export const revocation = internalQuery({
  args: { gatewayAccountId: v.id("gatewayAccounts") },
  returns: v.union(v.object(access), v.null()),
  handler: async (ctx, args) => {
    const account = await getGatewayAccount(ctx, args.gatewayAccountId);
    return account?.sealed && account.mode === composioMode() ? toAccess(account) : null;
  },
});

/** Best effort: the connection is already gone in Convoy, so a failure is only logged. */
export const revoke = internalAction({
  args: { gatewayAccountId: v.id("gatewayAccounts"), accountId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await ctx.runQuery(internal.integrations.setups.revocation, { gatewayAccountId: args.gatewayAccountId });
    try {
      if (found) await (await openComposio(found.sealed, found.binding)).revoke(args.accountId);
      else console.warn("Skipped a gateway revocation: the account is disconnected or calls are off", args);
    } catch (error) {
      console.error("A gateway revocation failed", args, error instanceof GatewayError ? error.reason : "unavailable");
    }
    return null;
  },
});
