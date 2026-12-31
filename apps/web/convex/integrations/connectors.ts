import {
  execute as executeAction,
  GatewayError,
  gatewayService,
  referenceFixture,
  registry,
  type Credential,
  type GatewayResult,
  type Resource,
} from "@convoy/integrations";
import { internal } from "../_generated/api";
import { ConvexError, v, type Infer } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, mutation, query, type MutationCtx } from "../_generated/server";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { ensure } from "../lib/shared/ensure";
import { listActiveProjectsByOrganization } from "../projects/lib/projectsRepo";
import { getUsersByIds } from "../users/lib/usersRepo";
import {
  audit,
  getAudit,
  getConnection,
  insertConnection,
  listConnections,
  purgeAuditBatch,
  setAuditOutcome,
  updateConnection,
} from "./lib/connectorConnectionsRepo";
import { requestChange } from "./approvals";
import { errors } from "./errors";
import { composioMode, fixturesEnabled, gatewayBinding, gatewayFailures, inputProblem, openComposio, toToolResult, type ComposioClient } from "./lib/composio";
import { getApproval, purgeApprovalsBatch, updateApproval } from "./lib/connectorApprovalsRepo";
import { hasCurrentKey, openCredential, seal } from "./lib/credentials";
import { auditGateway, getGatewayAccount, listGatewayAccounts, rejectGatewayKey, updateGatewayAccount } from "./lib/gatewayAccountsRepo";
import { endPermissions, permissions, removeConnection, syncEvents } from "./lib/lifecycle";
import { requireConnectionName } from "./lib/naming";
import { authorize, authorizeChange, authorizeOverview } from "./lib/permissions";
import {
  allowedOperations,
  allowedReads,
  decideCall,
  gatewayHealth,
  granted,
  requireConnected,
  resolveConnection,
  resolveRoute,
  reviewedRead,
  routeErrors,
} from "./lib/resolution";
import { callOutcome, connectionRoute, credentialKind, namedResource, sealedCredential, serviceAccess, serviceWorkspace } from "../lib/contracts/integrations";
import {
  approvalAsked,
  connectionInfo,
  connectionOverview,
  gatewayAccountOption,
  issueResult,
  managedConnection,
  toConnectionInfo,
  toolResult,
  type ConnectionOverview,
} from "./lib/validators";

const projectId = v.id("projects");
const connectionId = v.id("connectorConnections");
const target = { projectId, connectionId };
const grant = { name: v.string(), resources: v.array(v.string()) };
const agent = { projectId, apiKey: v.optional(v.string()) };
const mode = v.union(v.literal("hybrid"), v.literal("native"), v.literal("tools"));
const fixtures = (["hybrid", "native", "tools"] as const).map((kind) => {
  const account = (credential?: Credential) => referenceFixture(kind, credential);
  const { id, actions, events } = account();
  return { id, kind, account, native: kind !== "tools", agent: !!actions.read, supportsEvents: !!events.changed };
});
const [reference] = fixtures;
type Target = { projectId: Id<"projects">; connectionId: Id<"connectorConnections"> };

function providers() {
  return registry(fixturesEnabled() ? fixtures : []);
}

function binding(provider: string, args: Target) {
  return `${provider}:${args.projectId}:${args.connectionId}`;
}

function validateResources(selected: string[], sites: Resource[]) {
  const resources = [...new Set(selected)];
  ensure(resources.length > 0 && resources.every((id) => sites.some((site) => site.id === id))).isTrue(
    errors.resources
  );
  return resources;
}

function preview(provider: typeof reference, kind: Credential["kind"]) {
  const account = provider.account();
  return account.discover(account.connect(kind));
}

