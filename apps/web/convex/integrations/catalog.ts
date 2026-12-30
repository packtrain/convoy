import { gatewayService, type CatalogService } from "@convoy/integrations";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalMutation, internalQuery } from "../_generated/server";
import { catalogService } from "../lib/contracts/integrations";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import { toGatewayKey, withComposio } from "./lib/composio";
import { getGatewayAccount, getGatewayCatalog, listGatewayAccounts, saveGatewayCatalog } from "./lib/gatewayAccountsRepo";
import { authorize } from "./lib/permissions";
import { gatewayHealth } from "./lib/resolution";
import { gatewayKey, toToolInfo, toolInfo } from "./lib/validators";

// The services a project can connect through a gateway account (docs/specs/connectors.md#the-catalog).

const dayMs = 24 * 60 * 60_000;
const target = { projectId: v.id("projects"), apiKey: v.optional(v.string()) };
const services = v.array(catalogService);

/**
 * What any of the project's gateway accounts offers. Not `complete` when one of them couldn't be read or refreshed.
 * Each account's list is stored and read again at most once a day.
 * Browsing calls nothing else.
 */
export const list = action({
  args: target,
  returns: v.object({ services, complete: v.boolean() }),
  handler: async (ctx, args): Promise<{ services: CatalogService[]; complete: boolean }> => {
    const accounts = await ctx.runQuery(internal.integrations.catalog.stored, args);
    const lists = await Promise.allSettled(
      accounts.map(async ({ key, stored }) => {
        if (stored && Date.now() - stored.syncedAt < dayMs) return { services: stored.services, fresh: true };
        try {
          const found = await withComposio(ctx, key, (client) => client.catalog());
          await ctx.runMutation(internal.integrations.catalog.save, { gatewayAccountId: key.gatewayAccountId, services: found });
          return { services: found, fresh: true };
        } catch (error) {
          if (stored) return { services: stored.services, fresh: false };
          throw error;
        }
      })
    );
    const found = lists.flatMap((item) => (item.status === "fulfilled" ? [item.value] : []));
    const [first] = lists;
    if (found.length === 0 && first.status === "rejected") throw first.reason;
    return { services: [...new Map(found.flatMap((item) => item.services).map((service) => [service.slug, service])).values()], complete: found.length === lists.length && found.every((item) => item.fresh) };
  },
});

export const stored = internalQuery({
  args: { ...target, gatewayAccountId: v.optional(v.id("gatewayAccounts")) },
  returns: v.array(v.object({ key: gatewayKey, stored: v.union(v.object({ syncedAt: v.number(), services }), v.null()) })),
  handler: async (ctx, args) => {
    const { project } = await authorize(ctx, args, true);
    const accounts = args.gatewayAccountId
      ? [await getGatewayAccount(ctx, args.gatewayAccountId)]
      : await listGatewayAccounts(ctx, project.organizationId);
    const usable = accounts.flatMap((row) => (row && gatewayHealth(row, project) === "connected" ? [row] : []));
    ensure(usable.length).gt(0, errors.account);
    return Promise.all(
      usable.map(async (account) => {
        const row = await getGatewayCatalog(ctx, account._id);
        return { key: toGatewayKey(account), stored: row && { syncedAt: row.syncedAt, services: row.services } };
      })
    );
  },
});

export const save = internalMutation({
  args: { gatewayAccountId: v.id("gatewayAccounts"), services },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Disconnected in the meantime: nothing would ever delete the row.
    if ((await getGatewayAccount(ctx, args.gatewayAccountId))?.sealed) await saveGatewayCatalog(ctx, { ...args, syncedAt: Date.now() });
    return null;
  },
});

const preview = v.object({
  available: v.optional(v.array(toolInfo.extend({ requiresWrite: v.boolean() }))),
  name: v.string(),
  signIn: v.boolean(),
  /** False when the service has no read-only sign-in that covers most of its tools, so its account could also change data. */
  readOnly: v.boolean(),
  /** How many tools only read with this sign-in, how many do with the widest one, and how many change data. */
  tools: v.number(),
  allTools: v.number(),
  writes: v.number(),
  /** True when the sign-in asks only for reading, so changing data takes one with more access (`setups.begin`'s `write`). */
  limited: v.boolean(),
  /** What the sign-in asks for, with what the gateway adds. Null when Convoy leaves that to the gateway. */
  scopes: v.union(v.array(v.string()), v.null()),
});

/** What a sign-in would ask for and offer, to show before anyone signs in. */
export const describe = action({
  args: { ...target, gatewayAccountId: v.id("gatewayAccounts"), service: v.string(), includeTools: v.optional(v.boolean()) },
  returns: preview,
  handler: async (ctx, { service, includeTools, ...args }): Promise<Infer<typeof preview>> => {
    const [{ key }] = await ctx.runQuery(internal.integrations.catalog.stored, args);
    const { name, signIn, readOnly, tools, allTools, writes, available, scopes, extra } = await withComposio(ctx, key, async (client) => ensure(await client.plan(service, false, includeTools)).notNull(errors.service));
    // Convoy's own services ask for fixed read-only scopes.
    const own = gatewayService(service);
    const asked = own?.scopes ?? scopes;
    return {
      name, signIn, tools, allTools, writes,
      ...(available && { available: available.map(({ tool, requiresWrite }) => ({ ...toToolInfo(tool), requiresWrite })) }),
      readOnly: own ? extra.every((scope) => own.scopes.includes(scope)) : readOnly,
      limited: asked !== null,
      scopes: asked && [...new Set([...asked, ...extra])],
    };
  },
});
