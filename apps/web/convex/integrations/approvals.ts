import { GatewayError, type CatalogTool } from "@convoy/integrations";
import { ConvexError, v, type Infer } from "convex/values";
import { appRoute } from "../../lib/navigation/routes";
import { href } from "../../lib/navigation/target";
import { ProjectPermission } from "../../lib/authz/permissions";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, mutation, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { getOptionalAuthenticatedUser } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { approvalTool, callOutcome, connectionRoute, coversTool } from "../lib/contracts/integrations";
import type { DecidedChange } from "../lib/contracts/validators";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { getReachableThread } from "../cli/lib/permissions";
import { getThreadById } from "../cli/threads/lib/cliThreadsRepo";
import { getActiveProjectById } from "../projects/lib/projectsRepo";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { errors } from "./errors";
import { gatewayFailures, inputProblem, openComposio, toGatewayKey, toToolResult, type ComposioClient } from "./lib/composio";
import {
  approvalLifetimeMs,
  changeLimit,
  deleteApproval,
  getApproval,
  getHistory,
  insertApproval,
  listPersonPending,
  listSameChange,
  listThreadPending,
  normalizeApprovalId,
  pendingLimit,
  requestLifetimeMs,
  updateApproval,
} from "./lib/connectorApprovalsRepo";
import { deleteAutomationTool } from "./lib/connectorAutomationToolsRepo";
import { audit, getConnection, updateConnection } from "./lib/connectorConnectionsRepo";
import { deleteGrant, getThreadGrant, insertGrant } from "./lib/connectorThreadGrantsRepo";
import { sha256 } from "./lib/credentials";
import { getGatewayAccount, rejectGatewayKey } from "./lib/gatewayAccountsRepo";
import { authorizeChange, requirePerson } from "./lib/permissions";
import { alwaysAsks, decideCall, granted, holds, listedTool, onList, openAutomation, requireConnected, resolveConnection, sameTarget, startedByAutomation } from "./lib/resolution";
import { approvalAsked as asked, approvalCard, approvalPage, approvalState, changeResult, gatewayKey, toApprovalCard, toolResult, type ApprovalCard, type ApprovalState, type GatewayKey } from "./lib/validators";

// A change an agent asks for: one person's decision on it and its single run, or a run that the project or its person allowed before (docs/specs/connectors.md#approvals).

const approvalId = v.id("connectorApprovals");
const connectionId = v.id("connectorConnections");
const caller = { projectId: v.id("projects"), apiKey: v.optional(v.string()), ...attributionTokenArgs };
const failure = v.object({ error: v.string() });
/** The most bytes of input and tool in a request. `pending` reads up to 220 of them, and Convex reads 16 MB at most. */
const longestInput = 50_000;
const bytes = (text: string) => new TextEncoder().encode(text).length;

type Caller = { projectId: Id<"projects">; apiKey?: string; attributionToken?: string };
type Bound = Pick<Doc<"connectorApprovals">, "projectId" | "connectionId" | "operation" | "resourceId" | "version" | "route" | "identity">;

/** Everything an approval is bound to still holds, or it throws. A connection made again to the same account is another one. */
async function requireBound(ctx: QueryCtx, project: Doc<"projects">, bound: Bound) {
  const row = await resolveConnection(ctx, bound);
  ensure(decideCall(row, bound.operation).kind).eq("ask", errors.toolOff);
  ensure(row.resources.includes(bound.resourceId)).isTrue(errors.denied);
  await requireConnected(ctx, row, project);
  const { route, access, identity } = row;
  ensure(!!route && !!access && sameTarget({ route, version: access.version, identity }, bound)).isTrue(errors.approvalStale);
  return row;
}

type Names = Doc<"connectorApprovals">["names"];

/** What the card calls everything. The person decides by these names, so a request with an old one is over. */
async function toNames(ctx: QueryCtx, project: Doc<"projects">, row: Doc<"connectorConnections">, { route, resourceId }: Pick<Bound, "route" | "resourceId">): Promise<Names> {
  const organization = await ensure(getActiveOrganizationById(ctx, project.organizationId)).notNull(errors.organization);
  return {
    connection: row.name,
    service: row.access!.name,
    gateway: (await getGatewayAccount(ctx, route.gatewayAccountId))?.name ?? "",
    resource: row.options?.find((option) => option.id === resourceId)?.name ?? resourceId,
    project: `${project.name} (${organization.slug}/${project.alias})`,
  };
}