const sites = v.array(v.object({ id: v.string(), name: v.string() }));
export const settings = query({
  args: agent,
  returns: v.object({
    accounts: v.array(managedConnection),
    sites: v.union(v.null(), v.object({ oauth: sites, apiKey: sites })),
    /** The gateway accounts this project may connect services through; null when this deployment has none to offer. */
    gateways: v.union(v.null(), v.array(gatewayAccountOption)),
  }),
  handler: async (ctx, args) => {
    const { project } = await authorize(ctx, args, true);
    const catalog = providers();
    const provider = catalog.get(reference.id);
    const rows = await listConnections(ctx, args.projectId);
    const available = composioMode() && (await hasCurrentKey());
    const gateways = available ? await listGatewayAccounts(ctx, project.organizationId) : null;
    return {
      gateways:
        gateways
          ?.filter((account) => gatewayHealth(account, project) === "connected")
          .map(({ _id, name }) => ({ gatewayAccountId: _id, name })) ?? null,
      accounts: await Promise.all(
        rows
          .filter((row) => granted(row, args.projectId))
          .map(async (row) => {
            if (row.route) {
              const { account, health } = await resolveRoute(ctx, row.route, project);
              const reads = allowedOperations(row);
              return {
                ...toConnectionInfo(row, reads),
                always: (row.always ?? []).map(({ operation, destructive }) => ({ operation, destructive })),
                native: null,
                agent: reads.length > 0,
                identityId: row.identity?.id ?? null,
                supportsEvents: false,
                health,
                options: row.options ?? [],
                route: { gatewayAccountId: row.route.gatewayAccountId, name: account?.name ?? "" },
                access: row.access ?? null,
              };
            }
            const support = catalog.get(row.provider);
            return {
              ...toConnectionInfo(row, support?.agent && row.agent ? ["read"] : []),
              always: [],
              native: support?.native ? row.native === true : null,
              agent: support?.agent ? row.agent === true : null,
              supportsEvents: support?.supportsEvents ?? false,
              identityId: null,
              health: "connected" as const,
              options: [],
              route: null,
              access: null,
            };
          })
      ),
      sites:
        provider && (await hasCurrentKey())
          ? { oauth: preview(provider, "oauth"), apiKey: preview(provider, "apiKey") }
          : null,
    };
  },
});

/** A service can have hundreds of tools, so the list names a few and says how to find the rest. */
const listedOperations = 20;
const catalogUsage = `This connection reaches everything its account can. operationCount says how many tools are on; at most ${listedOperations} are listed. Search them, or get one tool's input, with the search_connector_tools tool or \`convoy connectors tools\`. The input is a JSON object that fits the tool's own schema. The ones in writes change data: running one asks a person to approve that exact call, and says how to run it after. The ones also in always run at once, except in a thread that an automation started: there they ask too, unless a project admin allowed the tool for that automation. One that the user allowed in this thread also runs at once.`;

export const list = query({
  args: agent,
  returns: v.array(connectionInfo),
  handler: async (ctx, args) => {
    const { project } = await authorize(ctx, args);
    const catalog = providers();
    if (!catalog.size && !composioMode()) return [];
    const rows = (await listConnections(ctx, args.projectId)).filter((row) => granted(row, args.projectId));
    const usable = await Promise.all(
      rows.map(async (row) => {
        if (row.route) {
          const operations = allowedOperations(row);
          if (operations.length === 0 || (await resolveRoute(ctx, row.route, project)).health !== "connected") return null;
          if (row.access) return { ...toConnectionInfo(row, operations.slice(0, listedOperations), catalogUsage), operationCount: operations.length };
          return toConnectionInfo(row, operations, allowedReads(row).map(({ id, operation }) => `${id}: ${operation.description}`).join("\n"));
        }
        const provider = catalog.get(row.provider);
        return row.agent && provider?.agent ? toConnectionInfo(row, Object.keys(provider.account().actions)) : null;
      })
    );
    return usable.filter((row) => row !== null);
  },
});

