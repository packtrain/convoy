import type { CatalogTool, ToolEffect } from "@convoy/integrations";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { action, internalMutation, internalQuery } from "../_generated/server";
import { serviceAccess } from "../lib/contracts/integrations";
import { ensure } from "../lib/shared/ensure";
import { errors } from "./errors";
import { sha256 } from "./lib/credentials";
import { toGatewayKey, withComposio } from "./lib/composio";
import { audit, updateConnection } from "./lib/connectorConnectionsRepo";
import { authorize } from "./lib/permissions";
import { canWrite, requireConnected, resolveConnection, resolveRoute } from "./lib/resolution";
import { gatewayKey, toolEffect, toolInfo, type ToolInfo, type ToolProblem } from "./lib/validators";

// Which tools of a whole-account connection agents may use, read from the gateway's catalog (docs/specs/connectors.md#tools-from-the-catalog).

const connectionId = v.id("connectorConnections");
const target = { projectId: v.id("projects"), connectionId, apiKey: v.optional(v.string()) };
const operations = v.array(v.string());
/** The most one search returns. */
const found = 20;

/** For a tool whose description isn't on offer anymore. */
const toProblem = (operation: string, effect: ToolEffect, problem: ToolProblem | null): ToolInfo => ({ operation, name: operation, description: "", effect, problem });

const toInfo = ({ slug, name, description, effect }: CatalogTool, problem: ToolProblem | null = null): ToolInfo => ({
  operation: slug,
  name,
  description: description.length > 400 ? `${description.slice(0, 399)}…` : description,
  effect,
  problem,
});

export const opened = internalQuery({
  args: { ...target, admin: v.boolean() },
  returns: v.object({ service: v.string(), access: serviceAccess, operations, writes: operations, key: gatewayKey }),
  handler: async (ctx, args) => {
    const { project } = await authorize(ctx, args, args.admin);
    const row = await resolveConnection(ctx, args);
    const access = await ensure(row.access ?? null).notNull(errors.listed);
    await requireConnected(ctx, row, project);
    const { account } = await resolveRoute(ctx, row.route!, project);
    return { service: row.provider, access, operations: row.operations ?? [], writes: row.writes ?? [], key: toGatewayKey(account!) };
  },
});

/** Stands for the version, the tools it offers and what each one does, so a preset covers what the admin saw. */
const reviewOf = async (version: string, tools: CatalogTool[]) =>
  `${version}.${(await sha256(JSON.stringify(tools.map(({ slug, effect }) => [slug, effect]).sort()))).slice(0, 16)}`;

const refuse = (ids: string[], error: string) => {
  if (ids.length > 0) throw new ConvexError(`${error} ${ids.slice(0, 5).join(", ")}`);
};

const listed = v.object({
  version: v.string(),
  latest: v.string(),
  /** What `preset` needs to know that the admin saw this list. */
  review: v.string(),
  /** `offered` is false for one that is on and couldn't be turned on again. */
  tools: v.array(toolInfo.extend({ offered: v.boolean() })),
  /** How many tools change data and are left out, because this sign-in can only read. */
  locked: v.number(),
});

