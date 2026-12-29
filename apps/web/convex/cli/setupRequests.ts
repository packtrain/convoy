import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import { internalMutation, internalQuery, mutation, query, type QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedUser, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { authorizeProjectAccess, hasProjectAccess, requireAuthorizedProject } from "../lib/access/permissions";
import { ProjectPermission, hasProjectPermission } from "../../lib/authz/permissions";
import type { ProjectRole } from "../../lib/authz/roles";
import { environmentLoadLevelValidator, environmentModeValidator, setupRequestStatusValidator, setupSourceValidator, isConfiguredPath } from "../lib/contracts/validators";
import { ensure } from "../lib/shared/ensure";
import { getActiveOrganizationById } from "../organizations/lib/organizationsRepo";
import { getProjectById, stampProjectServiceSpaceRequest } from "../projects/lib/projectsRepo";
import { listMembershipsForUser } from "../projects/lib/membersRepo";
import { listMembershipsForUser as listOrgMembershipsForUser } from "../organizations/lib/membersRepo";
import { errors } from "./errors";
import { PROFILE_KEY_PATTERN } from "./lib/constants";
import { executionIdentityValidator, type ExecutionIdentity } from "./lib/validators";
import { getUserById } from "../users/lib/usersRepo";
import { toCloneRepository, toHttpsCloneUrl, toManagedFolderName } from "./lib/normalize";
import { findLinkedRepository } from "../integrations/github/lib/integrationRepositoriesRepo";
import { listActiveRepositoryLinksForProject } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { findValidAgentKey } from "./lib/permissions";
import { mintProjectWorkerKey } from "../lib/access/mintApiKey";
import { deleteApiKey, deleteMemberWorkerKeys, MAX_MACHINE_WORKER_KEYS } from "../apiKeys/lib/apiKeysRepo";
import { listActiveProfilesByUserAndProject, listRecentDeletedProfilesByUserAndProject } from "./lib/cliProfilesRepo";
import {
  findEnvironmentByApiKeyId,
  getEnvironmentById,
  isConnectedTeamEnvironment,
  listUsableEnvironments,
  listActiveProfilesByEnvironment,
  hasOthersRemovedProfileKey,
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
/** A managed request's key until the machine registers under the one it derives from the environment and project. */
const MANAGED_PROFILE_KEY = "desktop";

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
        // A team environment sets up on first use, with no popup (cli-team-environments.md).
        scope: v.union(v.literal("user"), v.literal("team")),
        // One confirmation, no folder or key: the machine picks them.
        managed: v.optional(v.literal(true)),
        isOnline: v.boolean(),
        loadLevel: v.optional(environmentLoadLevelValidator),
        request: v.union(requestValidator, v.null()),
      })
    ),
  }),
  handler: async (ctx, args) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    const access = user ? await authorizeProjectAccess(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD) : null;
    if (!user || !access) return { projectName: "", projectAlias: "", environments: [] };
    const { name: projectName, alias: projectAlias } = access.project;
    const environments = await listUsableEnvironments(ctx, user._id, access.project);
    if (environments.length === 0) return { projectName, projectAlias, environments: [] };
    const setUp = new Set((await listActiveProfilesByUserAndProject(ctx, user._id, args.projectId)).map((profile) => profile.environmentId));
    const requests = new Map((await listSetupRequestsByUserAndProject(ctx, user._id, args.projectId)).map((request) => [request.environmentId, request]));
    return { projectName, projectAlias, environments: environments.filter((environment) => !setUp.has(environment._id)).map((environment) => {
      const request = requests.get(environment._id);
      return {
        _id: environment._id,
        name: environment.name,
        mode: environment.mode,
        scope: environment.scope,
        ...(environment.scope === "user" && environment.managedSetup && { managed: true as const }),
        isOnline: environment.isOnline === true,
        loadLevel: environment.loadLevel,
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
    const cloneUrl = (await listActiveProfilesByUserAndProject(ctx, user._id, project._id))
      .flatMap((profile) => profile.paths).map((path) => toHttpsCloneUrl(path.gitRemoteUrl)).find((url) => url !== null) ?? undefined;
    const profileKey = await chooseProfileKey(ctx, environment, project, user._id);
    const folder = environment.managedSetup ? `${environment.desktopLocation ?? "~/Documents/Convoy"}/${toManagedFolderName(project.name)}` : `~/convoy/${profileKey}`;
    return { profileKey, ...(environment.mode !== "isolated" && { folder }), cloneUrl };
  },
});

/** Eight hex characters of the member's id: short, and stable across setups. */
async function memberSuffix(userId: Id<"users">): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userId)));
  return Array.from(digest.slice(0, 4), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The alias lowercased (a Space's with its member's suffix), else with the org slug in front, else numbered: a key or folder free on this environment and,
 * for the caller, in this project. Other members' requests count, so each member's workspace gets its own folder.
 */
async function chooseProfileKey(ctx: QueryCtx, environment: Doc<"environments">, project: Doc<"projects">, userId: Id<"users">): Promise<string> {
  const keys = await keysTakenInProject(ctx, userId, project._id, environment._id);
  const folders: string[] = [];
  for (const profile of await listActiveProfilesByEnvironment(ctx, environment._id)) {
    if (profile.profileKey) keys.add(profile.profileKey);
    folders.push(...profile.paths.filter(isConfiguredPath).map((path) => path.path));
  }
  for (const request of await listSetupRequestsByEnvironment(ctx, environment._id)) {
    // The caller's own request here is the one being replaced.
    if (request.projectId === project._id && request.userId === userId) continue;
    keys.add(request.profileKey);
    if (request.folder) folders.push(request.folder);
  }
  // A Space's key carries its member, so it is the same on every setup and never another member's folder.
  const key = environment.scope === "team" ? `${project.alias.toLowerCase()}-${await memberSuffix(userId)}` : project.alias.toLowerCase();
  // A removed Space's machine keeps its registration: that machine gets the key back, fallback included, and no other
  // machine takes it. ponytail: the member's 20 newest-created deleted profiles in the project; older ones are forgotten.
  let previous: string | undefined;
  if (environment.scope === "team") {
    const live = new Map<Id<"environments">, boolean>();
    for (const profile of await listRecentDeletedProfilesByUserAndProject(ctx, userId, project._id, 20)) {
      if (!profile.profileKey || !profile.environmentId) continue;
      if (profile.environmentId === environment._id) { previous ??= profile.profileKey; continue; }
      // Only a team machine still enrolled holds the registration; a deleted environment's is free again.
      if (!live.has(profile.environmentId)) {
        const other = await getEnvironmentById(ctx, profile.environmentId);
        live.set(profile.environmentId, other?.scope === "team" && !other.isDeleted && other.apiKeyId !== undefined);
      }
      if (live.get(profile.environmentId)) keys.add(profile.profileKey);
    }
  }
  // Isolated: every profile's folder is its key, so the key check covers it.
  const isolated = environment.mode === "isolated";
  // Profile paths are absolute and the default is `~/`-relative, so compare the tail.
  const taken = (candidate: string) => !PROFILE_KEY_PATTERN.test(candidate) || keys.has(candidate) ||
    (!isolated && folders.some((folder) => folder === `~/convoy/${candidate}` || folder.endsWith(`/convoy/${candidate}`)));
  // Another member's or project's removed Space on this machine keeps its key, even once its alias moves to another project.
  const free = async (candidate: string) => !taken(candidate) &&
    !(environment.scope === "team" && await hasOthersRemovedProfileKey(ctx, environment._id, candidate, userId, project._id));
  if (previous && await free(previous)) return previous;
  if (await free(key)) return key;
  const organization = await getActiveOrganizationById(ctx, project.organizationId);
  // Bounded: each taken key or folder blocks at most one suffix. ponytail: removed keys can block more; past the bound, the alias key.
  const candidates = [`${organization?.slug.toLowerCase()}-${key}`, ...Array.from({ length: keys.size + folders.length + 1 }, (_, index) => `${key}-${index + 2}`)];
  for (const candidate of candidates) if (await free(candidate)) return candidate;
  return key;
}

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

    const existing = await findSetupRequest(ctx, environment._id, args.projectId, user._id);
    if (existing) {
      ensure(existing.status).notEq("pending", errors.SETUP_ALREADY_PENDING);
      await patchSetupRequest(ctx, existing._id, { profileKey, folder, source, cloneUrl, status: "pending", error: undefined });
      return existing._id;
    }
    return insertSetupRequest(ctx, { environmentId: environment._id, userId: user._id, projectId: args.projectId, profileKey, folder, source, cloneUrl });
  },
});