// ponytail: one read per project, account, person and connected repository, so about 4,000 of them together near a query's limit; page by project then.
/** Every project's connections, for organization admins. It grants nothing: managing one still takes that project's admin. */
export const overview = query({
  args: { organizationId: v.id("organizations"), apiKey: agent.apiKey },
  returns: v.array(connectionOverview),
  handler: async (ctx, args): Promise<ConnectionOverview[]> => {
    await authorizeOverview(ctx, args);
    const projects = await listActiveProjectsByOrganization(ctx, args.organizationId);
    const catalog = providers();
    const usable = await hasCurrentKey();
    const own = await Promise.all(
      projects.map(async (project) => (await listConnections(ctx, project._id)).filter((row) => granted(row, project._id)).map((row) => ({ project, row })))
    );
    // Each account once, disconnected ones too: they still name a route.
    const accountIds = [...new Set(own.flat().flatMap(({ row }) => row.route?.gatewayAccountId ?? []))];
    const accounts = new Map(await Promise.all(accountIds.map(async (id) => [id, await getGatewayAccount(ctx, id)] as const)));
    const connections = own.flat().map(({ project, row }) => {
      const account = row.route ? (accounts.get(row.route.gatewayAccountId) ?? null) : null;
      const direct = usable && catalog.has(row.provider) ? "connected" : "unavailable";
      return {
        projectId: project._id,
        connectionId: row._id as string,
        provider: row.provider,
        service: row.access?.name ?? null,
        name: row.name,
        connectedBy: row.connectedBy ?? null,
        health: row.route ? gatewayHealth(account, project) : (direct as "connected" | "unavailable"),
        route: row.route ? { gatewayAccountId: row.route.gatewayAccountId, name: account?.name ?? "" } : null,
      };
    });
    const installations = await ctx.runQuery(internal.integrations.github.core.listInstallations, { organizationId: args.organizationId });
    const rows = [
      ...connections,
      ...installations.map(({ installationId, accountLogin, ...row }) => ({
        ...row,
        connectionId: `github-${installationId}`,
        provider: "github",
        service: null,
        name: accountLogin,
        route: null,
      })),
    ];
    const people = [...new Set(rows.flatMap((row) => row.connectedBy ?? []))];
    const users = new Map((await getUsersByIds(ctx, people)).flatMap((user) => (user ? [[user._id, user] as const] : [])));
    const named = new Map(projects.map(({ _id, alias, name }) => [_id, { projectId: _id, alias, name }]));
    return rows
      .flatMap(({ projectId, connectedBy, ...row }) => {
        const project = named.get(projectId);
        const user = connectedBy && users.get(connectedBy);
        return project ? [{ ...row, project, connectedBy: user ? { name: user.name, avatarUrl: user.avatarUrl ?? null } : null }] : [];
      })
      .sort(
        (a, b) => a.project.name.localeCompare(b.project.name) || a.project.alias.localeCompare(b.project.alias) || a.name.localeCompare(b.name)
      );
  },
});

export const add = mutation({
  args: { projectId, ...grant, kind: credentialKind, mode: v.optional(mode) },
  returns: connectionId,
  handler: async (ctx, args) => {
    const { userId } = await authorize(ctx, args, true);
    const fixture = fixtures.find((item) => item.kind === (args.mode ?? "hybrid"))!;
    const provider = await ensure(providers().get(fixture.id)).notNull(errors.disabled);
    const account = provider.account();
    const credential = account.connect(args.kind);
    const name = await requireConnectionName(ctx, args);
    const resources = validateResources(args.resources, account.discover(credential));
    const id = await insertConnection(ctx, {
      name,
      resources,
      projectId: args.projectId,
      owner: { kind: "project", projectId: args.projectId },
      provider: provider.id,
      native: false,
      agent: false,
      kind: args.kind,
      connectedBy: userId,
      sealed: { keyId: "", iv: new ArrayBuffer(0), ciphertext: new ArrayBuffer(0) },
    });
    const identity = { projectId: args.projectId, connectionId: id };
    await updateConnection(ctx, id, { sealed: await seal(credential, binding(provider.id, identity)) });
    await audit(ctx, { ...identity, userId, operation: "add", added: resources });
    return id;
  },
});

/** One permission. On a gateway-backed connection, the named reads change together; without names, off means all of them. `tools.allow` turns on the catalog's. */
export const setAccess = mutation({
  args: {
    ...agent,
    connectionId,
    capability: v.union(v.literal("native"), v.literal("agent")),
    operations: v.optional(v.array(v.string())),
    enabled: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId, project } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    if (args.enabled) await requireConnected(ctx, row, project);
    if (row.route) {
      ensure(args.capability).eq("agent", errors.unsupported);
      const changed = changeReads(row, args.enabled, args.operations);
      await updateConnection(ctx, row._id, changed);
      await endPermissions(ctx, row, { kept: changed.writes });
    } else {
      ensure(args.operations === undefined).isTrue(errors.unsupported);
      ensure((await ensure(providers().get(row.provider)).notNull(errors.disabled))[args.capability]).isTrue(errors.unsupported);
      await updateConnection(ctx, row._id, { [args.capability]: args.enabled });
    }
    for (const name of new Set(args.operations ?? [args.capability])) {
      await audit(ctx, {
        userId,
        projectId: args.projectId,
        connectionId: row._id,
        operation: `${args.enabled ? "enable" : "disable"}:${name}`,
      });
    }
    return null;
  },
});