/** For admins: every tool on offer at the connection's version, and the ones that are on but can't run anymore. */
export const list = action({
  args: target,
  returns: listed,
  handler: async (ctx, args): Promise<Infer<typeof listed>> => {
    const { service, access, operations, writes, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    return withComposio(ctx, key, async (client) => {
      const { latest, tools, changing, refusal, effect } = await client.usable(service, access.version, access.scopes);
      const writable = canWrite(access);
      const offered = tools.filter((tool) => writable || tool.effect === "read" || operations.includes(tool.slug));
      const known = new Set(offered.map(({ slug }) => slug));
      const lost = (id: string) => (operations.includes(id) && effect(id) !== "read" ? "unmarked" : null);
      // One that only got deprecated, or needs another scope, still runs and has no problem.
      const others = [...operations, ...writes].filter((id) => !known.has(id)).map((id) => ({ ...toProblem(id, effect(id), refusal(id) ?? lost(id)), offered: false }));
      const shown = offered.map((tool) => ({ ...toInfo(tool, lost(tool.slug)), offered: writable || tool.effect === "read" }));
      return { version: access.version, latest, review: await reviewOf(access.version, tools), tools: [...others, ...shown], locked: writable ? 0 : changing.size };
    });
  },
});

/** Best match first: the tools that contain the most of the query's words. */
function search(tools: CatalogTool[], query: string) {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (words.length === 0) return tools;
  return tools
    .map((tool) => {
      const [name, all] = [`${tool.slug} ${tool.name}`, tool.description].map((text) => text.toLowerCase());
      return { tool, score: words.reduce((sum, word) => sum + (name.includes(word) ? 3 : all.includes(word) ? 1 : 0), 0) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ tool }) => tool);
}

const searchResult = v.object({
  /** How many tools matched; at most 20 are listed. */
  total: v.number(),
  tools: v.array(v.object({ operation: v.string(), description: v.string(), effect: toolEffect })),
  /** The JSON Schema of the named tool's input, as JSON. */
  input: v.union(v.string(), v.null()),
});

/** For agents: finds tools that are on, or describes one of them with its input. */
export const find = action({
  args: { ...target, query: v.optional(v.string()), operation: v.optional(v.string()) },
  returns: searchResult,
  handler: async (ctx, { query, operation, ...args }): Promise<Infer<typeof searchResult>> => {
    const { service, access, operations, writes, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: false });
    // One that an admin turned on as a change needs an approval, also if it only reads by now.
    const effectOf = ({ slug, effect }: CatalogTool) => (writes.includes(slug) && effect === "read" ? "write" : effect);
    if (operation !== undefined) {
      ensure(operations.includes(operation) || writes.includes(operation)).isTrue(errors.toolOff);
      // Refused here for the same reasons as a run.
      const tool = await withComposio(ctx, key, (client) => client.runnable(operation, access.version, { write: writes.includes(operation) }));
      return { total: 1, tools: [{ operation: tool.slug, description: tool.description, effect: effectOf(tool) }], input: JSON.stringify(tool.input) };
    }
    // ponytail: reads the service's whole list for each search. Store it per version if agents search often.
    const offered = operations.length + writes.length > 0 ? (await withComposio(ctx, key, (client) => client.usable(service, access.version, access.scopes))).tools : [];
    const on = offered.filter(({ slug, effect }) => writes.includes(slug) || (operations.includes(slug) && effect === "read"));
    const matches = search(on, query ?? "");
    const tools = matches.slice(0, found).map((tool) => ({ operation: tool.slug, description: toInfo(tool).description, effect: effectOf(tool) }));
    return { total: matches.length, tools, input: null };
  },
});

/**
 * Turns tools on by name, after checking each one's marks at the connection's version, the one that was shown, and the newest.
 * What isn't a read goes on as a change, so agents can only ask for it. `changes` says in which group the admin saw them.
 */
