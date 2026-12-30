import { v, type Infer } from "convex/values";
import { ProjectPermission } from "../../lib/authz/permissions";
import { appRoute } from "../../lib/navigation/routes";
import { href } from "../../lib/navigation/target";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { getAutomationById, normalizeAutomationId } from "../automations/lib/automationsRepo";
import { getReachableThread } from "../cli/lib/permissions";
import { getThreadById } from "../cli/threads/lib/cliThreadsRepo";
import { getOptionalAuthenticatedAccess, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { authorizeProjectAccess, hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { usesIntegrations } from "../lib/contracts/automations";
import { chosenTool, type ChosenTool } from "../lib/contracts/integrations";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { getActiveProjectById } from "../projects/lib/projectsRepo";
import { getUsersByIds } from "../users/lib/usersRepo";
import { errors } from "./errors";
import { withComposio } from "./lib/composio";
import { deleteAutomationRequest, insertAutomationRequest, listAutomationRequests, listProjectRequests, listThreadRequests } from "./lib/connectorAutomationRequestsRepo";
import { automationToolLimit, deleteAutomationTool, insertAutomationTool, listAutomationTools } from "./lib/connectorAutomationToolsRepo";
import { audit, listConnections } from "./lib/connectorConnectionsRepo";
import { authorizeChange, requirePerson } from "./lib/permissions";
import { connectionReader, onList, openAutomation, requireConnected, resolveConnection, type ConnectionReader } from "./lib/resolution";
import { automationRequest, automationToolList, type AutomationRequest } from "./lib/validators";

// Which tools an automation's threads use without asking (docs/specs/connectors.md#allow-for-an-automation).

/** Stands for what the automation does and its list, so an admin's click covers only what was on screen. `rule` is the number of the rule. */
const reviewOf = (rule: number, tools: Doc<"connectorAutomationTools">[]) => [rule, ...tools.map(({ _id }) => _id).sort()].join(".");

const sameTool = (a: ChosenTool, b: ChosenTool) => a.connectionId === b.connectionId && a.operation === b.operation;

type Row = Doc<"connectorAutomationTools"> | Doc<"connectorAutomationRequests">;

/** The rows that still count, with their connection. The others are over and only wait to be deleted. */
async function listed<T extends Row>(rows: T[], read: ConnectionReader) {
  const found = await Promise.all(rows.map(async (tool) => ({ tool, connection: await read(tool.connectionId) })));
  return found.flatMap(({ tool, connection }) => (connection && onList(connection, tool, tool.destructive) ? [{ tool, connection }] : []));
}

type Listed = { tool: Row; connection: Doc<"connectorConnections"> };
const toShown = ({ tool: { connectionId, operation, name, destructive }, connection }: Listed) => ({
  connectionId, operation, name, destructive, connection: connection.name, provider: connection.provider, service: connection.access?.name ?? connection.provider,
});

async function namesOf(ctx: QueryCtx, ids: Id<"users">[]) {
  const names = new Map((await getUsersByIds(ctx, ids)).flatMap((user) => (user ? [[user._id, user.name ?? user.email] as const] : [])));
  return (id: Id<"users">) => names.get(id) ?? "A member";
}

/** The changes that an admin has to confirm, with the people's names. Null when there are none, or nothing is on the list anymore. */
async function pausedBy(ctx: QueryCtx, { tools }: Doc<"automations">, list: Listed[]) {
  const changes = list.length > 0 ? tools?.paused : undefined;
  if (!changes) return null;
  const nameOf = await namesOf(ctx, changes.map(({ by }) => by));
  return changes.map(({ by, ...change }) => ({ ...change, by: nameOf(by) }));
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
    const read = connectionReader(ctx);
    const rows = await listAutomationTools(ctx, automation._id);
    const list = await listed(rows, read);
    const requested = await listed(await listAutomationRequests(ctx, automation._id), read);
    return { review: reviewOf(automation.ruleNumber ?? 0, rows), paused: await pausedBy(ctx, automation, list), tools: list.map(toShown), requested: requested.map(toShown) };
  },
});

