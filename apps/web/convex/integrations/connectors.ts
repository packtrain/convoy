import { execute, referenceFixture, registry, type Credential, type Resource } from "@convoy/integrations";
import { internal } from "../_generated/api";
import { ConvexError, v } from "convex/values";
import { ProjectPermission } from "../../lib/authz/permissions";
import type { Doc, Id } from "../_generated/dataModel";
import { env, internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { getAuthenticatedAccess } from "../lib/access/auth";
import { requireAuthorizedProject } from "../lib/access/permissions";
import { attributionTokenArgs, verifyThreadContext } from "../lib/access/threadContext";
import { ensure } from "../lib/shared/ensure";
import {
  audit,
  deleteConnection,
  getConnection,
  insertConnection,
  limit,
  listConnections,
  purgeAuditBatch,
  updateConnection,
} from "./lib/connectorConnectionsRepo";
import { errors } from "./errors";
import { hasCurrentKey, openCredential, seal } from "./lib/credentials";
import { credentialKind } from "../lib/contracts/integrations";
import { connectionInfo, managedConnection, toConnectionInfo } from "./lib/validators";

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
  const enabled =
    (env.CONNECTOR_ENV === "dev" || env.CONNECTOR_ENV === "test") &&
    env.REFERENCE_CONNECTOR_URL &&
    env.REFERENCE_CONNECTOR_URL === env.CONVEX_CLOUD_URL;
  return registry(enabled ? fixtures : []);
}

async function authorize(ctx: QueryCtx, args: { projectId: Id<"projects">; apiKey?: string }, admin = false) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  await requireAuthorizedProject(
    ctx,
    principal,
    args.projectId,
    admin ? ProjectPermission.PROJECT_UPDATE : ProjectPermission.PROJECT_VIEW
  );
  return principal;
}

function granted(row: Doc<"connectorConnections">, project: Id<"projects">) {
  return row.projectId === project && row.owner.kind === "project" && row.owner.projectId === project;
}

async function resolve(ctx: QueryCtx, args: Target) {
  const row = await ensure(getConnection(ctx, args.connectionId)).notNull(errors.unavailable);
  ensure(granted(row, args.projectId)).isTrue(errors.unavailable);
  return row;
}

function binding(provider: string, args: Target) {
  return `${provider}:${args.projectId}:${args.connectionId}`;
}

async function validateName(
  ctx: QueryCtx,
  args: { projectId: Id<"projects">; connectionId?: Id<"connectorConnections">; name: string }
) {
  const name = args.name.trim();
  ensure(name.length > 0 && name.length <= 80).isTrue(errors.name);
  const rows = await listConnections(ctx, args.projectId);
  if (!args.connectionId) ensure(rows.length).lt(limit, errors.limit);
  ensure(rows.some((row) => row._id !== args.connectionId && row.name.toLowerCase() === name.toLowerCase())).isFalse(
    errors.duplicate
  );
  return name;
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
  }),
  handler: async (ctx, args) => {
    await authorize(ctx, args, true);
    const catalog = providers();
    const provider = catalog.get(reference.id);
    const rows = await listConnections(ctx, args.projectId);
    return {
      accounts: rows
        .filter((row) => granted(row, args.projectId))
        .map((row) => {
          const support = catalog.get(row.provider);
          return {
            ...toConnectionInfo(row, support?.agent && row.agent ? ["read"] : []),
            native: support?.native ? row.native === true : null,
            agent: support?.agent ? row.agent === true : null,
            supportsEvents: support?.supportsEvents ?? false,
          };
        }),
      sites:
        provider && (await hasCurrentKey())
          ? { oauth: preview(provider, "oauth"), apiKey: preview(provider, "apiKey") }
          : null,
    };
  },
});