export const allow = action({
  args: { ...target, operations, version: v.string(), changes: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, { operations, version, changes, ...args }): Promise<null> => {
    const names = [...new Set(operations)];
    ensure(names.length > 0 && names.length <= 1000).isTrue(errors.toolNames);
    const { service, access, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    ensure(version).eq(access.version, errors.reviewAgain);
    const { tools, changing } = await withComposio(ctx, key, (client) => client.usable(service, access.version, access.scopes));
    const effects = new Map(tools.map(({ slug, effect }) => [slug, effect]));
    // First, because the read-only sign-in's scopes can leave such a tool out of what is offered.
    if (!canWrite(access)) refuse(names.filter((id) => changing.has(id)), errors.moreAccess);
    refuse(names.filter((id) => !effects.has(id)), errors.notOffered);
    ensure(changes === undefined || names.every((id) => changing.has(id) === changes)).isTrue(errors.reviewAgain);
    await ctx.runMutation(internal.integrations.tools.save, { ...args, version: access.version, allowed: names, changing: names.filter((id) => changing.has(id)) });
    return null;
  },
});

/**
 * Turns on every tool on offer that only reads, or every one, in one save and without a limit on their number. `readOnly` also turns off what
 * changes data. One that was turned on as a change and only reads by now stays on and keeps needing approval.
 */
export const preset = action({
  args: { ...target, preset: v.union(v.literal("readOnly"), v.literal("all")), review: v.string() },
  returns: v.null(),
  handler: async (ctx, { preset, review, ...args }): Promise<null> => {
    const { service, access, operations, writes, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    const { tools, changing, effect } = await withComposio(ctx, key, (client) => client.usable(service, access.version, access.scopes));
    if (preset === "all" && !canWrite(access)) refuse([...changing], errors.moreAccess);
    ensure(review).eq(await reviewOf(access.version, tools), errors.reviewAgain);
    const on = [...operations, ...writes];
    const allowed = tools.filter((tool) => preset === "all" || tool.effect === "read").map(({ slug }) => slug);
    const removed = preset === "all" ? [] : on.filter((id) => effect(id) !== "read");
    await ctx.runMutation(internal.integrations.tools.save, { ...args, version: access.version, allowed, changing: allowed.filter((id) => changing.has(id)), removed, reviewed: on });
    return null;
  },
});

const changes = v.object({
  version: v.string(),
  latest: v.string(),
  /** Stands for everything that was shown, and what it was worked out from. */
  review: v.string(),
  /** Tools that are on and work differently in the newest version. */
  changed: v.array(toolInfo),
  /** Tools that are on and that the newest version doesn't offer. The update turns them off. */
  removed: v.array(toolInfo),
  /** How many tools are new. They start off. */
  added: v.number(),
});

/** Shows what the newest version changes. With `accept`, the `review` that was shown, it moves the connection there. */
export const update = action({
  args: { ...target, accept: v.optional(v.string()) },
  returns: changes,
  handler: async (ctx, { accept, ...args }): Promise<Infer<typeof changes>> => {
    const { service, access, operations: reads, writes, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    const operations = [...reads, ...writes];
    const { version } = access;
    const result = await withComposio(ctx, key, async (client) => {
      const { version: latest } = await client.current(service);
      if (latest === version) return { version, latest, review: latest, changed: [], removed: [], added: 0 };
      const [old, next] = await Promise.all([client.offered(service, version, access.scopes), client.usable(service, latest, access.scopes)]);
      const usable = next.tools.filter((tool) => canWrite(access) || tool.effect === "read");
      const [before, after] = [old, usable].map((tools) => new Map(tools.map((tool) => [tool.slug, tool])));
      const lost = (id: string) => reads.includes(id) && next.effect(id) !== "read";
      const removed = operations
        .filter((id) => !after.has(id) || lost(id))
        .map((id) => toProblem(id, next.effect(id), next.refusal(id) ?? (lost(id) ? "unmarked" : "dropped")));
      const changed = operations.flatMap((id) => {
        const [from, to] = [before.get(id), after.get(id)];
        const same = JSON.stringify([from?.description, from?.input, from?.effect]) === JSON.stringify([to?.description, to?.input, to?.effect]);
        return to && !same && !lost(id) ? [to] : [];
      });
      const added = [...after.keys()].filter((id) => !before.has(id) && !operations.includes(id)).length;
      const shown = [args.connectionId, version, [...operations].sort(), removed, added, changed.map(({ slug, description, input, effect }) => [slug, description, input, effect])];
      const review = `${latest}.${(await sha256(JSON.stringify(shown))).slice(0, 16)}`;
      return { version, latest, review, changed: changed.map((tool) => toInfo(tool)), removed, added };
    });
    if (accept === undefined) return result;
    ensure(accept).eq(result.review, errors.reviewAgain);
    if (result.latest === version) return result;
    const removed = result.removed.map(({ operation }) => operation);
    await ctx.runMutation(internal.integrations.tools.save, { ...args, version, next: result.latest, removed, reviewed: operations });
    return result;
  },
});

/** Saves what an action checked, if the connection still has the version it checked, and with `reviewed` the same tools on. */
export const save = internalMutation({
  args: { ...target, version: v.string(), allowed: v.optional(operations), changing: v.optional(operations), next: v.optional(v.string()), removed: v.optional(operations), reviewed: v.optional(operations) },
  returns: v.null(),
  handler: async (ctx, { allowed = [], changing = [], removed = [], reviewed, next, version, ...args }) => {
    const { userId, project } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    await requireConnected(ctx, row, project);
    const access = await ensure(row.access ?? null).notNull(errors.listed);
    const [reads, writes] = [row.operations ?? [], row.writes ?? []];
    const current = [...reads, ...writes];
    const same = !reviewed || (reviewed.length === current.length && reviewed.every((id) => current.includes(id)));
    ensure(access.version === version && same).isTrue(errors.reviewAgain);
    ensure(changing.length === 0 || canWrite(access)).isTrue(errors.moreAccess);
    // One that was on as a read and changes data now moves over. The other way around it keeps needing approval.
    const added = allowed.filter((id) => !writes.includes(id) && (changing.includes(id) || !reads.includes(id)));
    const kept = (ids: string[]) => ids.filter((id) => !removed.includes(id));
    await updateConnection(ctx, row._id, {
      operations: kept([...reads.filter((id) => !added.includes(id)), ...added.filter((id) => !changing.includes(id))]),
      writes: kept([...writes, ...added.filter((id) => changing.includes(id))]),
      access: { ...access, version: next ?? version },
    });
    const entry = { projectId: args.projectId, connectionId: row._id, userId };
    if (next) await audit(ctx, { ...entry, operation: `version:${next}`, removed });
    else for (const id of removed) await audit(ctx, { ...entry, operation: `disable:${id}` });
    for (const id of added) await audit(ctx, { ...entry, operation: `enable:${id}` });
    return null;
  },
});