async function requireAdmin(ctx: QueryCtx, projectId: Id<"projects">, apiKey?: string) {
  const { _id: userId } = await requirePerson(ctx, { apiKey });
  const { project } = await requireAuthorizedProject(ctx, userId, projectId, ProjectPermission.PROJECT_UPDATE);
  return { userId, project };
}
type Admin = Awaited<ReturnType<typeof requireAdmin>>;

/**
 * Saves the list an admin chose, or without `tools` confirms the one there is. Either way it counts for the automation as it is now, so
 * `review` has to be what the admin saw. `rule` is the rule's number when they did, if the same save changed it. Only for a person (`requirePerson`).
 */
export const save = internalMutation({
  args: { automationId: v.id("automations"), tools: v.optional(v.array(chosenTool)), review: v.optional(v.string()), rule: v.optional(v.number()), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { automationId, tools, review, rule, apiKey }) => {
    await requirePerson(ctx, { apiKey });
    const automation = await ensure(getAutomationById(ctx, automationId)).notNull(errors.automation);
    const admin = await requireAdmin(ctx, automation.projectId, apiKey);
    const rows = await listAutomationTools(ctx, automationId);
    ensure(review).eq(reviewOf(rule ?? automation.ruleNumber ?? 0, rows), errors.automationStale);
    await saveList(ctx, admin, automation, { rows, tools }, connectionReader(ctx));
    return null;
  },
});

/** `rows` is the list as it is, and without `tools` it stays. The caller checked that the admin saw it. */
async function saveList(ctx: MutationCtx, { userId, project }: Admin, automation: Doc<"automations">, { rows, tools }: { rows: Doc<"connectorAutomationTools">[]; tools?: ChosenTool[] }, read: ConnectionReader) {
  const { _id: automationId, projectId, ruleNumber = 0 } = automation;
  ensure(usesIntegrations(automation)).isTrue(errors.automationThread);
  const current = await listed(rows, read);
  const chosen = tools ?? current.map(({ tool }) => tool);
  ensure(chosen.length).lte(automationToolLimit, errors.automationToolLimit);
  const same = (a: ChosenTool, b: ChosenTool) => sameTool(a, b) && a.destructive === b.destructive;
  const kept = current.filter(({ tool }) => chosen.some((item) => same(item, tool))).map(({ tool }) => tool);
  for (const request of await listAutomationRequests(ctx, automationId)) if (chosen.some((item) => same(item, request))) await deleteAutomationRequest(ctx, request._id);
  const entry = { projectId, userId, automationId };
  for (const tool of rows.filter((row) => !kept.includes(row))) {
    await deleteAutomationTool(ctx, tool._id);
    await audit(ctx, { ...entry, connectionId: tool.connectionId, operation: `unautomation:${tool.operation}` });
  }
  const fresh = chosen.filter((item, index) => !kept.some((tool) => same(item, tool)) && chosen.findIndex((other) => same(item, other)) === index);
  for (const [connectionId, own] of Map.groupBy(fresh, (tool) => tool.connectionId)) {
    const connection = await resolveConnection(ctx, { projectId, connectionId }, read);
    await requireConnected(ctx, connection, project);
    for (const { operation, name, destructive } of own) {
      const route = await ensure(connection.writes?.includes(operation) ? (connection.route ?? null) : null).notNull(errors.toolOff);
      await insertAutomationTool(ctx, { automationId, connectionId, operation, name, destructive, by: userId, route, identity: connection.identity });
      await audit(ctx, { ...entry, connectionId, operation: `automation:${operation}` });
    }
  }
  await ctx.runMutation(internal.automations.core.openTools, { automationId, from: chosen.length > 0 ? ruleNumber : null });
}

/** Adds to what is on the list, for an admin who saw what the automation does now. */
async function addTools(ctx: MutationCtx, admin: Admin, automation: Doc<"automations">, added: ChosenTool[], read: ConnectionReader) {
  const rows = await listAutomationTools(ctx, automation._id);
  const kept = (await listed(rows, read)).map(({ tool }) => tool).filter((tool) => !added.some((item) => sameTool(item, tool)));
  await saveList(ctx, admin, automation, { rows, tools: [...kept, ...added] }, read);
}