export const list = query({
  args: agent,
  returns: v.array(connectionInfo),
  handler: async (ctx, args) => {
    await authorize(ctx, args);
    const catalog = providers();
    if (!catalog.size) return [];
    const rows = await listConnections(ctx, args.projectId);
    return rows.flatMap((row) => {
      const provider = catalog.get(row.provider);
      return provider?.agent && row.agent && granted(row, args.projectId)
        ? [toConnectionInfo(row, Object.keys(provider.account().actions))]
        : [];
    });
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
    const name = await validateName(ctx, args);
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
      sealed: { keyId: "", iv: new ArrayBuffer(0), ciphertext: new ArrayBuffer(0) },
    });
    const identity = { projectId: args.projectId, connectionId: id };
    await updateConnection(ctx, id, { sealed: await seal(credential, binding(provider.id, identity)) });
    await audit(ctx, { ...identity, userId, operation: "add", added: resources });
    return id;
  },
});

export const setAccess = mutation({
  args: { ...agent, connectionId, capability: v.union(v.literal("native"), v.literal("agent")), enabled: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await authorize(ctx, args, true);
    const row = await resolve(ctx, args);
    const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
    ensure(provider[args.capability]).isTrue(errors.unsupported);
    await updateConnection(ctx, row._id, { [args.capability]: args.enabled });
    await audit(ctx, {
      userId,
      projectId: args.projectId,
      connectionId: row._id,
      operation: `${args.enabled ? "enable" : "disable"}:${args.capability}`,
    });
    return null;
  },
});

export const edit = mutation({
  args: {
    ...target,
    name: v.optional(grant.name),
    resources: v.optional(grant.resources),
    expectedResources: v.optional(grant.resources),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { userId } = await authorize(ctx, args, true);
    const row = await resolve(ctx, args);
    const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
    const name = args.name === undefined ? row.name : await validateName(ctx, { ...args, name: args.name });
    let resources = row.resources;
    if (args.resources) {
      ensure(JSON.stringify(args.expectedResources) === JSON.stringify(row.resources)).isTrue(errors.stale);
      const { credential } = await openCredential(row.sealed, binding(provider.id, args));
      resources = validateResources(args.resources, provider.account(credential).discover(credential));
    }
    await updateConnection(ctx, row._id, { name, resources });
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
    const row = await resolve(ctx, args);
    const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
    const key = binding(provider.id, args);
    const old = await openCredential(row.sealed, key).catch(() => null);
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
    const row = await resolve(ctx, args);
    const provider = providers().get(row.provider);
    if (provider) {
      const old = await openCredential(row.sealed, binding(provider.id, args)).catch(() => null);
      if (old) provider.account(old.credential).revoke(old.credential);
    }
    await deleteConnection(ctx, row._id);
    await audit(ctx, { ...args, userId, operation: "disconnect" });
    return null;
  },
});

export const purgeAudit = internalMutation({
  args: { projectId },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (await purgeAuditBatch(ctx, args.projectId))
      await ctx.scheduler.runAfter(0, internal.integrations.connectors.purgeAudit, args);
    return null;
  },
});

const readResult = v.union(
  v.object({ connectionId, resourceId: v.string(), count: v.number() }),
  v.object({ error: v.string() })
);

export const view = mutation({
  args: { ...target, resourceId: v.string() },
  returns: readResult,
  handler: (ctx, args) => read(ctx, { ...args, operation: "read" }, "native"),
});

export const run = mutation({
  args: {
    ...agent,
    ...attributionTokenArgs,
    connectionId: v.optional(connectionId),
    resourceId: v.string(),
    operation: v.string(),
  },
  returns: readResult,
  handler: (ctx, args) => read(ctx, args, "agent"),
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
  const row = await resolve(ctx, identity);
  const provider = await ensure(providers().get(row.provider)).notNull(errors.disabled);
  const actor = { ...identity, userId: principal.userId, attribution: await verifyThreadContext(args.attributionToken, principal) };
  const operation = capability === "native" ? "view" : "read";
  async function fail(outcome: "unknown" | "denied" | "credential" | "provider") {
    await audit(ctx, { ...actor, operation: outcome === "unknown" ? "unknown" : operation, outcome });
    return { error: errors[outcome] };
  }
  if (args.operation !== "read") return fail("unknown");
  if (!provider[capability] || !row[capability] || !row.resources.includes(args.resourceId)) return fail("denied");
  const key = binding(provider.id, identity);
  const opened = await openCredential(row.sealed, key).catch(() => null);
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
    result = await execute(account, capability === "native" ? account.readSite : account.actions.read, {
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