/**
 * First use of a team environment: the caller's own empty workspace, with no popup. Concurrent first uses and Retry
 * converge on the one request per member and project. Spec: docs/specs/cli-team-environments.md
 */
export const createTeam = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects") },
  returns: v.id("setupRequests"),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const { project } = await requireAuthorizedProject(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD);
    const environment = await getEnvironmentById(ctx, args.environmentId);
    if (!isConnectedTeamEnvironment(environment, project._id)) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
    const profiles = await listActiveProfilesByUserAndProject(ctx, user._id, project._id);
    ensure(profiles.some((profile) => profile.environmentId === environment._id)).isFalse(errors.SETUP_ALREADY_DONE);
    const existing = await findSetupRequest(ctx, environment._id, project._id, user._id);
    if (existing) {
      if (existing.status === "failed") await patchSetupRequest(ctx, existing._id, { status: "pending", error: undefined, source: "clone" });
      return existing._id;
    }
    // One request per workspace to be, so the machine's pending list reads them all (CR OS-2685 round 3 #7).
    if ((await listSetupRequestsByEnvironment(ctx, environment._id)).length >= MAX_MACHINE_WORKER_KEYS) throw new ConvexError(errors.TEAM_ENVIRONMENT_FULL);
    const profileKey = await chooseProfileKey(ctx, environment, project, user._id);
    // "clone" with no URL: the project's linked repositories, read when the machine sets it up (OS-2687).
    return insertSetupRequest(ctx, { environmentId: environment._id, userId: user._id, projectId: project._id, profileKey, source: "clone" });
  },
});