const sameNames = (a: Names, b: Names) => (Object.keys(a) as (keyof Names)[]).every((key) => a[key] === b[key]);

/** The same value has the same text, whatever order its fields came in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, item]) => [name, canonical(item)])
  );
}

/** The tool as the person sees it, with the inputs the agent left out: a default can decide what happens. */
function toApprovalTool({ name, description, effect, input: schema }: CatalogTool, input: object): Infer<typeof approvalTool> {
  const properties = typeof schema.properties === "object" && schema.properties ? Object.entries(schema.properties) : [];
  const unset = properties
    .filter(([id]) => !Object.hasOwn(input, id))
    .map(([id, field]: [string, unknown]) => {
      const known = typeof field === "object" && field !== null && "default" in field;
      return { name: id, default: known ? JSON.stringify(field.default) : null };
    });
  return { name, description: description.length > 1000 ? `${description.slice(0, 1000)}…` : description, destructive: effect === "destructive", unset };
}

async function toUrl(ctx: QueryCtx, { _id }: Doc<"connectorApprovals">, project: Doc<"projects">) {
  const organization = await ensure(getActiveOrganizationById(ctx, project.organizationId)).notNull(errors.organization);
  return getAppUrlBase() + href(appRoute.connectorApproval(organization.slug, project.alias, _id));
}

function howToRun({ _id, projectId }: Pick<Doc<"connectorApprovals">, "_id" | "projectId">) {
  return `\`convoy connectors run --project ${projectId} --approval ${_id}\` or run_connector with only projectId ${projectId} and approvalId ${_id}`;
}

/** The thread whose agent asked, if the person can still open it. It can be another project's. */
async function getOpenThread(ctx: QueryCtx, { threadId, userId }: Doc<"connectorApprovals">) {
  const thread = threadId ? await getThreadById(ctx, threadId) : null;
  return thread && !thread.isDeleted && (await hasProjectAccess(ctx, userId, thread.projectId, ProjectPermission.CLI_THREAD)) ? thread : null;
}

async function toState(ctx: QueryCtx, row: Doc<"connectorApprovals">, project: Doc<"projects">): Promise<ApprovalState> {
  const { _id, status } = row;
  const url = await toUrl(ctx, row, project);
  const run = `run it with ${howToRun(row)}`;
  // Only where the person sees the card and the decision can come back.
  const wait = row.threadId && (await getOpenThread(ctx, row)) && (await getReachableThread(ctx, row.threadId))
    ? "Nothing ran yet. The user has to approve it in Convoy, on the card in this thread. End your turn: Convoy sends a message here once they decide. If they approve,"
    : "Nothing ran yet. Give the user this URL to approve it in Convoy, and wait until they say they did. Then";
  return { approvalId: _id, status, url, next: status === "approved" ? `Approved. Now ${run}.` : `${wait} ${run}. Don't ask again for the same change.` };
}

type Ask = Caller & Bound & { input: string; key: GatewayKey };

/** Checks the call with the gateway. Then it runs if that is allowed already, and otherwise the person sees it. */
export async function requestChange(ctx: ActionCtx, { key, input, ...bound }: Ask): Promise<Infer<typeof asked> | Infer<typeof failure> | Infer<typeof toolResult>> {
  const { projectId, apiKey, attributionToken, connectionId, resourceId, operation, version } = bound;
  const target = { projectId, apiKey, attributionToken, connectionId, operation: `request:${operation}` };
  const found = await checked(ctx, key, { ...target, resourceId }, (client) => client.runnable(operation, version, { write: true }));
  if ("error" in found) return found;
  const values = JSON.parse(input);
  const tool = toApprovalTool(found.tool, values);
  const problem = bytes(input) + bytes(JSON.stringify(tool)) > longestInput ? errors.inputLong : inputProblem(found.tool, values);
  if (problem) {
    await ctx.runMutation(internal.integrations.approvals.refuse, { ...target, resourceId, outcome: "denied" });
    return { error: problem };
  }
  const digest = await sha256(JSON.stringify(canonical([operation, resourceId, values])));
  const created = await ctx.runMutation(internal.integrations.approvals.create, { ...bound, input, digest, tool, keyVersion: key.keyVersion });
  if (!("auditId" in created)) return { connectionId, resourceId, approval: created };
  const { projectId: project, route } = bound;
  return send(ctx, found, { projectId: project, apiKey, connectionId, resourceId, operation, route, input, keyVersion: key.keyVersion, ...created });
}