/** Adds the tool of a card to the list of the automation that started the card's thread (docs/specs/connectors.md#on-a-card). */
export const allowFromCard = internalMutation({
  args: { threadId: v.optional(v.id("cliThreads")), projectId: v.id("projects"), userId: v.id("users"), tool: chosenTool },
  returns: v.null(),
  handler: async (ctx, { threadId, tool, ...card }) => {
    const thread = threadId ? await getThreadById(ctx, threadId) : null;
    const automation = await ensure(openAutomation(ctx, thread, card)).notNull(errors.automationAllow);
    await addTools(ctx, await requireAdmin(ctx, automation.projectId), automation, [tool], connectionReader(ctx));
    return null;
  },
});

// What an agent asks an admin for (docs/specs/connectors.md#when-an-agent-asks).

const caller = { automationId: v.id("automations"), created: v.optional(v.boolean()), apiKey: v.optional(v.string()), ...attributionTokenArgs };
/** `waiting` is false when everything is on the list already. */
const asked = v.object({ waiting: v.boolean(), next: v.string() });

/** The project of an automation that the caller may ask for. */
export const target = internalQuery({
  args: { automationId: v.id("automations"), apiKey: v.optional(v.string()) },
  returns: v.id("projects"),
  handler: async (ctx, { automationId, apiKey }) => {
    const automation = await ensure(getAutomationById(ctx, automationId)).notNull(errors.automation);
    await authorizeChange(ctx, { projectId: automation.projectId, apiKey });
    ensure(usesIntegrations(automation)).isTrue(errors.automationThread);
    return automation.projectId;
  },
});

/** Asks for tools by name, after checking with the gateway what each one does. It allows nothing. */
export const request = action({
  args: { ...caller, tools: v.array(v.object({ connectionId: v.id("connectorConnections"), operation: v.string() })) },
  returns: asked,
  handler: async (ctx, { tools, ...args }): Promise<Infer<typeof asked>> => {
    const { automationId, apiKey } = args;
    ensure(tools.length > 0 && tools.length <= automationToolLimit).isTrue(errors.automationToolLimit);
    const projectId: Id<"projects"> = await ctx.runQuery(internal.integrations.automationTools.target, { automationId, apiKey });
    const chosen = await Promise.all([...Map.groupBy(tools, (tool) => tool.connectionId)].map(async ([connectionId, own]) => {
      const { access, operations, writes, key } = await ctx.runQuery(internal.integrations.tools.opened, { projectId, connectionId, apiKey, admin: false });
      const names = [...new Set(own.map((tool) => tool.operation))];
      for (const name of names) {
        ensure(operations.includes(name)).isFalse(errors.automationRead(name));
        ensure(writes.includes(name)).isTrue(errors.automationToolOff(name));
      }
      const found = await withComposio(ctx, key, (client) => Promise.all(names.map((name) => client.runnable(name, access.version, { write: true }))));
      return found.map(({ slug, name, effect }) => ({ connectionId, operation: slug, name, destructive: effect === "destructive" }));
    }));
    return ctx.runMutation(internal.integrations.automationTools.add, { ...args, tools: chosen.flat() });
  },
});

