import { GatewayError, gatewayService } from "@convoy/integrations";
import { v, type Infer } from "convex/values";
import { appRoute } from "../../lib/navigation/routes";
import { href } from "../../lib/navigation/target";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { action, internalAction, internalMutation, internalQuery, mutation, type QueryCtx } from "../_generated/server";
import { connectionRoute, serviceAccess, serviceWorkspace, wholeAccount } from "../lib/contracts/integrations";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { errors } from "./errors";
import { composioMode, openComposio, toGatewayKey, withComposio } from "./lib/composio";
import { sha256 } from "./lib/credentials";
import { audit, insertConnection, limit, listConnections } from "./lib/connectorConnectionsRepo";
import { deleteConnectorSetup, getConnectorSetup, insertConnectorSetup, setupLifetimeMs, updateConnectorSetup } from "./lib/connectorSetupsRepo";
import { getGatewayAccount, rejectGatewayKey } from "./lib/gatewayAccountsRepo";
import { discardSetup } from "./lib/lifecycle";
import { requireConnectionName } from "./lib/naming";
import { authorize } from "./lib/permissions";
import { canWrite, gatewayHealth, reviewedRead } from "./lib/resolution";
import { gatewayAccountOption, gatewayKey } from "./lib/validators";

// Sign in to a service through a gateway account, verify it, then connect it (docs/specs/connectors.md#composio).

const setupId = v.id("connectorSetups");
const apiKey = v.optional(v.string());
/** The project the admin is looking at, which the setup has to belong to. */
const target = { projectId: v.id("projects"), setupId };
const workspace = v.union(serviceWorkspace, v.null());
const signIn = v.object({
  gateway: gatewayAccountOption,
  workspace,
  /** What the whole account would give agents. */
  access: serviceAccess,
});

export const rejectKey = internalMutation({
  args: { gatewayAccountId: v.id("gatewayAccounts"), keyVersion: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await rejectGatewayKey(ctx, await getGatewayAccount(ctx, args.gatewayAccountId), args.keyVersion);
    return null;
  },
});

/** The project admin's own live setup, on an account the project may still use. `now` because a query has no clock. */
async function requireSetup(ctx: QueryCtx, args: { projectId: Id<"projects">; setupId: Id<"connectorSetups">; apiKey?: string }, now: number) {
  const setup = await ensure(getConnectorSetup(ctx, args.setupId)).notNull(errors.setup);
  const { userId, project } = await authorize(ctx, args, true);
  ensure(setup.projectId === project._id && setup.userId === userId && setup.expiresAt > now).isTrue(errors.setup);
  const account = await getGatewayAccount(ctx, setup.gatewayAccountId);
  ensure(gatewayHealth(account, project)).eq("connected", errors.gatewayUnavailable);
  return { setup, project, userId, account: account! };
}

/**
 * Starts a sign-in, or gets a service that needs none ready to save. `url` is null then.
 * Without `write` it asks only for reading where the service has that. Convoy never asks for more on its own, also not than the
 * `shown` that `catalog.describe` returned.
 */
export const begin = action({
  args: { projectId: v.id("projects"), gatewayAccountId: v.id("gatewayAccounts"), service: v.string(), write: v.optional(v.boolean()), shown: v.optional(v.object({ readOnly: v.boolean(), scopes: v.union(v.array(v.string()), v.null()) })), apiKey },
  returns: v.object({ setupId, url: v.union(v.string(), v.null()) }),
  handler: async (ctx, { write = false, shown, ...args }): Promise<{ setupId: Id<"connectorSetups">; url: string | null }> => {
    const state = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const setup = await ctx.runMutation(internal.integrations.setups.open, { ...args, stateHash: await sha256(state) });
    const { setupId, key } = setup;
    return withComposio(ctx, key, async (client) => {
      const { gatewayAccountId: gateway, service } = args;
      const reviewed = gatewayService(service);
      const plan = reviewed
        ? { name: service[0].toUpperCase() + service.slice(1), signIn: true, ...(await client.current(service)), scopes: write ? null : [...reviewed.scopes], readOnly: !write }
        : await ensure(client.plan(service, write)).notNull(errors.service);
      const { name, version, readOnly, scopes, extra } = plan;
      // The return checks for exactly Convoy's own scopes, so a sign-in that gets more could never be saved.
      const added = reviewed && !write ? extra.filter((scope) => !reviewed.scopes.includes(scope)) : [];
      ensure(added.length).eq(0, `${errors.signInWider} ${added.join(", ")}`);
      const within = !shown?.scopes || !!scopes?.concat(extra).every((scope) => shown.scopes!.includes(scope));
      ensure(write || !shown || (within && (readOnly || !shown.readOnly))).isTrue(errors.signInChanged);
      // Only a read-only sign-in is held to its scopes. Another one can have more than Convoy asked for.
      const access = { name, version, readOnly, scopes: readOnly ? (scopes ?? []) : [], ...(scopes && !readOnly ? { limited: true as const } : {}) };
      if ("tools" in plan) ensure(plan.tools + (canWrite(access) ? plan.writes : 0) > 0).isTrue(errors.noTools);
      if (!plan.signIn) {
        const ready = { identity: { id: service, name }, resources: [] };
        await ctx.runMutation(internal.integrations.setups.attach, { setupId, access, workspace: ready });
        return { setupId, url: null };
      }
      const params = { service, gateway, setup: setupId, state };
      const returnTo = getAppUrlBase() + href(appRoute.projectConnections(setup.organizationSlug, setup.projectAlias, params));
      const { accountId, url } = await client.connect({ toolkit: service, scopes: plan.scopes }, `convoy:${setupId}`, returnTo);
      await ctx.runMutation(internal.integrations.setups.attach, { setupId, access, accountId });
      ensure(composioMode() === "fixture" || new URL(url).protocol === "https:").isTrue(errors.refused);
      // The caller never sees `state` on a live gateway: only the browser that finishes the sign-in gets it.
      return { setupId, url };
    });
  },
});