/**
 * Confirm the project on a computer Convoy Desktop connected. The request names the project alone; the machine reuses
 * the folder it already has for it or makes one. Spec: docs/specs/cli-user-environments.md#managed-setup
 */
export const createManaged = mutation({
  args: { environmentId: v.id("environments"), projectId: v.id("projects") },
  returns: v.id("setupRequests"),
  handler: async (ctx, args) => {
    const user = await getAuthenticatedUser(ctx);
    const environment = await requireOwnEnvironment(ctx, user._id, args.environmentId);
    await requireAuthorizedProject(ctx, user._id, args.projectId, ProjectPermission.CLI_THREAD);
    ensure(environment.managedSetup === true).isTrue(errors.SETUP_NOT_MANAGED);
    const profiles = await listActiveProfilesByUserAndProject(ctx, user._id, args.projectId);
    ensure(profiles.some((profile) => profile.environmentId === environment._id)).isFalse(errors.SETUP_ALREADY_DONE);
    const existing = await findSetupRequest(ctx, environment._id, args.projectId, user._id);
    if (existing) {
      // Chosen in another tab: this confirmation never agreed to that folder, nor may it clear it.
      ensure(existing.source).eq("managed", errors.SETUP_CHOSE_FOLDER);
      if (existing.status === "failed") await patchSetupRequest(ctx, existing._id, { status: "pending", error: undefined });
      return existing._id;
    }
    return insertSetupRequest(ctx, { environmentId: environment._id, userId: user._id, projectId: args.projectId, profileKey: MANAGED_PROFILE_KEY, source: "managed" });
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
    // A Space's key minted for a canceled or discarded setup goes with it.
    if (request.workerKeyId) await deleteApiKey(ctx, request.workerKeyId);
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
    // A team environment's request: who its workspace runs as.
    executionIdentity: v.optional(executionIdentityValidator),
    // A managed request's folder is named after it.
    projectName: v.optional(v.string()),
  })),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    if (!environment) return [];
    // Offered is checked on every read, so a request that waited through a demotion never registers.
    const pending = await listSetupRequestsByStatus(ctx, environment._id, "pending");
    const allowed = await Promise.all(pending.map(async (request) => {
      if (environment.scope !== "user" || request.source !== "managed") return (await mayRunRequest(ctx, environment, request)) ? { request } : null;
      // One project read serves both the check and the name.
      const access = await authorizeProjectAccess(ctx, environment.userId, request.projectId, ProjectPermission.CLI_THREAD);
      return access && { request, projectName: access.project.name };
    }));
    return allowed.filter((row) => row !== null).map(({ request, projectName }) => ({
      _id: request._id, projectId: request.projectId, profileKey: request.profileKey, folder: request.folder, source: request.source, cloneUrl: request.cloneUrl,
      ...(environment.scope === "team" && { executionIdentity: identityOf(request) }),
      ...(projectName !== undefined && { projectName }),
    }));
  },
});

