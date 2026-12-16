import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { getAuthenticatedUser, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { authorizeProjectAccess, hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission, hasProjectPermission } from "../../lib/authz/permissions";
import type { ProjectRole } from "../../lib/authz/roles";
import { environmentModeValidator, setupRequestStatusValidator, setupSourceValidator, isConfiguredPath } from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { getProjectById } from "../projects/lib/projectsRepo";
import { listMembershipsForUser } from "../projects/lib/membersRepo";
import { listMembershipsForUser as listOrgMembershipsForUser } from "../organizations/lib/membersRepo";
import { errors } from "./errors";
import { PROFILE_KEY_PATTERN } from "./lib/constants";
import { toCloneRepository, toHttpsCloneUrl } from "./lib/normalize";
import { findLinkedRepository } from "../integrations/github/lib/integrationRepositoriesRepo";
import { listActiveRepositoryLinksForProject } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { findValidAgentKey } from "./lib/permissions";
import { listActiveProfilesByUserAndProject } from "./lib/cliProfilesRepo";
import {
  findEnvironmentByApiKeyId,
  getEnvironmentById,
  listActiveEnvironmentsByUser,
  listActiveProfilesByEnvironment,
  type UserEnvironment,
} from "./lib/environmentsRepo";
import {
  deleteSetupRequest,
  findSetupRequest,
  getSetupRequestById,
  insertSetupRequest,
  listSetupRequestsByStatus,
  listSetupRequestsByEnvironment,
  listSetupRequestsByUserAndProject,
  patchSetupRequest,
} from "./lib/setupRequestsRepo";

// Same rule as the CLI's profile key (apps/cli project validators).
const MAX_FOLDER_LENGTH = 1024;
const MAX_ERROR_LENGTH = 1000;
const MAX_CLONE_URL_LENGTH = 2048;

/** Absolute or `~/`, without `.`/`..` segments; the CLI expands `~` to its home. */
function isValidFolder(folder: string): boolean {
  return folder.length <= MAX_FOLDER_LENGTH && /^(~\/|\/)/.test(folder) && !folder.split("/").some((part) => part === "." || part === "..");
}

/** HTTPS without credentials, as `project add --clone` requires. */
function isValidCloneUrl(cloneUrl: string): boolean {
  let url: URL;
  try { url = new URL(cloneUrl); } catch { return false; }
  return cloneUrl.length <= MAX_CLONE_URL_LENGTH && url.protocol === "https:" && url.hostname !== "" && !url.username && !url.password;
}

const requestValidator = v.object({
  _id: v.id("setupRequests"),
  status: setupRequestStatusValidator,
  error: v.optional(v.string()),
  profileKey: v.string(),
  folder: v.optional(v.string()),
  cloneUrl: v.optional(v.string()),
});

/**
 * Profile keys another of the caller's profiles or requests holds in this project: a profile's identity is
 * user + project + key, so a second machine reusing one would take over the first one's profile.
 */
async function keysTakenInProject(ctx: QueryCtx, userId: Id<"users">, projectId: Id<"projects">, environmentId: Id<"environments">): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const profile of await listActiveProfilesByUserAndProject(ctx, userId, projectId)) {
    if (profile.environmentId !== environmentId) keys.add(profile.profileKey ?? "");
  }
  for (const request of await listSetupRequestsByUserAndProject(ctx, userId, projectId)) {
    if (request.environmentId !== environmentId) keys.add(request.profileKey);
  }
  return keys;
}

/**
 * The composer dropdown's "Not set up" group: the caller's offered environments without a profile in
 * this project, with their unfinished requests. Spec: docs/specs/cli-user-environments.md#first-use-in-a-project
 */