/** Without names, reads can only go off: turning on "all of them" would grant ones the admin never saw. */
function changeReads(row: Doc<"connectorConnections">, enabled: boolean, operations?: string[]): Pick<Doc<"connectorConnections">, "operations" | "writes" | "always"> {
  if (enabled) ensure(!row.access).isTrue(errors.allowTools);
  if (enabled) ensure(!!operations?.length).isTrue(errors.operation);
  const without = (ids: string[] = []) => ids.filter((id) => operations && !operations.includes(id));
  const writes = row.writes && without(row.writes);
  const rest = { operations: without(row.operations), writes, always: row.always?.filter(({ operation }) => writes?.includes(operation)) };
  if (!operations) return rest;
  if (row.access) {
    const current = allowedOperations(row);
    const unknown = operations.filter((id) => !current.includes(id));
    ensure(unknown.length).eq(0, `${errors.notOn} ${unknown.slice(0, 5).join(", ")}`);
    return rest;
  }
  const known = Object.keys(gatewayService(row.provider)?.operations ?? {}).join(", ");
  ensure(operations.every((id) => reviewedRead(row.provider, id))).isTrue(`${errors.unknown}. This connection has: ${known}`);
  return enabled ? { operations: [...rest.operations, ...new Set(operations)] } : rest;
}

/** What the connection's account can grant: a gateway's list is the one read at sign-in. */
async function grantable(row: Doc<"connectorConnections">) {
  if (row.route) return row.options ?? [];
  const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
  const sealed = await ensure(row.sealed).notNull(errors.credential);
  const { credential } = await openCredential(sealed, binding(provider.id, { projectId: row.projectId, connectionId: row._id }));
  return provider.account(credential).discover(credential);
}

export const edit = mutation({
  args: {
    ...target,
    name: v.optional(grant.name),
    resources: v.optional(grant.resources),
    expectedResources: v.optional(grant.resources),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId, project } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    if (!row.route) await ensure(providers().get(row.provider)).notNull(errors.disabled);
    const name = args.name === undefined ? row.name : await requireConnectionName(ctx, { ...args, name: args.name });
    let resources = row.resources;
    if (args.resources) {
      ensure(JSON.stringify(args.expectedResources) === JSON.stringify(row.resources)).isTrue(errors.stale);
      await requireConnected(ctx, row, project);
      resources = validateResources(args.resources, await grantable(row));
      ensure(!row.route || resources.length === 1).isTrue(errors.resources);
    }
    await updateConnection(ctx, row._id, { name, resources });
    if (args.resources) await syncEvents(ctx, args.projectId);
    await audit(ctx, {
      projectId: args.projectId,
      connectionId: row._id,
      userId,
      operation: "edit",
      added: resources.filter((id) => !row.resources.includes(id)),
      removed: row.resources.filter((id) => !resources.includes(id)),
    });
    return null;
  },
});

export const rotate = mutation({
  args: target,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    const sealed = await ensure(row.sealed).notNull(errors.gatewayRotate);
    const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
    const key = binding(provider.id, args);
    const old = await openCredential(sealed, key).catch(() => null);
    const account = provider.account(old?.credential);
    if (old) account.revoke(old.credential);
    await updateConnection(ctx, row._id, { sealed: await seal(account.connect(row.kind), key) });
    await audit(ctx, { ...args, userId, operation: "rotate" });
    return null;
  },
});

export const disconnect = mutation({
  args: target,
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    const provider = providers().get(row.provider);
    if (provider && row.sealed) {
      const old = await openCredential(row.sealed, binding(provider.id, args)).catch(() => null);
      if (old) provider.account(old.credential).revoke(old.credential);
    }
    await removeConnection(ctx, row);
    await audit(ctx, { ...args, userId, operation: "disconnect" });
    return null;
  },
});

/** Runs inside the project's own deletion, so no credential or gateway access outlives it. */
export const removeProject = internalMutation({
  args: { projectId, organizationId: v.id("organizations"), userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { projectId, organizationId, userId }) => {
    for (const row of await listConnections(ctx, projectId)) await removeConnection(ctx, row);
    for (const { _id: gatewayAccountId, projectIds } of await listGatewayAccounts(ctx, organizationId)) {
      if (!projectIds.includes(projectId)) continue;
      await updateGatewayAccount(ctx, gatewayAccountId, { projectIds: projectIds.filter((id) => id !== projectId) });
      await auditGateway(ctx, { gatewayAccountId, organizationId, userId, operation: "update", removed: [projectId] });
    }
    await ctx.runMutation(internal.integrations.connectors.purgeAudit, { projectId });
    return null;
  },
});

