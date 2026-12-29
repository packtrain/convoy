import { v, type Infer } from "convex/values";
import { ProjectPermission } from "../../lib/authz/permissions";
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import { internalMutation, query, type QueryCtx } from "../_generated/server";
import { getAutomationById, normalizeAutomationId } from "../automations/lib/automationsRepo";
import { getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { usesIntegrations } from "../lib/contracts/automations";
import { chosenTool } from "../lib/contracts/integrations";
import { ensure } from "../lib/shared/ensure";
import { getUsersByIds } from "../users/lib/usersRepo";
import { errors } from "./errors";
import { automationToolLimit, deleteAutomationTool, insertAutomationTool, listAutomationTools } from "./lib/connectorAutomationToolsRepo";
import { audit, getConnection } from "./lib/connectorConnectionsRepo";
import { requirePerson } from "./lib/permissions";
import { onList, requireConnected, resolveConnection } from "./lib/resolution";
import { automationToolList } from "./lib/validators";

// Which tools an automation's threads use without asking (docs/specs/connectors.md#allow-for-an-automation).

/** Stands for what the automation does and its list, so an admin's click covers only what was on screen. `rule` is the number of the rule. */
const reviewOf = (rule: number, tools: Doc<"connectorAutomationTools">[]) => [rule, ...tools.map(({ _id }) => _id).sort()].join(".");

/** The rows that still count, with their connection. The others are over and only wait to be deleted. */
async function listed(ctx: QueryCtx, rows: Doc<"connectorAutomationTools">[]) {
  const ids = [...new Set(rows.map(({ connectionId }) => connectionId))];
  const connections = new Map(await Promise.all(ids.map(async (id) => [id, await getConnection(ctx, id)] as const)));
  return rows.flatMap((tool) => {
    const connection = connections.get(tool.connectionId);
    return connection && onList(connection, tool, tool.destructive) ? [{ tool, connection }] : [];
  });
}

/** The automation's list, for everyone who can see the automation. Null when it's gone or out of reach. */
export const get = query({
  args: { automationId: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(automationToolList, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof automationToolList> | null> => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const automationId = normalizeAutomationId(ctx, args.automationId);
    const automation = auth && automationId ? await getAutomationById(ctx, automationId) : null;
    if (!auth || !automation || !(await authorizeProjectAccess(ctx, auth.principal, automation.projectId, ProjectPermission.PROJECT_VIEW))) return null;
    const rows = await listAutomationTools(ctx, automation._id);
    const tools = (await listed(ctx, rows)).map(({ tool: { connectionId, operation, name, destructive }, connection }) => ({
      connectionId, operation, name, destructive, connection: connection.name, provider: connection.provider, service: connection.access?.name ?? connection.provider,
    }));
    const changes = tools.length > 0 ? automation.tools?.paused : undefined;
    const people = changes && new Map((await getUsersByIds(ctx, changes.map(({ by }) => by))).flatMap((user) => (user ? [[user._id, user.name ?? user.email] as const] : [])));
    const paused = changes?.map(({ by, ...change }) => ({ ...change, by: people?.get(by) ?? "A member" })) ?? null;
    return { review: reviewOf(automation.ruleNumber ?? 0, rows), paused, tools };
  },
});

/**
 * Saves the list an admin chose, or without `tools` confirms the one there is. Either way it counts for the automation as it is now, so
 * `review` has to be what the admin saw. `rule` is the rule's number when they did, if the same save changed it. Only for a person (`requirePerson`).
 */
export const save = internalMutation({
  args: { automationId: v.id("automations"), tools: v.optional(v.array(chosenTool)), review: v.optional(v.string()), rule: v.optional(v.number()), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { automationId, tools, review, rule, apiKey }) => {
    const { _id: userId } = await requirePerson(ctx, { apiKey });
    const automation = await ensure(getAutomationById(ctx, automationId)).notNull(errors.automation);
    const { projectId } = automation;
    const { project } = await requireAuthorizedProject(ctx, userId, projectId, ProjectPermission.PROJECT_UPDATE);
    const rows = await listAutomationTools(ctx, automationId);
    ensure(review).eq(reviewOf(rule ?? automation.ruleNumber ?? 0, rows), errors.automationStale);
    ensure(usesIntegrations(automation)).isTrue(errors.automationThread);
    const current = await listed(ctx, rows);
    const chosen = tools ?? current.map(({ tool }) => tool);
    ensure(chosen.length).lte(automationToolLimit, errors.automationToolLimit);
    const same = (a: Infer<typeof chosenTool>, b: Infer<typeof chosenTool>) => a.connectionId === b.connectionId && a.operation === b.operation && a.destructive === b.destructive;
    const kept = current.filter(({ tool }) => chosen.some((item) => same(item, tool))).map(({ tool }) => tool);
    const entry = { projectId, userId, automationId };
    for (const tool of rows.filter((row) => !kept.includes(row))) {
      await deleteAutomationTool(ctx, tool._id);
      await audit(ctx, { ...entry, connectionId: tool.connectionId, operation: `unautomation:${tool.operation}` });
    }
    for (const { connectionId, operation, name, destructive } of chosen.filter((item, index) => !kept.some((tool) => same(item, tool)) && chosen.findIndex((other) => same(item, other)) === index)) {
      const connection = await resolveConnection(ctx, { projectId, connectionId });
      await requireConnected(ctx, connection, project);
      const route = await ensure(connection.writes?.includes(operation) ? (connection.route ?? null) : null).notNull(errors.toolOff);
      await insertAutomationTool(ctx, { automationId, connectionId, operation, name, destructive, by: userId, route, identity: connection.identity });
      await audit(ctx, { ...entry, connectionId, operation: `automation:${operation}` });
    }
    await ctx.runMutation(internal.automations.core.openTools, { automationId, on: chosen.length > 0 });
    return null;
  },
});