type Sending = Pick<Bound, "projectId" | "connectionId" | "resourceId" | "operation" | "route"> & {
  apiKey?: string; input: string; keyVersion: number; auditId: Id<"connectorAudit">; approvalId: Id<"connectorApprovals">;
};

/** Sends a change that its row already counts as used, once, and records what came of it. */
async function send(ctx: ActionCtx, { client, tool }: { client: ComposioClient; tool: CatalogTool }, { route, input, ...call }: Sending): Promise<Infer<typeof failure> | Infer<typeof toolResult>> {
  const answer = await client.run(tool, route, JSON.parse(input)).then(toChangeResult, (cause: unknown) => {
    const reason = cause instanceof GatewayError ? cause.reason : "uncertain";
    // The service answered, but too long to read: whether it changed anything is open.
    return reason === "large" || reason === "uncertain" ? unknownChange : gatewayFailures[reason];
  });
  const allowed = await ctx.runMutation(internal.integrations.connectors.finish, { ...call, outcome: answer.outcome });
  if ("found" in answer) return allowed ? { connectionId: call.connectionId, resourceId: call.resourceId, ...answer.found } : { error: errors.changeWithheld };
  // Without access, not what the service said. Everything else here is Convoy's own text.
  return { error: allowed || answer.outcome !== "provider" ? answer.error : errors.changeFailedWithheld };
}

/** Asks the gateway about the tool before anything runs. A failure is recorded and says why. */
async function checked(
  ctx: ActionCtx,
  { sealed, binding, gatewayAccountId, keyVersion }: GatewayKey,
  target: Caller & { connectionId: Id<"connectorConnections">; resourceId: string; operation: string },
  ask: (client: ComposioClient) => Promise<CatalogTool>
): Promise<{ client: ComposioClient; tool: CatalogTool } | { error: string }> {
  try {
    const client = await openComposio(sealed, binding);
    return { client, tool: await ask(client) };
  } catch (cause) {
    if (!(cause instanceof GatewayError)) throw cause;
    const { outcome, error } = gatewayFailures[cause.reason];
    await ctx.runMutation(internal.integrations.approvals.refuse, { ...target, outcome, rejected: outcome === "credential" ? { gatewayAccountId, keyVersion } : undefined });
    return { error };
  }
}

/** Records a request or a run that the gateway or the tool's own schema stopped. */
export const refuse = internalMutation({
  args: {
    ...caller, connectionId, resourceId: v.string(), operation: v.string(), outcome: callOutcome,
    rejected: v.optional(v.object({ gatewayAccountId: v.id("gatewayAccounts"), keyVersion: v.number() })),
  },
  returns: v.null(),
  handler: async (ctx, { apiKey, attributionToken, rejected, ...entry }) => {
    const principal = await authorizeChange(ctx, { projectId: entry.projectId, apiKey });
    if (rejected) await rejectGatewayKey(ctx, await getGatewayAccount(ctx, rejected.gatewayAccountId), rejected.keyVersion);
    await audit(ctx, { ...entry, userId: principal.userId, attribution: await verifyThreadContext(attributionToken, principal) });
    return null;
  },
});

/**
 * What comes of a checked call: the person's card, or a claim that lets it run now. In one transaction, so a tool that
 * was turned off or back to asking meanwhile doesn't run. `keyVersion` is the key the call will use.
 */