/** Deletes what `endPermissions` left over, a page at a time. */
export const sweep = internalMutation({
  args: { connectionId, kind: v.union(v.literal("thread"), v.literal("automation"), v.literal("request")), cursor: v.union(v.string(), v.null()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const cursor = await permissions[args.kind].sweep(ctx, args.connectionId, args.cursor);
    if (cursor !== null) await ctx.scheduler.runAfter(0, internal.integrations.connectors.sweep, { ...args, cursor });
    return null;
  },
});

export const purgeAudit = internalMutation({
  args: { projectId },
  returns: v.null(),
  handler: async (ctx, args) => {
    const more = [await purgeAuditBatch(ctx, args.projectId), await purgeApprovalsBatch(ctx, args.projectId)];
    if (more.includes(true))
      await ctx.scheduler.runAfter(0, internal.integrations.connectors.purgeAudit, args);
    return null;
  },
});

const failure = v.object({ error: v.string() });
const readResult = v.union(v.object({ connectionId, resourceId: v.string(), count: v.number() }), failure);

export const view = mutation({
  args: { ...target, resourceId: v.string() },
  returns: readResult,
  handler: (ctx, args) => read(ctx, { ...args, operation: "read" }, "native"),
});

const request = {
  ...agent,
  ...attributionTokenArgs,
  connectionId: v.optional(connectionId),
  resourceId: v.string(),
  operation: v.string(),
};

/** For published CLIs, which call it as a mutation. It can't reach a gateway; `execute` can. */
export const run = mutation({
  args: request,
  returns: readResult,
  handler: (ctx, args) => read(ctx, args, "agent"),
});

const executeResult = v.union(
  ...readResult.members,
  v.object({ connectionId, resourceId: v.string(), issue: issueResult.one }),
  v.object({ connectionId, resourceId: v.string(), issues: issueResult.many }),
  toolResult,
  approvalAsked,
);
/** `input` is a JSON object, as text: a tool's field names don't have to be ones Convex accepts. */
const executeArgs = { ...request, input: v.optional(v.string()) };

/**
 * Runs one connector read: checks and records it, calls the service once, then checks again (docs/specs/connectors.md#the-reads).
 * A tool that changes data goes to `requestChange`, which asks for approval or runs it.
 */
export const execute = action({
  args: executeArgs,
  returns: executeResult,
  handler: async (ctx, args): Promise<Infer<typeof executeResult>> => {
    const started = await ctx.runMutation(internal.integrations.connectors.start, args);
    if (!("call" in started)) return started;
    const { call, ...target } = started;
    if (call.auditId === null) {
      const { projectId, apiKey, attributionToken, operation } = args;
      const { route, input, access, identity, sealed, binding, keyVersion } = call;
      const key = { gatewayAccountId: route.gatewayAccountId, sealed, binding, keyVersion };
      return requestChange(ctx, { projectId, apiKey, attributionToken, operation, ...target, route, input, identity, version: access!.version, key });
    }
    let answer: Answer;
    try {
      const client = await openComposio(call.sealed, call.binding);
      answer = await (call.access ? runTool : runRead)(client, call, args.operation, target.resourceId);
    } catch (cause) {
      answer = gatewayFailures[cause instanceof GatewayError ? cause.reason : "uncertain"];
    }
    const { apiKey, projectId } = args;
    const allowed = await ctx.runMutation(internal.integrations.connectors.finish, {
      ...target, apiKey, projectId, outcome: answer.outcome, operation: args.operation, auditId: call.auditId, keyVersion: call.keyVersion,
    });
    if (!allowed) return { error: errors.denied };
    return "found" in answer ? { ...target, ...answer.found } : { error: answer.error };
  },
});

const call = v.object({
  /** Null when the operation changes data, so this isn't a run yet. */
  auditId: v.union(v.id("connectorAudit"), v.null()),
  route: connectionRoute,
  service: v.string(),
  access: v.union(serviceAccess, v.null()),
  identity: v.optional(namedResource),
  input: v.string(),
  sealed: sealedCredential,
  binding: v.string(),
  keyVersion: v.number(),
});
const started = v.object({ connectionId, resourceId: v.string(), call });
type Call = Infer<typeof call>;
type Found = GatewayResult | { result: string; note: string | null };
type Answer = { outcome: "success"; found: Found } | { outcome: Infer<typeof callOutcome>; error: string };

/** One of Convoy's own reads, held to the granted team or project. */
async function runRead(client: ComposioClient, { service: id, route, identity, input }: Call, name: string, resourceId: string): Promise<Answer> {
  const { service, operation } = await ensure(reviewedRead(id, name)).notNull(errors.unknown);
  const found = await client.read(service, operation, route, { identityId: identity?.id ?? "", resourceId }, JSON.parse(input));
  return found ? { outcome: "success", found } : { outcome: "provider", error: service.missing };
}

/** One tool from the catalog. Its marks are read again first, so one that lost them never runs. */
async function runTool(client: ComposioClient, { access, route, input: text }: Call, name: string): Promise<Answer> {
  const tool = await client.runnable(name, access!.version);
  const input = JSON.parse(text);
  const problem = inputProblem(tool, input);
  if (problem) return { outcome: "denied", error: problem };
  return toToolResult(await client.run(tool, route, input));
}

function mayRead(row: Doc<"connectorConnections">, { operation, resourceId }: { operation: string; resourceId: string }) {
  return row.resources.includes(resourceId) && allowedOperations(row).includes(operation);
}

/** Null when it isn't a JSON object. */
function toInput(text = "{}"): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : null;
  } catch {
    return null;
  }
}