export const open = internalMutation({
  args: { projectId: v.id("projects"), gatewayAccountId: v.id("gatewayAccounts"), service: v.string(), stateHash: v.string(), apiKey },
  returns: v.object({ setupId, organizationSlug: v.string(), projectAlias: v.string(), key: gatewayKey }),
  handler: async (ctx, { apiKey, ...args }) => {
    const { userId, project } = await authorize(ctx, { projectId: args.projectId, apiKey }, true);
    const account = await getGatewayAccount(ctx, args.gatewayAccountId);
    ensure(gatewayHealth(account, project)).eq("connected", errors.gatewayUnavailable);
    ensure((await listConnections(ctx, project._id)).length).lt(limit, errors.limit);
    const organization = await ensure(getActiveOrganizationById(ctx, project.organizationId)).notNull(errors.organization);
    const id = await insertConnectorSetup(ctx, { ...args, userId, expiresAt: Date.now() + setupLifetimeMs });
    await ctx.scheduler.runAfter(setupLifetimeMs, internal.integrations.setups.expire, { setupId: id });
    return { setupId: id, organizationSlug: organization.slug, projectAlias: project.alias, key: toGatewayKey(account!) };
  },
});

export const attach = internalMutation({
  args: { setupId, access: serviceAccess, accountId: v.optional(v.string()), workspace: v.optional(serviceWorkspace) },
  returns: v.null(),
  handler: async (ctx, { setupId, ...fields }) => {
    await updateConnectorSetup(ctx, setupId, fields);
    return null;
  },
});

/** Runs on the sign-in's return. Without a workspace it wasn't finished, so the panel can offer the same account again. */
export const complete = action({
  args: { ...target, service: v.string(), state: v.string() },
  returns: signIn,
  handler: async (ctx, args): Promise<Infer<typeof signIn>> => {
    const { projectId, setupId, service } = args;
    const { gateway, route, key, workspace, access } = await ctx.runQuery(internal.integrations.setups.returned, {
      projectId,
      setupId,
      service,
      stateHash: await sha256(args.state),
      now: Date.now(),
    });
    if (workspace) return { gateway, workspace, access };
    return withComposio(ctx, key, async (client) => {
      const scopes = access.readOnly ? access.scopes : null;
      const { status } = await client.signIn({ toolkit: service, scopes }, route.accountId!);
      if (status === "unfinished") return { gateway, workspace: null, access };
      ensure(status).eq("ready", errors.scope);
      const reviewed = gatewayService(service);
      const verified = reviewed
        ? await client.workspace(reviewed, route)
        : { identity: { id: route.accountId!, name: access.name }, resources: [] };
      await ctx.runMutation(internal.integrations.setups.verify, { projectId, setupId, workspace: verified });
      return { gateway, workspace: verified, access };
    });
  },
});

export const returned = internalQuery({
  args: { ...target, service: v.string(), stateHash: v.string(), now: v.number() },
  returns: v.object({ ...signIn.fields, route: connectionRoute, key: gatewayKey }),
  handler: async (ctx, args) => {
    const { setup, account } = await requireSetup(ctx, args, args.now);
    // The panel on screen names the service, so it has to be the one that was signed in to.
    ensure(setup.stateHash === args.stateHash && setup.service === args.service).isTrue(errors.setup);
    const accountId = await ensure(setup.accountId).notNull(errors.setup);
    const access = await ensure(setup.access).notNull(errors.setup);
    return {
      gateway: { gatewayAccountId: account._id, name: account.name },
      route: { gatewayAccountId: account._id, accountId, userId: `convoy:${setup._id}` },
      workspace: setup.workspace ?? null,
      access,
      key: toGatewayKey(account),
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
  args: { ...target, name: v.string(), resourceId: v.string(), operations: v.array(v.string()), apiKey },
  returns: v.id("connectorConnections"),
  handler: async (ctx, args) => {
    const { setup, userId } = await requireSetup(ctx, args, Date.now());
    const { projectId, gatewayAccountId, service } = setup;
    const { identity, resources } = await ensure(setup.workspace).notNull(errors.setup);
    // Granting everything is a choice of its own, so a connection to one team can never become one.
    const access = args.resourceId === wholeAccount.id ? await ensure(setup.access).notNull(errors.setup) : undefined;
    // Convoy's own reads never need a token that can also change data.
    if (!access) ensure(setup.access?.readOnly !== false).isTrue(errors.writeWhole);
    const options = access ? [wholeAccount] : resources;
    ensure(options.some((option) => option.id === args.resourceId)).isTrue(errors.resources);
    const operations = [...new Set(args.operations)];
    if (access) ensure(operations.length).eq(0, errors.toolsLater);
    ensure(operations.every((id) => reviewedRead(service, id))).isTrue(errors.unknown);
    const connectionId = await insertConnection(ctx, {
      projectId,
      owner: { kind: "project", projectId },
      provider: service,
      name: await requireConnectionName(ctx, { projectId, name: args.name }),
      kind: "oauth",
      resources: [args.resourceId],
      operations,
      route: { gatewayAccountId, accountId: setup.accountId, userId: `convoy:${setup._id}` },
      // Only the services with Convoy's own reads say whose account it is.
      identity: gatewayService(service) ? identity : undefined,
      options,
      access,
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
  returns: v.union(gatewayKey, v.null()),
  handler: async (ctx, args) => {
    const account = await getGatewayAccount(ctx, args.gatewayAccountId);
    return account?.sealed && account.mode === composioMode() ? toGatewayKey(account) : null;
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