export const listOffered = query({
  args: { projectId: v.id("projects") },
  returns: v.object({
    projectName: v.string(),
    projectAlias: v.string(),
    environments: v.array(
      v.object({
        _id: v.id("environments"),
        name: v.string(),
        mode: environmentModeValidator,
        isOnline: v.boolean(),
        request: v.union(requestValidator, v.null()),
      })
    ),
  }),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    const access = user ? await authorizeProjectAccess(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD) : null;
    if (!user || !access) return { projectName: "", projectAlias: "", environments: [] };
    const { name: projectName, alias: projectAlias } = access.project;
    const environments = await listActiveEnvironmentsByUser(ctx, user._id);
    if (environments.length === 0) return { projectName, projectAlias, environments: [] };
    const setUp = new Set((await listActiveProfilesByUserAndProject(ctx, user._id, args.projectId)).map((profile) => profile.environmentId));
    const requests = new Map((await listSetupRequestsByUserAndProject(ctx, user._id, args.projectId)).map((request) => [request.environmentId, request]));
    return { projectName, projectAlias, environments: environments.filter((environment) => !setUp.has(environment._id)).map((environment) => {
      const request = requests.get(environment._id);
      return {
        _id: environment._id,
        name: environment.name,
        mode: environment.mode,
        isOnline: environment.isOnline === true,
        request: request ? { _id: request._id, status: request.status, error: request.error, profileKey: request.profileKey, folder: request.folder, cloneUrl: request.cloneUrl } : null,
      };
    }) };
  },
});

/**
 * Set up popup defaults: the alias lowercased and `~/convoy/<key>`, with the org slug in front when the key or folder
 * is taken on this environment or the key in this project, then a number. The clone URL comes from the owner's
 * other profiles in this project. Isolated mode has no folder: the key names it under the workspace root.
 */
export const defaults = query({
  args: { environmentId: v.id("environments"), projectId: v.id("projects") },
  returns: v.object({ profileKey: v.string(), folder: v.optional(v.string()), cloneUrl: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireOwnEnvironment(ctx, user._id, args.environmentId);
    const { project } = await requireAuthorizedProject(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD);
    const keys = await keysTakenInProject(ctx, user._id, project._id, environment._id);
    const cloneUrl = (await listActiveProfilesByUserAndProject(ctx, user._id, project._id))
      .flatMap((profile) => profile.paths).map((path) => toHttpsCloneUrl(path.gitRemoteUrl)).find((url) => url !== null) ?? undefined;
    const folders: string[] = [];
    for (const profile of await listActiveProfilesByEnvironment(ctx, environment._id)) {
      if (profile.profileKey) keys.add(profile.profileKey);
      folders.push(...profile.paths.filter(isConfiguredPath).map((path) => path.path));
    }
    for (const request of await listSetupRequestsByEnvironment(ctx, environment._id)) {
      if (request.projectId === project._id) continue;
      keys.add(request.profileKey);
      if (request.folder) folders.push(request.folder);
    }
    const key = project.alias.toLowerCase();
    // Isolated: every profile's folder is its key, so the key check covers it.
    const isolated = environment.mode === "isolated";
    // Profile paths are absolute and the default is `~/`-relative, so compare the tail.
    const taken = (candidate: string) => !PROFILE_KEY_PATTERN.test(candidate) || keys.has(candidate) ||
      (!isolated && folders.some((folder) => folder === `~/convoy/${candidate}` || folder.endsWith(`/convoy/${candidate}`)));
    let profileKey = key;
    if (taken(key)) {
      const organization = await getActiveOrganizationById(ctx, project.organizationId);
      // Bounded: each taken key or folder blocks at most one suffix.
      const candidates = [`${organization?.slug.toLowerCase()}-${key}`, ...Array.from({ length: keys.size + folders.length + 1 }, (_, index) => `${key}-${index + 2}`)];
      profileKey = candidates.find((candidate) => !taken(candidate)) ?? key;
    }
    return { profileKey, ...(!isolated && { folder: `~/convoy/${profileKey}` }), cloneUrl };
  },
});

/**
 * Set up: write a pending request for the environment's service. Retry replaces a failed one. A clone URL clones into
 * the folder. Isolated mode drops the folder: the service uses the key under its workspace root.
 */
export const create = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects"), profileKey: v.string(), folder: v.optional(v.string()), cloneUrl: v.optional(v.string()) },
  returns: v.id("setupRequests"),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireOwnEnvironment(ctx, user._id, args.environmentId);
    await requireAuthorizedProject(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD);
    const profileKey = args.profileKey.trim();
    const folder = environment.mode === "isolated" ? undefined : args.folder?.trim() ?? "";
    ensure(PROFILE_KEY_PATTERN.test(profileKey)).isTrue(errors.SETUP_PROFILE_KEY_INVALID);
    if (folder !== undefined) ensure(isValidFolder(folder)).isTrue(errors.SETUP_FOLDER_INVALID);
    const cloneUrl = args.cloneUrl?.trim();
    if (cloneUrl !== undefined) ensure(isValidCloneUrl(cloneUrl)).isTrue(errors.SETUP_CLONE_URL_INVALID);
    const source = cloneUrl === undefined ? "empty" as const : "clone" as const;
    const profiles = await listActiveProfilesByUserAndProject(ctx, user._id, args.projectId);
    ensure(profiles.some((profile) => profile.environmentId === environment._id)).isFalse(errors.SETUP_ALREADY_DONE);
    ensure((await keysTakenInProject(ctx, user._id, args.projectId, environment._id)).has(profileKey)).isFalse(errors.SETUP_PROFILE_KEY_TAKEN);

    const existing = await findSetupRequest(ctx, environment._id, args.projectId);
    if (existing) {
      ensure(existing.status).notEq("pending", errors.SETUP_ALREADY_PENDING);
      await patchSetupRequest(ctx, existing._id, { profileKey, folder, source, cloneUrl, status: "pending", error: undefined });
      return existing._id;
    }
    return insertSetupRequest(ctx, { environmentId: environment._id, userId: user._id, projectId: args.projectId, profileKey, folder, source, cloneUrl });
  },
});