export const start = internalMutation({
  args: executeArgs,
  returns: v.union(...readResult.members, started),
  handler: async (ctx, args): Promise<Infer<typeof readResult> | Infer<typeof started>> => {
    const { input, ...rest } = args;
    const principal = await authorize(ctx, args);
    const id = await ensure(args.connectionId ?? null).notNull(errors.missing);
    const row = await resolveConnection(ctx, { projectId: args.projectId, connectionId: id });
    if (!row.route) return read(ctx, rest, "agent");
    const { account, health } = await resolveRoute(ctx, row.route, principal.project);
    const operation = row.access ? null : reviewedRead(row.provider, args.operation)?.operation;
    const { kind } = decideCall(row, args.operation);
    const known = row.access ? kind !== "off" : !!operation;
    const change = kind === "ask";
    const entry = {
      projectId: args.projectId,
      connectionId: id,
      userId: principal.userId,
      attribution: await verifyThreadContext(args.attributionToken, principal),
      // Never the caller's own text. Whether a change asks or runs is decided once the gateway described the tool.
      operation: !known ? "unknown" : change ? `request:${args.operation}` : args.operation,
    };
    async function fail(outcome: "unknown" | "denied" | "credential", error: string = errors[outcome]) {
      await audit(ctx, { ...entry, outcome });
      return { error };
    }
    if (!known) return row.access ? fail("denied", errors.toolOff) : fail("unknown");
    if (!mayRead(row, args)) return fail("denied", row.resources.includes(args.resourceId) ? errors.readOff : errors.denied);
    if (health !== "connected") return fail(health === "expired" ? "credential" : "denied", routeErrors[health]);
    if (!account?.sealed) return fail("denied", errors.blocked);
    let parsed = toInput(input);
    if (!parsed) return fail("denied", errors.input);
    try {
      if (operation) parsed = operation.parse(input && parsed);
    } catch (error) {
      return fail("denied", error instanceof GatewayError ? error.message : errors.provider);
    }
    const key = gatewayBinding(account);
    const opened = await openCredential(account.sealed, key).catch(() => null);
    if (!opened) return fail("credential");
    // Rewrapping stays out of the way of a broken new key, as for the reference connector.
    const sealed = opened.rewrap ? await seal(opened.credential, key).catch(() => account.sealed!) : account.sealed;
    if (sealed !== account.sealed) await updateGatewayAccount(ctx, account._id, { sealed });
    if (change) await authorizeChange(ctx, args);
    // Uncertain until `finish` says otherwise, so a crash in between stays uncertain.
    const auditId = change ? null : await audit(ctx, { ...entry, resourceId: args.resourceId, outcome: "uncertain" });
    return {
      connectionId: id,
      resourceId: args.resourceId,
      call: { auditId, route: row.route, service: row.provider, access: row.access ?? null, identity: row.identity, input: JSON.stringify(parsed), sealed, binding: key, keyVersion: account.keyVersion },
    };
  },
});