export const create = internalMutation({
  args: {
    ...caller, connectionId, resourceId: v.string(), operation: v.string(), version: v.string(), route: connectionRoute,
    identity: v.optional(v.object({ id: v.string(), name: v.string() })),
    input: v.string(), digest: v.string(), tool: approvalTool, keyVersion: v.number(),
  },
  returns: v.union(approvalState, v.object({ approvalId, auditId: v.id("connectorAudit") })),
  handler: async (ctx, { apiKey, attributionToken, keyVersion, ...bound }) => {
    const { projectId, connectionId, resourceId, operation } = bound;
    const principal = await authorizeChange(ctx, { projectId, apiKey });
    const { userId, project } = principal;
    const row = await requireBound(ctx, project, bound);
    const attribution = await verifyThreadContext(attributionToken, principal);
    const threadId = attribution?.kind === "thread" ? attribution.threadId : undefined;
    const entry = { projectId, connectionId, userId, attribution, resourceId };
    const { destructive } = bound.tool;
    const grant = threadId ? await getThreadGrant(ctx, { threadId, userId, connectionId, operation }) : null;
    const listed = threadId ? await listedTool(ctx, await getThreadById(ctx, threadId), { userId, connectionId, operation }) : null;
    const decision = decideCall(row, operation, { destructive, asks: await alwaysAsks(ctx, userId, attributionToken, attribution), listed, grant });
    if (grant && !holds(row, grant, destructive)) await deleteGrant(ctx, grant._id);
    if (listed && !onList(row, listed, destructive)) {
      await deleteAutomationTool(ctx, listed._id);
      await audit(ctx, { ...entry, operation: `unautomation:${operation}`, automationId: listed.automationId });
    }
    // It became destructive since an admin allowed it, so an admin has to say so again.
    if (row.always?.some((item) => item.operation === operation && !coversTool(item, operation, destructive))) {
      await updateConnection(ctx, row._id, { always: row.always.filter((item) => item.operation !== operation) });
      await audit(ctx, { ...entry, operation: `ask:${operation}` });
    }
    const now = Date.now();
    const same = await listSameChange(ctx, bound);
    const { revision } = await getHistory(ctx, bound);
    const names = await toNames(ctx, project, row, bound);
    const own = same.filter((item) => (item.status === "pending" || item.status === "approved") && item.userId === userId && item.threadId === threadId);
    const open = own.find(
      (item) =>
        item.expiresAt > now &&
        // A new name matters only before the decision.
        (item.status === "pending" ? sameNames(item.names, names) : item.acknowledged === revision) &&
        sameTarget(item, bound) &&
        item.tool.destructive === bound.tool.destructive
    );
    if (open && decision.kind === "ask") return toState(ctx, open, project);
    // What they show isn't true anymore, so they could only be refused.
    for (const item of own) await deleteApproval(ctx, item._id);
    ensure(same.length - own.length).lt(changeLimit, errors.approvalRepeated);
    const fields = { ...bound, userId, threadId, provider: row.provider, names };
    if ("by" in decision) {
      ensure((await getGatewayAccount(ctx, bound.route.gatewayAccountId))?.keyVersion).eq(keyVersion, errors.keyReplaced);
      // As a claimed approval: in the history of its change from here on, and uncertain until `finish` says otherwise.
      const id = await insertApproval(ctx, { ...fields, status: "used", outcome: "uncertain", changedAt: now, expiresAt: now });
      await ctx.scheduler.runAfter(requestLifetimeMs, internal.integrations.approvals.expire, { approvalId: id });
      return { approvalId: id, auditId: await audit(ctx, { ...entry, operation, outcome: "uncertain", permission: decision, automationId: decision.kind === "automation" ? listed?.automationId : undefined }) };
    }
    ensure((await listPersonPending(ctx, projectId, userId)).length).lt(pendingLimit, errors.approvalLimit);
    if (threadId) ensure((await listThreadPending(ctx, threadId, userId)).length).lt(pendingLimit, errors.approvalLimit);
    const id = await insertApproval(ctx, { ...fields, status: "pending", expiresAt: now + requestLifetimeMs });
    await ctx.scheduler.runAfter(requestLifetimeMs, internal.integrations.approvals.expire, { approvalId: id });
    await audit(ctx, { ...entry, operation: `request:${operation}` });
    return toState(ctx, (await getApproval(ctx, id))!, project);
  },
});