/** Cancel a pending request or dismiss a failed one. */
export const remove = mutation({
  args: { requestId: v.id("setupRequests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const request = await getSetupRequestById(ctx, args.requestId);
    if (!request || request.userId !== user._id) return null;
    await deleteSetupRequest(ctx, request._id);
    return null;
  },
});

/** Settings expanded row: every project the environment is offered in, with its state. */
export const listProjects = query({
  args: { environmentId: v.id("environments") },
  returns: v.array(
    v.object({
      projectId: v.id("projects"),
      name: v.string(),
      alias: v.string(),
      organizationName: v.string(),
      state: v.union(v.literal("ready"), v.literal("pending"), v.literal("failed"), v.literal("none")),
      folder: v.optional(v.string()),
      error: v.optional(v.string()),
    })
  ),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireOwnEnvironment(ctx, user._id, args.environmentId);
    const profiles = new Map((await listActiveProfilesByEnvironment(ctx, environment._id)).map((profile) => [profile.projectId, profile]));
    const requests = new Map((await listSetupRequestsByEnvironment(ctx, environment._id)).map((request) => [request.projectId, request]));
    // The composer's rule: an organization membership plus a project role with CLI_THREAD. One read per organization.
    const organizations = new Map((await Promise.all((await listOrgMembershipsForUser(ctx, user._id))
      .map((membership) => getActiveOrganizationById(ctx, membership.organizationId))))
      .filter((organization) => organization !== null).map((organization) => [organization._id, organization]));
    const memberships = (await listMembershipsForUser(ctx, user._id)).filter((membership) =>
      hasProjectPermission(membership.role as ProjectRole, ProjectPermission.CLI_THREAD));
    const rows = await Promise.all(memberships.map(async (membership) => {
      const project = await getProjectById(ctx, membership.projectId);
      const organization = project && !project.isDeleted ? organizations.get(project.organizationId) : undefined;
      if (!project || !organization) return null;
      const profile = profiles.get(project._id);
      const request = requests.get(project._id);
      const base = { projectId: project._id, name: project.name, alias: project.alias, organizationName: organization.name };
      if (profile) return { ...base, state: "ready" as const, folder: profile.paths.find(isConfiguredPath)?.path };
      if (request) return { ...base, state: request.status, folder: request.folder, error: request.error };
      return { ...base, state: "none" as const };
    }));
    return rows.filter((row) => row !== null).sort((a, b) => a.organizationName.localeCompare(b.organizationName) || a.name.localeCompare(b.name));
  },
});