export const add = internalMutation({
  args: { ...caller, tools: v.array(chosenTool) },
  returns: asked,
  handler: async (ctx, { automationId, created, tools, apiKey, attributionToken }): Promise<Infer<typeof asked>> => {
    const automation = await ensure(getAutomationById(ctx, automationId)).notNull(errors.automation);
    const { projectId } = automation;
    const { project, ...principal } = await authorizeChange(ctx, { projectId, apiKey });
    ensure(usesIntegrations(automation)).isTrue(errors.automationThread);
    const { userId } = principal;
    const attribution = await verifyThreadContext(attributionToken, principal);
    const threadId = attribution?.kind === "thread" ? attribution.threadId : undefined;
    const read = connectionReader(ctx);
    const list = automation.tools?.paused ? [] : await listed(await listAutomationTools(ctx, automationId), read);
    const missing = tools.filter((tool) => !list.some((item) => sameTool(item.tool, tool) && (item.tool.destructive || !tool.destructive)));
    const before = await listAutomationRequests(ctx, automationId);
    const repeated = before.filter((row) => missing.some((tool) => sameTool(row, tool)));
    ensure(before.length - repeated.length + missing.length).lte(automationToolLimit, errors.automationToolLimit);
    for (const { _id } of repeated) await deleteAutomationRequest(ctx, _id);
    for (const { connectionId, operation, name, destructive } of missing) {
      const connection = await resolveConnection(ctx, { projectId, connectionId }, read);
      const route = await ensure(connection.writes?.includes(operation) ? (connection.route ?? null) : null).notNull(errors.toolOff);
      await insertAutomationRequest(ctx, { automationId, projectId, connectionId, operation, name, destructive, by: userId, created, threadId, route, identity: connection.identity });
      await audit(ctx, { projectId, userId, automationId, connectionId, operation: `request-automation:${operation}`, attribution });
    }
    if (missing.length === 0) return { waiting: false, next: "A project admin allowed these tools for the automation already." };
    // Only an admin sees the card, and only in their own thread.
    const inThread = threadId && (await getReachableThread(ctx, threadId)) && (await hasProjectAccess(ctx, principal, project, ProjectPermission.PROJECT_UPDATE));
    if (inThread) return { waiting: true, next: "The user has to allow it, on the card in this thread. Each automation has its own card, and they can allow all at once. Until then, the automation's threads ask before each change." };
    const organization = await ensure(getActiveOrganizationById(ctx, project.organizationId)).notNull(errors.organization);
    const url = getAppUrlBase() + href(appRoute.projectSettings(organization.slug, project.alias, "automations"));
    return { waiting: true, next: `A project admin has to allow it. Give the user this URL: ${url}. Until then, the automation's threads ask before each change.` };
  },
});

/** Whether a project has more than one connection of a service. Reads each project's connections once in a transaction. */
function ambiguityReader(ctx: QueryCtx) {
  const found = new Map<Id<"projects">, ReturnType<typeof listConnections>>();
  return async (id: Id<"projects">) => {
    const connections = await (found.get(id) ?? found.set(id, listConnections(ctx, id)).get(id)!);
    return (provider: string) => connections.filter((connection) => connection.provider === provider).length > 1;
  };
}
/** What the cards of one transaction read together. */
const cardReaders = (ctx: QueryCtx) => ({ read: connectionReader(ctx), ambiguity: ambiguityReader(ctx) });
type CardReaders = ReturnType<typeof cardReaders>;

const cardOf = ({ threadId, by }: Doc<"connectorAutomationRequests">): string => threadId ?? by;

/** The cards of one automation, without what doesn't count anymore. */
async function requestsOf(ctx: QueryCtx, automation: Doc<"automations">, viewer: Id<"users">, readers: CardReaders) {
  const cards = [...Map.groupBy(await listAutomationRequests(ctx, automation._id), cardOf)];
  const found = await Promise.all(cards.map(async ([card, rows]) => ({ rows, request: await toRequest(ctx, automation, { card, waiting: rows, viewer }, readers) })));
  return found.flatMap(({ rows, request }) => (request ? [{ rows, request }] : []));
}