/**
 * The person's decision, so it takes no API key (`requirePerson`). `revision` is the history that the person acknowledged, which an approval
 * needs. Declining also takes back an approval that wasn't used yet, and then ends what its person allowed for the tool in the thread.
 * `thread` also allows the tool's next changes in the thread that asked, and `automation` those in every thread of the automation that started it.
 */
export const decide = mutation({
  args: { approvalId, approve: v.boolean(), revision: v.optional(v.string()), thread: v.optional(v.boolean()), automation: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requirePerson(ctx);
    const row = await ensure(getApproval(ctx, args.approvalId)).notNull(errors.approvalMissing);
    ensure(row.userId).eq(user._id, errors.approvalMissing);
    ensure(args.approve || !args.automation).isTrue(errors.automationAllow);
    const { project } = await requireAuthorizedProject(ctx, user._id, row.projectId, ProjectPermission.CLI_THREAD);
    const status = args.approve ? "approved" : "declined";
    if (row.status === status) {
      // A second click. One that asks for more than the first allowed must not look like it worked.
      const { threadId, connectionId, operation } = row;
      if (args.thread) {
        const grant = threadId ? await getThreadGrant(ctx, { threadId, userId: user._id, connectionId, operation }) : null;
        ensure(!!grant && holds(await resolveConnection(ctx, row), grant, row.tool.destructive)).isTrue(errors.approvalLate);
      }
      if (args.automation) {
        const listed = await listedTool(ctx, threadId ? await getThreadById(ctx, threadId) : null, row);
        ensure(!!listed && onList(await resolveConnection(ctx, row), listed, row.tool.destructive)).isTrue(errors.approvalLate);
      }
      return null;
    }
    ensure(row.status === "pending" || (row.status === "approved" && !args.approve)).isTrue(errors.approvalDecided);
    const now = Date.now();
    let decision: DecidedChange["decision"] = row.status === "approved" ? "withdrawn" : "declined";
    if (args.approve) {
      ensure(row.expiresAt).gt(now, errors.approvalExpired);
      const connection = await requireBound(ctx, project, row);
      ensure(sameNames(row.names, await toNames(ctx, project, connection, row))).isTrue(errors.approvalStale);
      const asks = row.threadId ? startedByAutomation(await getThreadById(ctx, row.threadId)) : false;
      const always = decideCall(connection, row.operation, { destructive: row.tool.destructive, asks, listed: null, grant: null }).kind === "always";
      decision = args.thread ? "thread" : args.automation ? "automation" : always ? "always" : "approved";
      ensure((await getHistory(ctx, row)).revision === args.revision).isTrue(errors.approvalSeen);
    }
    await updateApproval(ctx, row._id, { status, acknowledged: args.approve ? args.revision : undefined, changedAt: now, expiresAt: Math.min(row.expiresAt, now + approvalLifetimeMs) });
    const { projectId, connectionId, resourceId, operation, threadId, version, route, identity, tool } = row;
    const entry = { projectId, connectionId, userId: user._id, resourceId };
    await audit(ctx, { ...entry, operation: `${args.approve ? "approve" : "decline"}:${operation}` });
    if (args.thread) {
      ensure(args.approve && !tool.destructive).isTrue(errors.threadAllow);
      const key = { threadId: await ensure(threadId ?? null).notNull(errors.threadAllow), userId: user._id, connectionId, operation };
      const old = await getThreadGrant(ctx, key);
      if (old) await deleteGrant(ctx, old._id);
      await insertGrant(ctx, { ...key, name: tool.name, version, route, identity });
      await audit(ctx, { ...entry, operation: `thread:${operation}` });
    }
    if (args.automation) await ctx.runMutation(internal.integrations.automationTools.allowFromCard, { threadId, projectId, userId: user._id, tool: { connectionId, operation, name: tool.name, destructive: tool.destructive } });
    // Taking an approval back says no to the tool, whichever approval allowed it in the thread.
    const grant = decision === "withdrawn" && threadId ? await getThreadGrant(ctx, { threadId, userId: user._id, connectionId, operation }) : null;
    if (grant) {
      await deleteGrant(ctx, grant._id);
      await audit(ctx, { ...entry, operation: `unthread:${operation}` });
    }
    if (threadId) {
      const run = `Run it once with ${howToRun(row)}, unless you already did. The approval lasts up to an hour. The request: ${await toUrl(ctx, row, project)}`;
      const no = row.status === "approved" ? `I took back my approval ${row._id} for ${operation}.` : `I declined the change ${row._id} that you asked for with ${operation}.`;
      const where = args.thread ? "in this thread" : args.automation ? "in every thread that this automation starts" : null;
      const next = where ? ` I also allowed every other change with ${operation} on connection ${connectionId} ${where}. Call it as usual, and it runs at once.` : "";
      const content = args.approve ? `I approved the change you asked for with ${operation}. ${run}${next}` : `${no} It didn't run. Don't ask for it again unless I say so.${grant ? ` I also ended what I allowed in this thread for ${operation} on connection ${connectionId}.` : ""}`;
      const sent = await ctx.runMutation(internal.cli.messages.sendForConnectorApproval, { threadId, content, change: { decision, provider: row.provider, operation, tool: tool.name, service: row.names.service } });
      await updateApproval(ctx, row._id, { told: sent ? true : undefined });
    }
    return null;
  },
});