/**
 * The service could not set the project up, or `registered` it but its worker can't stay up: then a Space's key stays, so
 * a late start still registers. Success needs no call: the profile's register deletes the request.
 */
export const failByKey = mutation({
  args: { apiKey: v.string(), requestId: v.id("setupRequests"), error: v.string(), registered: v.optional(v.boolean()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    const request = await getSetupRequestById(ctx, args.requestId);
    if (!environment || !request || request.environmentId !== environment._id || request.status !== "pending") return null;
    const revoked = args.registered ? undefined : request.workerKeyId;
    if (revoked) await deleteApiKey(ctx, revoked);
    const error = args.error.trim().slice(0, MAX_ERROR_LENGTH) || "Setup failed";
    await patchSetupRequest(ctx, request._id, { status: "failed", error, ...(revoked && { workerKeyId: undefined }) });
    // Project runs that waited for this Space are skipped, saying why (docs/specs/automations.md#run-as-project).
    if (request.executionKind === "project") await ctx.scheduler.runAfter(0, internal.automations.runs.skipQueued, { projectId: request.projectId, error, before: Date.now() });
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
    // A team request clones the project's repositories instead (cloneTokens.mintTeamByKey).
    if (environment?.scope !== "user" || environment.mode !== "isolated" || !request?.cloneUrl || request.environmentId !== environment._id || request.status !== "pending") return null;
    if (!(await hasProjectAccess(ctx, environment.userId, request.projectId, ProjectPermission.CLI_THREAD))) return null;
    const repository = toCloneRepository(request.cloneUrl);
    if (!repository) return null;
    const linked = await findLinkedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, request.projectId), repository);
    // `host` keeps a port, so `github.com:8443` is never github.com.
    if (!linked || linked.repository.host !== repository.host) return null;
    return { installationId: linked.link.github.installationId, providerRepositoryId: linked.repository.providerRepositoryId };
  },
});

/** The project a team request clones, while the machine may still run it; its repositories come from the GitHub integration. */
export const teamCloneProjectByKey = internalQuery({
  args: { apiKey: v.string(), requestId: v.id("setupRequests") },
  returns: v.union(v.id("projects"), v.null()),
  handler: async (ctx, args) => {
    const environment = await findEnvironmentByKey(ctx, args.apiKey);
    const request = await getSetupRequestById(ctx, args.requestId);
    if (environment?.scope !== "team" || request?.environmentId !== environment._id || request.status !== "pending" ||
        !(await mayRunRequest(ctx, environment, request))) return null;
    return request.projectId;
  },
});

/**
 * A team environment's workspace: the member's own isolated UID, folder and worker key, minted from the machine key for
 * that member and project alone. A retry replaces an earlier attempt's key. Spec: docs/specs/cli-team-environments.md
 */
export const createWorkerKeyByKey = mutation({
  args: { apiKey: v.string(), requestId: v.id("setupRequests") },
  returns: v.object({
    id: v.id("apiKeys"), key: v.string(), environmentKeyId: v.id("apiKeys"),
    organizationId: v.id("organizations"), projectId: v.id("projects"), executionIdentity: executionIdentityValidator,
  }),
  handler: async (ctx, args) => {
    const key = await findValidAgentKey(ctx, args.apiKey);
    const environment = key ? await findEnvironmentByApiKeyId(ctx, key._id) : null;
    const request = await getSetupRequestById(ctx, args.requestId);
    if (!key || environment?.scope !== "team" || request?.environmentId !== environment._id || request.status !== "pending" ||
        !(await mayRunRequest(ctx, environment, request))) throw new ConvexError(errors.SETUP_REQUEST_NOT_FOUND);
    const project = await ensure(getProjectById(ctx, request.projectId)).notNull(errors.SETUP_REQUEST_NOT_FOUND);
    const kept = await deleteMemberWorkerKeys(ctx, key._id, request.userId, request.projectId);
    if (kept >= MAX_MACHINE_WORKER_KEYS) throw new ConvexError(errors.TEAM_ENVIRONMENT_FULL);
    const issued = await mintProjectWorkerKey(ctx, request.userId, { project, sourceKeyId: key._id, expiresAt: undefined });
    await patchSetupRequest(ctx, request._id, { workerKeyId: issued.id });
    // The member, or the project's service account, and project the key acts as, which the machine checks against the request (OS-2685).
    return { ...issued, environmentKeyId: key._id, organizationId: project.organizationId, projectId: project._id,
      executionIdentity: identityOf(request) };
  },
});