/** One card, or null when nothing on it counts anymore. */
async function toRequest(
  ctx: QueryCtx, automation: Doc<"automations">, { card, waiting, viewer }: { card: string; waiting: Doc<"connectorAutomationRequests">[]; viewer: Id<"users"> }, { read, ambiguity }: CardReaders
): Promise<AutomationRequest | null> {
  const requests = await listed(waiting, read);
  const project = requests.length > 0 ? await getActiveProjectById(ctx, automation.projectId) : null;
  const organization = project && (await getActiveOrganizationById(ctx, project.organizationId));
  if (!project || !organization || !usesIntegrations(automation)) return null;
  const { trigger, actions, name, actingUserId } = automation;
  const { by } = requests[0].tool;
  const nameOf = await namesOf(ctx, [by, actingUserId]);
  const rows = await listAutomationTools(ctx, automation._id);
  const list = await listed(rows, read);
  const paused = await pausedBy(ctx, automation, list);
  const existing = paused ? list.filter(({ tool }) => !requests.some((item) => sameTool(item.tool, tool))) : [];
  const shown = [...existing, ...requests];
  const isAmbiguous = await ambiguity(project._id);
  const tools = shown.map((item) => ({ ...toShown(item), ambiguous: isAmbiguous(item.connection.provider) }));
  const thread = actions.find((action) => action.kind === "start_thread");
  return {
    automationId: automation._id,
    card,
    name,
    review: JSON.stringify([reviewOf(automation.ruleNumber ?? 0, rows), name, shown.map(({ tool }, index) => [tool._id, tools[index].connection, tools[index].ambiguous])]),
    paused,
    tools,
    trigger: trigger.kind,
    hasConditions: trigger.conditions.length > 0,
    outsideAuthors: trigger.outsideAuthors === true,
    askedBy: nameOf(by),
    runsAs: actingUserId === viewer ? null : nameOf(actingUserId),
    created: requests.some(({ tool }) => tool.created),
    prompt: thread && "prompt" in thread.composer ? thread.composer.prompt.displayContent : "",
    project: { name: project.name, alias: project.alias, organizationSlug: organization.slug },
  };
}

/** What waits for the viewer's decision in a thread of theirs, or in a whole project. Empty for anyone who isn't a project admin. */
export const pending = query({
  args: { threadId: v.optional(v.id("cliThreads")), projectId: v.optional(v.id("projects")) },
  returns: v.array(automationRequest),
  handler: async (ctx, { threadId, projectId }): Promise<AutomationRequest[]> => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = threadId ? (await listThreadRequests(ctx, threadId)).filter((row) => row.by === user._id) : projectId ? await listProjectRequests(ctx, projectId) : [];
    const admin = new Map(await Promise.all([...new Set(rows.map((row) => row.projectId))].map(async (id) => [id, await hasProjectAccess(ctx, user._id, id, ProjectPermission.PROJECT_UPDATE)] as const)));
    const ids = new Set(rows.filter((row) => admin.get(row.projectId)).map((row) => row.automationId));
    const readers = cardReaders(ctx);
    const found = await Promise.all([...ids].map(async (id) => {
      const automation = await getAutomationById(ctx, id);
      return automation ? requestsOf(ctx, automation, user._id, readers) : [];
    }));
    return found.flat().map(({ request }) => request).filter(({ card }) => !threadId || card === threadId);
  },
});

/** An admin's one click on all the cards in `items`, or on none if any changed since it was shown. It takes no API key (`requirePerson`). */
export const decide = mutation({
  args: { items: v.array(v.object({ automationId: v.id("automations"), review: v.string() })), allow: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { items, allow }) => {
    await requirePerson(ctx);
    const readers = cardReaders(ctx);
    const { read } = readers;
    const admins = new Map<Id<"projects">, Admin>();
    for (const [automationId, own] of Map.groupBy(items, (item) => item.automationId)) {
      const automation = await ensure(getAutomationById(ctx, automationId)).notNull(errors.automation);
      const { projectId } = automation;
      const admin = admins.get(projectId) ?? (await requireAdmin(ctx, projectId));
      admins.set(projectId, admin);
      // A review names its requests, so what others asked for the same automation stays.
      const answered = (await requestsOf(ctx, automation, admin.userId, readers)).filter(({ request }) => own.some(({ review }) => review === request.review));
      ensure(answered.length).eq(own.length, errors.automationStale);
      const requests = answered.flatMap(({ rows }) => rows);
      for (const { _id } of requests) await deleteAutomationRequest(ctx, _id);
      if (allow) await addTools(ctx, admin, automation, (await listed(requests, read)).map(({ tool }) => tool), read);
      else for (const { connectionId, operation } of requests) await audit(ctx, { projectId, userId: admin.userId, automationId, connectionId, operation: `decline-automation:${operation}` });
    }
    return null;
  },
});