/** The requests waiting in the open thread, for the person who can decide. */
export const pending = query({
  args: { threadId: v.id("cliThreads") },
  returns: v.array(approvalCard),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user) return [];
    const rows = await listThreadPending(ctx, args.threadId, user._id);
    // One thread can ask for changes in several projects.
    const open = new Set<Id<"projects">>();
    for (const id of new Set(rows.map((row) => row.projectId))) if (await hasProjectAccess(ctx, user._id, id, ProjectPermission.CLI_THREAD)) open.add(id);
    const shown = rows.filter((row) => open.has(row.projectId));
    const thread = shown.length > 0 ? await getThreadById(ctx, args.threadId) : null;
    const offers = offersOf(ctx, user._id);
    return Promise.all(shown.map(async (row) => toApprovalCard(row, await getHistory(ctx, row), row.projectId !== thread?.projectId, await offers(row))));
  },
});

/** What a card offers besides deciding once, for several cards of one person. The server checks each again when it is chosen. */
function offersOf(ctx: QueryCtx, userId: Id<"users">) {
  // Cards often share these, and a connection's list of tools can be long.
  const once = <Key, Value>(read: (key: Key) => Promise<Value>) => {
    const reads = new Map<Key, Promise<Value>>();
    return (key: Key) => reads.get(key) ?? reads.set(key, read(key)).get(key)!;
  };
  const connection = once((id: Id<"connectorConnections">) => getConnection(ctx, id));
  const thread = once((id: Id<"cliThreads">) => getThreadById(ctx, id));
  const admin = once((id: Id<"projects">) => hasProjectAccess(ctx, userId, id, ProjectPermission.PROJECT_UPDATE));
  return async ({ projectId, connectionId, operation, threadId, tool: { destructive } }: Doc<"connectorApprovals">): Promise<ApprovalCard["offers"]> => {
    const row = await connection(connectionId);
    if (!row || !granted(row, projectId)) return { thread: false, always: false, automation: null };
    const grant = threadId ? await getThreadGrant(ctx, { threadId, userId, connectionId, operation }) : null;
    const from = threadId ? await thread(threadId) : null;
    const asks = threadId ? startedByAutomation(from) : false;
    const listed = await listedTool(ctx, from, { userId, connectionId, operation });
    const asksWith = (calling: Pick<Parameters<typeof decideCall>[2] & object, "asks" | "listed" | "grant">) => decideCall(row, operation, { destructive, ...calling }).kind === "ask";
    const isAdmin = await admin(projectId);
    const automation = isAdmin && asksWith({ asks: true, listed, grant: null }) ? await openAutomation(ctx, from, { userId, projectId }) : null;
    return {
      thread: !!threadId && !destructive && asksWith({ asks, listed, grant }),
      // It has no effect in a thread that asks whatever the project allows.
      always: isAdmin && !asks && asksWith({ asks: false, listed: null, grant: null }),
      automation: automation && { name: automation.name, outsideAuthors: automation.trigger.outsideAuthors === true },
    };
  };
}