/** The service's one subscription per environment: its pending requests. */
export const listPendingByKey = query({
  args: { apiKey: v.string() },
  returns: v.array(v.object({
    _id: v.id("setupRequests"), projectId: v.id("projects"), profileKey: v.string(), folder: v.optional(v.string()), source: setupSourceValidator, cloneUrl: v.optional(v.string()),
  })),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    if (!environment) return [];
    // Offered is checked on every read, so a request that waited through a demotion never registers.
    const pending = await listSetupRequestsByStatus(ctx, environment._id, "pending");
    const allowed = await Promise.all(pending.map((request) => hasProjectAccess(ctx, environment.userId, request.projectId, ProjectPermission.CLI_THREAD)));
    return pending.filter((_, index) => allowed[index]).map((request) => ({
      _id: request._id, projectId: request.projectId, profileKey: request.profileKey, folder: request.folder, source: request.source, cloneUrl: request.cloneUrl,
    }));
  },
});

/** The service could not set the project up. Success needs no call: the profile's register deletes the request. */
export const failByKey = mutation({
  args: { apiKey: v.string(), requestId: v.id("setupRequests"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    const request = await getSetupRequestById(ctx, args.requestId);
    if (!environment || !request || request.environmentId !== environment._id || request.status !== "pending") return null;
    await patchSetupRequest(ctx, request._id, { status: "failed", error: args.error.trim().slice(0, MAX_ERROR_LENGTH) || "Setup failed" });
    return null;
  },
});

/**
 * The GitHub repository an isolated clone request names, when the project's GitHub integration links it; the
 * service clones it with a token for it alone. Spec: docs/specs/cli-user-environments.md#cloning-in-an-isolated-environment
 */
export const cloneRepositoryByKey = internalQuery({
  args: { apiKey: v.string(), requestId: v.id("setupRequests") },
  returns: v.union(v.object({ installationId: v.number(), providerRepositoryId: v.number() }), v.null()),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    const request = await getSetupRequestById(ctx, args.requestId);
    if (!environment || environment.mode !== "isolated" || !request?.cloneUrl || request.environmentId !== environment._id || request.status !== "pending") return null;
    if (!(await hasProjectAccess(ctx, environment.userId, request.projectId, ProjectPermission.CLI_THREAD))) return null;
    const repository = toCloneRepository(request.cloneUrl);
    if (!repository) return null;
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, request.projectId), repository);
    // `host` keeps a port, so `github.com:8443` is never github.com.
    if (!linked || linked.repository.host !== repository.host) return null;
    return { installationId: linked.link.github.installationId, providerRepositoryId: linked.repository.providerRepositoryId };
  },
});

/** The user environment an environment key belongs to, for the service's calls. A team one has no set-up requests. */
async function findEnvironmentByKey(ctx: QueryCtx, apiKey: string): Promise<UserEnvironment | null> {
  const key = await findValidAgentKey(ctx, apiKey);
  const environment = key ? await findEnvironmentByApiKeyId(ctx, key._id) : null;
  return environment?.scope === "user" ? environment : null;
}

async function requireOwnEnvironment(ctx: QueryCtx, userId: Id<"users">, environmentId: Id<"environments">): Promise<UserEnvironment> {
  const environment = await ensure(getEnvironmentById(ctx, environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
  if (environment.scope !== "user" || environment.userId !== userId) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  return environment;
}