/**
 * The service may run this request: the owner, or on a team environment the member, can still run threads there. The
 * project's service account's needs no member: a live project and the environment connected.
 */
async function mayRunRequest(ctx: QueryCtx, environment: Doc<"environments">, request: Doc<"setupRequests">): Promise<boolean> {
  if (environment.scope === "team" && !isConnectedTeamEnvironment(environment, request.projectId)) return false;
  if (request.executionKind === "project") {
    const [account, project] = await Promise.all([getUserById(ctx, request.userId), getProjectById(ctx, request.projectId)]);
    // Only the environment the project runs on: a request left on a previous one sets up no second Space.
    return environment.scope === "team" && account?.serviceProjectId === request.projectId && project !== null && !project.isDeleted &&
      project.serviceEnvironmentId === environment._id;
  }
  return hasProjectAccess(ctx, environment.scope === "user" ? environment.userId : request.userId, request.projectId, ProjectPermission.CLI_THREAD);
}

/** Who the request's Space runs as (docs/specs/cli-team-environments.md#the-projects-service-account). */
function identityOf(request: Doc<"setupRequests">): ExecutionIdentity {
  return request.executionKind === "project"
    ? { kind: "project", projectId: request.projectId, userId: request.userId }
    : { kind: "member", userId: request.userId };
}

/**
 * The project's service account's Space on `environmentId`, asked for as a member's first use does; null once its profile
 * is there. A failed setup goes back to pending. Spec: docs/specs/cli-team-environments.md#the-projects-service-account
 */
export const requestProjectSpace = internalMutation({
  args: { projectId: v.id("projects"), environmentId: v.id("environments"), userId: v.id("users") },
  returns: v.union(v.id("setupRequests"), v.null()),
  handler: async (ctx, args) => {
    const project = await ensure(getProjectById(ctx, args.projectId)).notNull(errors.SETUP_REQUEST_NOT_FOUND);
    const environment = await getEnvironmentById(ctx, args.environmentId);
    if (!isConnectedTeamEnvironment(environment, project._id)) throw new ConvexError(errors.TEAM_ENVIRONMENT_NOT_CONNECTED);
    const profiles = await listActiveProfilesByUserAndProject(ctx, args.userId, project._id);
    if (profiles.some((profile) => profile.environmentId === environment._id)) return null;
    const existing = await findSetupRequest(ctx, environment._id, project._id, args.userId);
    if (existing) {
      if (existing.status === "failed") {
        await patchSetupRequest(ctx, existing._id, { status: "pending", error: undefined, source: "clone" });
        await stampProjectServiceSpaceRequest(ctx, project._id);
      }
      return existing._id;
    }
    if ((await listSetupRequestsByEnvironment(ctx, environment._id)).length >= MAX_MACHINE_WORKER_KEYS) throw new ConvexError(errors.TEAM_ENVIRONMENT_FULL);
    const profileKey = await chooseProfileKey(ctx, environment, project, args.userId);
    await stampProjectServiceSpaceRequest(ctx, project._id);
    return insertSetupRequest(ctx, { environmentId: environment._id, userId: args.userId, projectId: project._id, profileKey, source: "clone", executionKind: "project" });
  },
});

/** The environment an environment key belongs to, for the service's calls. */
async function findEnvironmentByKey(ctx: QueryCtx, apiKey: string): Promise<Doc<"environments"> | null> {
  const key = await findValidAgentKey(ctx, apiKey);
  return key ? findEnvironmentByApiKeyId(ctx, key._id) : null;
}

async function requireOwnEnvironment(ctx: QueryCtx, userId: Id<"users">, environmentId: Id<"environments">): Promise<UserEnvironment> {
  const environment = await ensure(getEnvironmentById(ctx, environmentId)).notDeleted(errors.ENVIRONMENT_NOT_FOUND);
  if (environment.scope !== "user" || environment.userId !== userId) throw new ConvexError(errors.ENVIRONMENT_NOT_FOUND);
  return environment;
}