async function toAddress(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await getActiveProjectById(ctx, projectId);
  const organization = project && (await getActiveOrganizationById(ctx, project.organizationId));
  return organization && { organizationSlug: organization.slug, projectAlias: project.alias };
}

/** What would run a declined change if the agent called the tool again. */
async function stillRuns(ctx: QueryCtx, { status, projectId, connectionId, operation, threadId, userId, tool: { destructive } }: Doc<"connectorApprovals">) {
  const row = status === "declined" ? await getConnection(ctx, connectionId) : null;
  if (!row || !granted(row, projectId)) return null;
  const thread = threadId ? await getThreadById(ctx, threadId) : null;
  const asks = threadId ? startedByAutomation(thread) : false;
  const listed = await listedTool(ctx, thread, { userId, connectionId, operation });
  const grant = threadId ? await getThreadGrant(ctx, { threadId, userId, connectionId, operation }) : null;
  const decision = decideCall(row, operation, { destructive, asks, listed, grant });
  return "by" in decision ? decision.kind : null;
}

/** One request on its project's page. Null when it's gone, someone else's or another project's. */
export const get = query({
  args: { organizationSlug: v.string(), projectAlias: v.string(), approvalId: v.string() },
  returns: v.union(approvalPage, v.null()),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    const id = normalizeApprovalId(ctx, args.approvalId);
    const row = user && id && (await getApproval(ctx, id));
    if (!row || row.userId !== user._id || !(await hasProjectAccess(ctx, user._id, row.projectId, ProjectPermission.CLI_THREAD))) return null;
    const address = await toAddress(ctx, row.projectId);
    if (address?.organizationSlug !== args.organizationSlug || address.projectAlias !== args.projectAlias) return null;
    const asking = await getOpenThread(ctx, row);
    const from = asking && (await toAddress(ctx, asking.projectId));
    const history = await getHistory(ctx, row);
    return { ...toApprovalCard(row, history, true, await offersOf(ctx, user._id)(row)), outdated: row.status === "approved" && row.acknowledged !== history.revision, stillRuns: await stillRuns(ctx, row), thread: asking && from && { ...from, threadId: asking._id } };
  },
});

const usedUp: Record<Infer<typeof callOutcome>, string> = {
  success: errors.approvalUsed,
  uncertain: errors.approvalUncertain,
  provider: errors.approvalFailed,
  credential: errors.approvalRefused,
  denied: errors.approvalRefused,
};

/** Why it can't run, whatever its connection says. Null while it can, or could once approved. */
async function spent(ctx: QueryCtx, row: Doc<"connectorApprovals">, now: number) {
  const { status, outcome, expiresAt, acknowledged } = row;
  if (status === "declined") return errors.approvalDeclined;
  // Something happened to the same change since, so the person approved it without knowing.
  if (status === "approved" && acknowledged !== (await getHistory(ctx, row)).revision) return errors.approvalTwin;
  if (status !== "used") return expiresAt > now ? null : errors.approvalExpired;
  return usedUp[outcome ?? "uncertain"];
}

const ready = v.object({
  connectionId, resourceId: v.string(), operation: v.string(), version: v.string(), destructive: v.boolean(), key: gatewayKey,
  /** Only when it was claimed: from then on it can't run again. */
  claim: v.union(v.object({ auditId: v.id("connectorAudit"), route: connectionRoute, input: v.string() }), v.null()),
});

/**
 * Checks an approval before the gateway is asked about its tool, and again with `claim` right before the call.
 * The claim marks it used in the same transaction, so of two attempts one stops here. It names the key version that the call will use.
 */
