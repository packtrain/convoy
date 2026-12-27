import type { CatalogTool } from "@convoy/integrations";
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
import { requireConnected, resolveConnection, resolveRoute } from "./lib/resolution";
import { gatewayKey, toolInfo, type ToolInfo, type ToolProblem } from "./lib/validators";

// Which tools of a whole-account connection agents may use, read from the gateway's catalog (docs/specs/connectors.md#tools-from-the-catalog).

const connectionId = v.id("connectorConnections");
const target = { projectId: v.id("projects"), connectionId, apiKey: v.optional(v.string()) };
const operations = v.array(v.string());
/** The most one search returns. */
const found = 20;

/** For a tool whose description isn't on offer anymore. */
const toProblem = (operation: string, problem: ToolProblem | null): ToolInfo => ({ operation, name: operation, description: "", problem });

const toInfo = ({ slug, name, description }: CatalogTool): ToolInfo => ({
  operation: slug,
  name,
  description: description.length > 400 ? `${description.slice(0, 399)}…` : description,
  problem: null,
});

export const opened = internalQuery({
  args: { ...target, admin: v.boolean() },
  returns: v.object({ service: v.string(), access: serviceAccess, operations, key: gatewayKey }),
  handler: async (ctx, args) => {
    const { project } = await authorize(ctx, args, args.admin);
    const row = await resolveConnection(ctx, args);
    const access = await ensure(row.access ?? null).notNull(errors.listed);
    await requireConnected(ctx, row, project);
    const { account } = await resolveRoute(ctx, row.route!, project);
    return { service: row.provider, access, operations: row.operations ?? [], key: toGatewayKey(account!) };
  },
});

/** For admins: every tool on offer at the connection's version, and the ones that are on but can't run anymore. */
export const list = action({
  args: target,
  returns: v.object({ version: v.string(), latest: v.string(), tools: v.array(toolInfo) }),
  handler: async (ctx, args): Promise<{ version: string; latest: string; tools: ToolInfo[] }> => {
    const { service, access, operations, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    return withComposio(ctx, key, async (client) => {
      const { latest, tools: offered, refusal } = await client.usable(service, access.version, access.scopes);
      const known = new Set(offered.map(({ slug }) => slug));
      // One that only got deprecated, or needs another scope, still runs and has no problem.
      const others = operations.filter((id) => !known.has(id)).map((id) => toProblem(id, refusal(id)));
      return { version: access.version, latest, tools: [...others, ...offered.map(toInfo)] };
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
  tools: v.array(v.object({ operation: v.string(), description: v.string() })),
  /** The JSON Schema of the named tool's input, as JSON. */
  input: v.union(v.string(), v.null()),
});

/** For agents: finds tools that are on, or describes one of them with its input. */
export const find = action({
  args: { ...target, query: v.optional(v.string()), operation: v.optional(v.string()) },
  returns: searchResult,
  handler: async (ctx, { query, operation, ...args }): Promise<Infer<typeof searchResult>> => {
    const { service, access, operations, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: false });
    if (operation !== undefined) {
      ensure(operations.includes(operation)).isTrue(errors.toolOff);
      const { slug, description, input } = await withComposio(ctx, key, (client) => client.describe(operation, access.version));
      return { total: 1, tools: [{ operation: slug, description }], input: JSON.stringify(input) };
    }
    // ponytail: reads the service's whole list for each search. Store it per version if agents search often.
    const offered = operations.length > 0 ? await withComposio(ctx, key, (client) => client.offered(service, access.version, access.scopes)) : [];
    const matches = search(offered.filter(({ slug }) => operations.includes(slug)), query ?? "");
    const tools = matches.slice(0, found).map((tool) => ({ operation: tool.slug, description: toInfo(tool).description }));
    return { total: matches.length, tools, input: null };
  },
});

/** Turns tools on by name, after checking each one's marks at the connection's version, the one that was shown, and the newest. */
export const allow = action({
  args: { ...target, operations, version: v.string() },
  returns: v.null(),
  handler: async (ctx, { operations, version, ...args }): Promise<null> => {
    const names = [...new Set(operations)];
    ensure(names.length > 0 && names.length <= 1000).isTrue(errors.toolNames);
    const { service, access, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    ensure(version).eq(access.version, errors.reviewAgain);
    const { tools } = await withComposio(ctx, key, (client) => client.usable(service, access.version, access.scopes));
    const usable = new Set(tools.map(({ slug }) => slug));
    const missing = names.filter((id) => !usable.has(id));
    if (missing.length > 0) throw new ConvexError(`${errors.notOffered} ${missing.slice(0, 5).join(", ")}`);
    await ctx.runMutation(internal.integrations.tools.save, { ...args, version: access.version, allowed: names });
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
    const { service, access, operations, key } = await ctx.runQuery(internal.integrations.tools.opened, { ...args, admin: true });
    const { version } = access;
    const result = await withComposio(ctx, key, async (client) => {
      const latest = await client.latest(service);
      if (latest === version) return { version, latest, review: latest, changed: [], removed: [], added: 0 };
      const [old, next] = await Promise.all([client.offered(service, version, access.scopes), client.usable(service, latest, access.scopes)]);
      const [before, after] = [old, next.tools].map((tools) => new Map(tools.map((tool) => [tool.slug, tool])));
      const removed = operations.filter((id) => !after.has(id)).map((id) => toProblem(id, next.refusal(id) ?? "dropped"));
      const changed = operations.flatMap((id) => {
        const [from, to] = [before.get(id), after.get(id)];
        const same = JSON.stringify([from?.description, from?.input]) === JSON.stringify([to?.description, to?.input]);
        return to && !same ? [to] : [];
      });
      const added = [...after.keys()].filter((id) => !before.has(id) && !operations.includes(id)).length;
      const shown = [args.connectionId, version, [...operations].sort(), removed, added, changed.map(({ slug, description, input }) => [slug, description, input])];
      const review = `${latest}.${(await sha256(JSON.stringify(shown))).slice(0, 16)}`;
      return { version, latest, review, changed: changed.map(toInfo), removed, added };
    });
    if (accept === undefined) return result;
    ensure(accept).eq(result.review, errors.reviewAgain);
    if (result.latest === version) return result;
    const removed = result.removed.map(({ operation }) => operation);
    await ctx.runMutation(internal.integrations.tools.save, { ...args, version, next: result.latest, removed, reviewed: operations });
    return result;
  },
});

/** Saves what an action checked, if the connection still has the version it checked, and for an update the same tools on. */
export const save = internalMutation({
  args: { ...target, version: v.string(), allowed: v.optional(operations), next: v.optional(v.string()), removed: v.optional(operations), reviewed: v.optional(operations) },
  returns: v.null(),
  handler: async (ctx, { allowed = [], removed = [], reviewed, next, version, ...args }) => {
    const { userId, project } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    await requireConnected(ctx, row, project);
    const access = await ensure(row.access ?? null).notNull(errors.listed);
    const current = row.operations ?? [];
    const same = !reviewed || (reviewed.length === current.length && reviewed.every((id) => current.includes(id)));
    ensure(access.version === version && same).isTrue(errors.reviewAgain);
    const added = allowed.filter((id) => !current.includes(id));
    await updateConnection(ctx, row._id, {
      operations: [...current, ...added].filter((id) => !removed.includes(id)),
      access: { ...access, version: next ?? version },
    });
    const entry = { projectId: args.projectId, connectionId: row._id, userId };
    if (next) await audit(ctx, { ...entry, operation: `version:${next}`, removed });
    for (const id of added) await audit(ctx, { ...entry, operation: `enable:${id}` });
    return null;
  },
});
