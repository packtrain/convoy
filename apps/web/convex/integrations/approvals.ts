import { GatewayError, type CatalogTool } from "@convoy/integrations";
import { ConvexError, v, type Infer } from "convex/values";
import { appRoute } from "../../lib/navigation/routes";
import { href } from "../../lib/navigation/target";
import { ProjectPermission } from "../../lib/authz/permissions";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, mutation, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { getAuthenticatedUser, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { approvalRepeat, approvalTool, callOutcome, connectionRoute } from "../lib/contracts/integrations";
import { getAppUrlBase } from "../lib/shared/appUrl";
import { ensure } from "../lib/shared/ensure";
import { getThreadById } from "../cli/threads/lib/cliThreadsRepo";
import { getActiveProjectById } from "../projects/lib/projectsRepo";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { errors } from "./errors";
import { gatewayFailures, inputProblem, openComposio, toGatewayKey, toToolResult, type ComposioClient } from "./lib/composio";
import {
  approvalLifetimeMs,
  deleteApproval,
  getApproval,
  getLatestTwin,
  insertApproval,
  listPersonPending,
  listThreadPending,
  listTwins,
  normalizeApprovalId,
  pendingLimit,
  requestLifetimeMs,
  twinLimit,
  updateApproval,
} from "./lib/connectorApprovalsRepo";
import { audit } from "./lib/connectorConnectionsRepo";
import { sha256 } from "./lib/credentials";
import { getGatewayAccount, rejectGatewayKey } from "./lib/gatewayAccountsRepo";
import { authorizeChange } from "./lib/permissions";
import { needsApproval, requireConnected, resolveConnection } from "./lib/resolution";
import { approvalAsked as asked, approvalCard, approvalPage, approvalState, gatewayKey, toApprovalCard, toolResult, type ApprovalState, type GatewayKey } from "./lib/validators";

// A change an agent asks for, one person's decision on it, and its single run (docs/specs/connectors.md#approvals).

const approvalId = v.id("connectorApprovals");
const connectionId = v.id("connectorConnections");
const caller = { projectId: v.id("projects"), apiKey: v.optional(v.string()), ...attributionTokenArgs };
const failure = v.object({ error: v.string() });
/** The most characters a person can be asked to read, with the defaults of what the agent left out. */
const longestInput = 50_000;

type Caller = { projectId: Id<"projects">; apiKey?: string; attributionToken?: string };
type Bound = Pick<Doc<"connectorApprovals">, "projectId" | "connectionId" | "operation" | "resourceId" | "version" | "route" | "identity">;

/** Everything an approval is bound to still holds, or it throws. A connection made again to the same account is another one. */
async function requireBound(ctx: QueryCtx, project: Doc<"projects">, bound: Bound) {
  const row = await resolveConnection(ctx, bound);
  ensure(needsApproval(row, bound.operation)).isTrue(errors.toolOff);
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

type Target = Pick<Bound, "version" | "route" | "identity">;

/** Whether both send to the same account, through the same sign-in, with the same version of the tool. */
function sameTarget(a: Target, b: Target) {
  return (
    a.route.gatewayAccountId === b.route.gatewayAccountId &&
    a.route.accountId === b.route.accountId &&
    a.route.userId === b.route.userId &&
    a.version === b.version &&
    a.identity?.id === b.identity?.id
  );
}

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
  const wait = (await getOpenThread(ctx, row))
    ? "Nothing ran yet. The user has to approve it in Convoy, on the card in this thread. End your turn: Convoy sends a message here once they decide. If they approve,"
    : "Nothing ran yet. Give the user this URL to approve it in Convoy, and wait until they say they did. Then";
  return { approvalId: _id, status, url, next: status === "approved" ? `Approved. Now ${run}.` : `${wait} ${run}. Don't ask again for the same change.` };
}

type Ask = Caller & Bound & { input: string; key: GatewayKey };

/** Checks the call with the gateway and shows it to the person. Nothing runs. */
export async function askApproval(ctx: ActionCtx, { key, input, ...bound }: Ask): Promise<Infer<typeof asked> | Infer<typeof failure>> {
  const { projectId, apiKey, attributionToken, connectionId, resourceId, operation, version } = bound;
  const target = { projectId, apiKey, attributionToken, connectionId, operation: `request:${operation}` };
  const found = await checked(ctx, key, { ...target, resourceId }, (client) => client.runnable(operation, version, { write: true }));
  if ("error" in found) return found;
  const values = JSON.parse(input);
  const tool = toApprovalTool(found.tool, values);
  const problem = input.length + JSON.stringify(tool.unset).length > longestInput ? errors.inputLong : inputProblem(found.tool, values);
  if (problem) {
    await ctx.runMutation(internal.integrations.approvals.refuse, { ...target, resourceId, outcome: "denied" });
    return { error: problem };
  }
  const digest = await sha256(JSON.stringify(canonical([operation, resourceId, values])));
  const approval = await ctx.runMutation(internal.integrations.approvals.create, { ...bound, input, digest, tool });
  return { connectionId, resourceId, approval };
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

export const create = internalMutation({
  args: {
    ...caller, connectionId, resourceId: v.string(), operation: v.string(), version: v.string(), route: connectionRoute,
    identity: v.optional(v.object({ id: v.string(), name: v.string() })),
    input: v.string(), digest: v.string(), tool: approvalTool,
  },
  returns: approvalState,
  handler: async (ctx, { apiKey, attributionToken, ...bound }) => {
    const { projectId, connectionId, resourceId, operation, digest } = bound;
    const principal = await authorizeChange(ctx, { projectId, apiKey });
    const { userId, project } = principal;
    const row = await requireBound(ctx, project, bound);
    const attribution = await verifyThreadContext(attributionToken, principal);
    const threadId = attribution?.kind === "thread" ? attribution.threadId : undefined;
    const now = Date.now();
    const twins = [...(await listTwins(ctx, bound, "pending")), ...(await listTwins(ctx, bound, "approved"))];
    const declined = await listTwins(ctx, bound, "declined");
    const names = await toNames(ctx, project, row, bound);
    const own = twins.filter((twin) => twin.userId === userId && twin.threadId === threadId && twin.expiresAt > now);
    const open = own.find((twin) => sameTarget(twin, bound) && twin.tool.destructive === bound.tool.destructive && sameNames(twin.names, names));
    if (open) return toState(ctx, open, project);
    // What they show isn't true anymore, so they could only be refused.
    for (const twin of own) await deleteApproval(ctx, twin._id);
    ensure(twins.length - own.length + declined.length).lt(twinLimit, errors.approvalRepeated);
    ensure((await listPersonPending(ctx, projectId, userId)).length).lt(pendingLimit, errors.approvalLimit);
    if (threadId) ensure((await listThreadPending(ctx, threadId, userId)).length).lt(pendingLimit, errors.approvalLimit);
    // A run counts for more than a decline after it.
    const before = (await getLatestTwin(ctx, bound, "used")) ?? declined[0];
    const id = await insertApproval(ctx, {
      ...bound,
      userId,
      threadId,
      names,
      repeat: before && { at: before.changedAt!, outcome: before.outcome ?? null },
      status: "pending",
      expiresAt: now + requestLifetimeMs,
    });
    await ctx.scheduler.runAfter(requestLifetimeMs, internal.integrations.approvals.expire, { approvalId: id });
    await audit(ctx, { projectId, connectionId, userId, attribution, resourceId, operation: `request:${operation}` });
    return toState(ctx, (await getApproval(ctx, id))!, project);
  },
});

/**
 * The person's decision. It takes no API key on purpose: the CLI and MCP act with the user's own access, so an approval they
 * could give is one an agent could give itself. `seen` is the warning that the card showed. Declining also takes
 * back an approval that wasn't used yet.
 */
export const decide = mutation({
  args: { approvalId, approve: v.boolean(), seen: v.union(approvalRepeat, v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const row = await ensure(getApproval(ctx, args.approvalId)).notNull(errors.approvalMissing);
    ensure(row.userId).eq(user._id, errors.approvalMissing);
    const { project } = await requireAuthorizedProject(ctx, user._id, row.projectId, ProjectPermission.CLI_THREAD);
    const status = args.approve ? "approved" : "declined";
    // A second click.
    if (row.status === status) return null;
    ensure(row.status === "pending" || (row.status === "approved" && !args.approve)).isTrue(errors.approvalDecided);
    const now = Date.now();
    if (args.approve) {
      ensure(row.expiresAt).gt(now, errors.approvalExpired);
      ensure(sameNames(row.names, await toNames(ctx, project, await requireBound(ctx, project, row), row))).isTrue(errors.approvalStale);
      const { repeat } = row;
      // The outcome too: a run that nobody knew about can have gone through since.
      ensure(repeat?.at === args.seen?.at && repeat?.outcome === args.seen?.outcome).isTrue(errors.approvalSeen);
    }
    await updateApproval(ctx, row._id, { status, changedAt: now, expiresAt: Math.min(row.expiresAt, now + approvalLifetimeMs) });
    // Cards for the same change elsewhere say so too, unless they already warn about a run.
    if (!args.approve)
      for (const twin of await listTwins(ctx, row, "pending")) if (!twin.repeat?.outcome) await updateApproval(ctx, twin._id, { repeat: { at: now, outcome: null } });
    const { projectId, connectionId, resourceId, operation, threadId } = row;
    await audit(ctx, { projectId, connectionId, userId: user._id, resourceId, operation: `${args.approve ? "approve" : "decline"}:${operation}` });
    if (threadId) {
      const run = `Run it once with ${howToRun(row)}, unless you already did. The approval lasts up to an hour. The request: ${await toUrl(ctx, row, project)}`;
      const no = row.status === "approved" ? `I took back my approval ${row._id} for ${operation}.` : `I declined the change ${row._id} that you asked for with ${operation}.`;
      const content = args.approve ? `I approved the change you asked for with ${operation}. ${run}` : `${no} It didn't run. Don't ask for it again unless I say so.`;
      const sent = await ctx.runMutation(internal.cli.messages.sendForConnectorApproval, { threadId, content });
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
    return rows.filter((row) => open.has(row.projectId)).map(toApprovalCard);
  },
});

async function toAddress(ctx: QueryCtx, projectId: Id<"projects">) {
  const project = await getActiveProjectById(ctx, projectId);
  const organization = project && (await getActiveOrganizationById(ctx, project.organizationId));
  return organization && { organizationSlug: organization.slug, projectAlias: project.alias };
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
    return { ...toApprovalCard(row), thread: asking && from && { ...from, threadId: asking._id } };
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
function spent({ status, outcome, expiresAt, changedAt, repeat }: Doc<"connectorApprovals">, now: number) {
  if (status === "declined") return errors.approvalDeclined;
  // The same change ran since, so the person approved it without knowing.
  if (status === "approved" && changedAt && repeat?.outcome && repeat.at >= changedAt) return errors.approvalTwin;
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
    const error = spent(row, now) ?? (await requireBound(ctx, project, row).then(() => null, refusal)) ?? replaced;
    if (error) {
      await audit(ctx, { ...entry, outcome: "denied" });
      return { error };
    }
    if (row.status === "pending") return { connectionId, resourceId, approval: await toState(ctx, row, project) };
    let claim = null;
    if (args.claim !== undefined) {
      await updateApproval(ctx, row._id, { status: "used", changedAt: now, outcome: "uncertain" });
      // Whoever asked for the same change has to see that it ran. An approval given before that is over.
      const twins = [...(await listTwins(ctx, row, "pending")), ...(await listTwins(ctx, row, "approved"))];
      for (const twin of twins) await updateApproval(ctx, twin._id, { repeat: { at: now, outcome: "uncertain" }, ...(twin.status === "approved" ? { expiresAt: now } : {}) });
      // Uncertain until `finish` says otherwise, as for a read.
      claim = { auditId: await audit(ctx, { ...entry, outcome: "uncertain" }), route, input };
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
  returns: v.union(failure, asked, toolResult),
  handler: async (ctx, args): Promise<Infer<typeof failure> | Infer<typeof asked> | Infer<typeof toolResult>> => {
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
    const answer = await found.client.run(found.tool, route, JSON.parse(input)).then(toChangeResult, (cause: unknown) => {
      const reason = cause instanceof GatewayError ? cause.reason : "uncertain";
      // The service answered, but too long to read: whether it changed anything is open.
      return reason === "large" || reason === "uncertain" ? unknownChange : gatewayFailures[reason];
    });
    const allowed = await ctx.runMutation(internal.integrations.connectors.finish, {
      projectId: args.projectId, apiKey: args.apiKey, connectionId, resourceId, operation, auditId, approvalId, outcome: answer.outcome, keyVersion: key.keyVersion,
    });
    if ("found" in answer) return allowed ? { connectionId, resourceId, ...answer.found } : { error: errors.changeWithheld };
    // Without access, not what the service said. Everything else here is Convoy's own text.
    return { error: allowed || answer.outcome !== "provider" ? answer.error : errors.changeFailedWithheld };
  },
});

const unknownChange = { outcome: "uncertain" as const, error: errors.changeUncertain };

/** A change that failed may have happened in part, and one that timed out behind the gateway may have happened. */
function toChangeResult(answer: Parameters<typeof toToolResult>[0]) {
  if ("error" in answer && answer.unclear) return unknownChange;
  const result = toToolResult(answer);
  return "found" in result ? result : { ...result, error: `${result.error}\n${errors.changePartly}` };
}

/** Deletes a request a day after the last thing that happened to it, so a run still warns about the next one like it. */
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