export const open = internalMutation({
  args: { ...caller, approvalId, claim: v.optional(v.number()) },
  returns: v.union(failure, asked, ready),
  handler: async (ctx, args): Promise<Infer<typeof failure> | Infer<typeof asked> | Infer<typeof ready>> => {
    const principal = await authorizeChange(ctx, args);
    const { userId, project } = principal;
    const row = await ensure(getApproval(ctx, args.approvalId)).notNull(errors.approvalMissing);
    ensure(row.userId === userId && row.projectId === args.projectId).isTrue(errors.approvalMissing);
    const { projectId, connectionId, resourceId, operation, version, route, input, tool } = row;
    const entry = { projectId, connectionId, userId, resourceId, operation, attribution: await verifyThreadContext(args.attributionToken, principal) };
    const now = Date.now();
    const account = await getGatewayAccount(ctx, route.gatewayAccountId);
    const replaced = args.claim !== undefined && args.claim !== account?.keyVersion ? errors.approvalKey : null;
    const error = (await spent(ctx, row, now)) ?? (await requireBound(ctx, project, row).then(() => null, refusal)) ?? replaced;
    if (error) {
      await audit(ctx, { ...entry, outcome: "denied" });
      return { error };
    }
    if (row.status === "pending") return { connectionId, resourceId, approval: await toState(ctx, row, project) };
    let claim = null;
    if (args.claim !== undefined) {
      await updateApproval(ctx, row._id, { status: "used", changedAt: now, outcome: "uncertain" });
      // From here on it is in the history of its change, so an approval of the same change that didn't know it is over.
      // Uncertain until `finish` says otherwise, as for a read.
      claim = { auditId: await audit(ctx, { ...entry, outcome: "uncertain", permission: { kind: "once", by: userId } }), route, input };
    }
    return { connectionId, resourceId, operation, version, destructive: tool.destructive, key: toGatewayKey(account!), claim };
  },
});

function refusal(cause: unknown): string {
  if (cause instanceof ConvexError && typeof cause.data === "string") return cause.data;
  throw cause;
}

/** Runs an approved change once, with the input that was shown. It is never sent again, also when nobody knows if it went through. */
export const run = action({
  args: { ...caller, approvalId },
  returns: v.union(failure, asked, changeResult),
  handler: async (ctx, args): Promise<Infer<typeof failure> | Infer<typeof asked> | Infer<typeof changeResult>> => {
    const opened = await ctx.runMutation(internal.integrations.approvals.open, args);
    if (!("claim" in opened)) return opened;
    const { connectionId, resourceId, operation, version, destructive, key } = opened;
    const { approvalId, ...from } = args;
    const target = { ...from, connectionId, resourceId, operation };
    const found = await checked(ctx, key, target, (client) => client.runnable(operation, version, { write: true }));
    if ("error" in found) return found;
    // The person approved something milder.
    if (found.tool.effect === "destructive" && !destructive) {
      await ctx.runMutation(internal.integrations.approvals.refuse, { ...target, outcome: "denied" });
      return { error: errors.approvalStricter };
    }
    const claimed = await ctx.runMutation(internal.integrations.approvals.open, { ...args, claim: key.keyVersion });
    if (!("claim" in claimed)) return claimed;
    const { auditId, route, input } = claimed.claim!;
    const { projectId, apiKey } = args;
    const answer = await send(ctx, found, { projectId, apiKey, connectionId, resourceId, operation, auditId, approvalId, route, input, keyVersion: key.keyVersion });
    return "error" in answer ? answer : { ...answer, operation };
  },
});

const unknownChange = { outcome: "uncertain" as const, error: errors.changeUncertain };

/** A change that failed may have happened in part, and one that timed out behind the gateway may have happened. */
function toChangeResult(answer: Parameters<typeof toToolResult>[0]) {
  if ("error" in answer && answer.unclear) return unknownChange;
  const result = toToolResult(answer);
  return "found" in result ? result : { ...result, error: `${result.error}\n${errors.changePartly}` };
}

/** Deletes a request a day after the last thing that happened to it, so its change keeps a whole history. */
export const expire = internalMutation({
  args: { approvalId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await getApproval(ctx, args.approvalId);
    const left = row ? (row.changedAt ?? 0) + requestLifetimeMs - Date.now() : 0;
    if (left > 0) await ctx.scheduler.runAfter(left, internal.integrations.approvals.expire, args);
    else await deleteApproval(ctx, args.approvalId);
    return null;
  },
});