/** Records the outcome, also on the approval it used. False withholds the result: access ended while the call was running. */
export const finish = internalMutation({
  args: {
    ...agent,
    connectionId,
    resourceId: v.string(),
    operation: v.string(),
    outcome: callOutcome,
    auditId: v.id("connectorAudit"),
    keyVersion: v.number(),
    approvalId: v.optional(v.id("connectorApprovals")),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await getConnection(ctx, args.connectionId);
    const access = await (args.approvalId ? authorizeChange : authorize)(ctx, args).catch(() => null);
    const account = row?.route ? await getGatewayAccount(ctx, row.route.gatewayAccountId) : null;
    if (args.outcome === "credential") await rejectGatewayKey(ctx, account, args.keyVersion);
    const health = access && gatewayHealth(account, access.project);
    // A change is only asked for on a working gateway, so its answer needs one too. A read's own refusal expires it.
    const allowed = (health === "connected" || (health === "expired" && !args.approvalId)) && !!row && mayRead(row, args) && (!args.approvalId || decideCall(row, args.operation).kind === "ask");
    if (args.approvalId && (await getApproval(ctx, args.approvalId))) await updateApproval(ctx, args.approvalId, { outcome: args.outcome });
    // A change that went through stays one, whoever may see its answer. The project, and its audit with it, may be gone by now.
    const kept = allowed || args.outcome === "uncertain" || args.approvalId;
    if (await getAudit(ctx, args.auditId)) await setAuditOutcome(ctx, args.auditId, kept ? args.outcome : "denied");
    return allowed;
  },
});

const refreshed = v.object({
  identity: namedResource,
  options: v.array(namedResource),
  /** Granted resources that aren't in the list anymore. The grant stays. */
  missing: v.array(v.string()),
});
/** Both services list at most this many, so a full list may leave some out. */
const listed = 100;

/** Reads what a gateway-backed connection may be granted again, through its own sign-in (docs/specs/connectors.md#refreshing-the-list). */
export const refresh = action({
  args: { ...agent, connectionId },
  returns: refreshed,
  handler: async (ctx, args): Promise<Infer<typeof refreshed>> => {
    const { service: id, route, sealed, binding, ...call } = await ctx.runMutation(internal.integrations.connectors.startRefresh, args);
    const service = await ensure(gatewayService(id)).notNull(errors.unsupported);
    let workspace: Infer<typeof serviceWorkspace> | null = null;
    let outcome: Infer<typeof callOutcome> = "success";
    let error: string = errors.changed;
    try {
      workspace = await (await openComposio(sealed, binding)).workspace(service, route);
    } catch (cause) {
      ({ outcome, error } = gatewayFailures[cause instanceof GatewayError ? cause.reason : "uncertain"]);
      if (outcome === "uncertain") error = errors.gatewayUnreachable;
    }
    const result = await ctx.runMutation(internal.integrations.connectors.finishRefresh, { ...args, ...call, workspace, outcome });
    if (!result) throw new ConvexError(error);
    if ("error" in result) throw new ConvexError(result.error);
    return result;
  },
});

export const startRefresh = internalMutation({
  args: { ...agent, connectionId },
  returns: v.object({
    auditId: v.id("connectorAudit"),
    service: v.string(),
    route: connectionRoute,
    sealed: sealedCredential,
    binding: v.string(),
    keyVersion: v.number(),
  }),
  handler: async (ctx, args) => {
    const { userId, project } = await authorize(ctx, args, true);
    const row = await resolveConnection(ctx, args);
    // A whole-account grant has no list to read again.
    const route = await ensure(row.access ? null : (row.route ?? null)).notNull(errors.unsupported);
    await requireConnected(ctx, row, project);
    const account = await ensure(getGatewayAccount(ctx, route.gatewayAccountId)).notNull(errors.blocked);
    const sealed = await ensure(account.sealed ?? null).notNull(errors.blocked);
    // Uncertain until `finishRefresh` says otherwise, as for a read.
    const auditId = await audit(ctx, { projectId: args.projectId, connectionId: row._id, userId, operation: "refresh:resources", outcome: "uncertain" });
    return { auditId, service: row.provider, route, sealed, binding: gatewayBinding(account), keyVersion: account.keyVersion };
  },
});

/** Saves the list if everything `startRefresh` checked still holds. Null saves nothing. Never touches the grant, the reads or the name. */
export const finishRefresh = internalMutation({
  args: {
    ...agent,
    connectionId,
    auditId: v.id("connectorAudit"),
    keyVersion: v.number(),
    workspace: v.union(serviceWorkspace, v.null()),
    outcome: callOutcome,
  },
  returns: v.union(refreshed, failure, v.null()),
  handler: async (ctx, args): Promise<Infer<typeof refreshed> | Infer<typeof failure> | null> => {
    const { workspace } = args;
    const row = await getConnection(ctx, args.connectionId);
    const account = row?.route ? await getGatewayAccount(ctx, row.route.gatewayAccountId) : null;
    if (args.outcome === "credential") await rejectGatewayKey(ctx, account, args.keyVersion);
    const settle = async (outcome: Infer<typeof callOutcome> | "denied") => {
      // The project, and its audit with it, may be gone by now.
      if (await getAudit(ctx, args.auditId)) await setAuditOutcome(ctx, args.auditId, outcome);
    };
    if (!workspace) {
      await settle(args.outcome);
      return null;
    }
    const access = await authorize(ctx, args, true).catch(() => null);
    const valid = access && gatewayHealth(account, access.project) === "connected" && account?.keyVersion === args.keyVersion;
    if (!row || !granted(row, args.projectId) || !valid) {
      await settle("denied");
      return null;
    }
    const { identity, resources } = workspace;
    if (row.identity?.id !== identity.id) {
      await settle("denied");
      return { error: errors.otherAccount };
    }
    const unlisted = row.resources.filter((id) => !resources.some((option) => option.id === id));
    // A full list doesn't prove that a granted one is gone, so it stays with its last known name.
    const kept = resources.length >= listed ? (row.options ?? []).filter(({ id }) => unlisted.includes(id)) : [];
    const options = [...resources, ...kept];
    await updateConnection(ctx, row._id, { identity, options });
    await settle("success");
    return { identity, options, missing: unlisted.filter((id) => !kept.some((option) => option.id === id)) };
  },
});

async function read(
  ctx: MutationCtx,
  args: {
    projectId: Id<"projects">;
    connectionId?: Id<"connectorConnections">;
    apiKey?: string;
    operation: string;
    resourceId: string;
    attributionToken?: string;
  },
  capability: "native" | "agent"
) {
  const principal = await authorize(ctx, args, capability === "native");
  const id = await ensure(args.connectionId ?? null).notNull(errors.missing);
  const identity = { projectId: args.projectId, connectionId: id };
  const row = await resolveConnection(ctx, identity);
  const actor = { ...identity, userId: principal.userId, attribution: await verifyThreadContext(args.attributionToken, principal) };
  const operation = capability === "native" ? "view" : "read";
  async function fail(outcome: "unknown" | "denied" | "credential" | "provider") {
    await audit(ctx, { ...actor, operation: outcome === "unknown" ? "unknown" : operation, outcome });
    return { error: errors[outcome] };
  }
  if (row.route) {
    await fail("denied");
    return { error: capability === "agent" ? errors.update : errors.unsupported };
  }
  const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
  if (args.operation !== "read") return fail("unknown");
  if (!provider[capability] || !row[capability] || !row.resources.includes(args.resourceId)) return fail("denied");
  const key = binding(provider.id, identity);
  const opened = row.sealed && (await openCredential(row.sealed, key).catch(() => null));
  if (!opened) return fail("credential");
  const account = provider.account(opened.credential);
  let saving = false;
  async function persist(credential: Credential, operation: "refresh" | "rewrap") {
    saving = true;
    await updateConnection(ctx, id, { sealed: await seal(credential, key) });
    await audit(ctx, { ...actor, operation });
    saving = false;
  }
  const now = Date.now();
  const { credential, rewrap } = opened;
  let result;
  try {
    if (rewrap && (credential.kind !== "oauth" || credential.expiresAt > now)) await persist(credential, "rewrap");
    result = await executeAction(account, capability === "native" ? account.readSite : account.actions.read, {
      credential,
      resourceId: args.resourceId,
      now,
      save: (next) => persist(next, "refresh"),
    });
  } catch (error) {
    if (!saving) return fail("provider");
    if (error instanceof ConvexError && error.data === errors.credential) return fail("credential");
    throw error;
  }
  await audit(ctx, { ...actor, operation, resourceId: args.resourceId });
  return { connectionId: id, resourceId: args.resourceId, count: result.count };
}
