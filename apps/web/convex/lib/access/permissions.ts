import { ConvexError } from "convex/values";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Id, Doc } from "../../_generated/dataModel";
import {
  OrgPermission,
  PERMISSION_DENIED,
  ProjectPermission,
  hasOrgPermission as roleHasOrgPermission,
  hasProjectPermission,
} from "../../../lib/authz/permissions";
import { ProjectRole, type OrgRole } from "../../../lib/authz/roles";
import {
  getOrgMembership,
  getProjectById,
  getProjectMembership,
  listProjectMembershipsForUser,
} from "../accessRepo";
import { getActiveOrganizationById } from "../../organizations/lib/organizationsRepo";
import { getAutomationById } from "../../automations/lib/automationsRepo";
import { getUserById } from "../../users/lib/usersRepo";
import { holdsDesiredGrants, holdsGrant, listAutomationGrants } from "../projectGrantsRepo";
import { getGuideByThreadId } from "../../integrations/github/lib/integrationPullRequestGuidesRepo";
import { findRepositoryLinkForProjectAndRepository } from "../../integrations/github/lib/integrationRepositoryLinksRepo";
import { getRepositoryById } from "../../integrations/github/lib/integrationRepositoriesRepo";
import { GUIDE_REPOSITORY_READ, GUIDE_SUBMIT } from "../contracts/automations";
import { ensure } from "../shared/ensure";
import type { Attribution, GitAccess } from "../contracts/attribution";

export type ProjectAccessTarget = Id<"projects"> | Doc<"projects">;

export type ApiKeyScope =
  | { kind: "unscoped" }
  | {
      kind: "organization";
      organizationId: Id<"organizations">;
      projectIds: Id<"projects">[];
    };

export function isBroadApiKeyScope(scope: ApiKeyScope | null): boolean {
  return !scope || scope.kind === "unscoped" || scope.projectIds.length === 0;
}

export type AuthenticatedAccess = {
  userId: Id<"users">;
  apiKeyScope: ApiKeyScope | null;
  /** Set for a member's worker key on a team environment: the agent bridge, or its agent with `run` (cli-team-environments.md#agent-access-to-convoy). */
  teamWorker?: TeamWorker;
  /** Set when the key's owner is a project's service account (docs/specs/cli-team-environments.md#the-projects-service-account). */
  serviceProjectId?: Id<"projects">;
};

/** A worker key a team environment's machine key minted for one member and project. */
export type TeamWorker = { apiKeyId: Id<"apiKeys">; sourceKeyId: Id<"apiKeys">; run?: AgentRun };

/** The active turn a Space's agent proved with its thread context. */
export type AgentRun = { threadId: Id<"cliThreads">; messageId: Id<"cliMessages">; attribution: Attribution; git?: GitAccess };

export type ProjectAccessPrincipal = Id<"users"> | AuthenticatedAccess;

export type AuthorizedProjectAccess = {
  project: Doc<"projects">;
  /** Null for a project's service account, which holds no membership. */
  orgMembership: Doc<"organizationMembers"> | null;
  projectMembership: Doc<"projectMembers"> | null;
  /** A project's service account: only `SERVICE_ACCOUNT_PERMISSIONS`, its grants decide the rest. */
  serviceAccount?: true;
};

/** What a project's service account's worker and agent may do in its own project; grants narrow each run further. */
const SERVICE_ACCOUNT_PERMISSIONS: ReadonlySet<ProjectPermission> = new Set([ProjectPermission.CLI_THREAD, ProjectPermission.TASK_VIEW]);

type AccessOptions = {
  convexErrorMessage?: string;
};

type ProjectAccessDenialReason = "project-not-found" | "no-org-membership" | "no-project-membership" | "permission-denied";

type ProjectAccessDecision = { ok: true; access: AuthorizedProjectAccess } | { ok: false; reason: ProjectAccessDenialReason };

/**
 * Require organization permission. Throws if the user doesn't have the permission.
 * `convexErrorMessage` replaces the internal denial error with a user-facing one.
 */
export async function requireOrgPermission(
  ctx: MutationCtx | QueryCtx,
  userId: Id<"users">,
  organizationId: Id<"organizations">,
  permission: OrgPermission,
  options?: AccessOptions
): Promise<Doc<"organizationMembers">> {
  const membership = await getOrgMembership(ctx, userId, organizationId);

  if (!membership) {
    throw new Error("Not a member of this organization");
  }

  if (!roleHasOrgPermission(membership.role as OrgRole, permission)) {
    if (options?.convexErrorMessage) {
      throw new ConvexError(options.convexErrorMessage);
    }
    throw new Error(`${PERMISSION_DENIED}: ${permission}`);
  }

  return membership;
}

async function getProjectFromTarget(ctx: MutationCtx | QueryCtx, projectOrId: ProjectAccessTarget): Promise<Doc<"projects"> | null> {
  if (typeof projectOrId === "string") {
    return getProjectById(ctx, projectOrId);
  }

  return projectOrId;
}

/**
 * The user a principal resolves to. Exported for the few callers that need both
 * halves of a principal — the user id for an ownership comparison, and the whole
 * principal for the project check — without hand-destructuring the union at each
 * site (`cli/lib/permissions.getViewableThread`).
 */
export function getPrincipalUserId(principal: ProjectAccessPrincipal): Id<"users"> {
  return typeof principal === "string" ? principal : principal.userId;
}

function getPrincipalApiKeyScope(principal: ProjectAccessPrincipal): ApiKeyScope | null {
  return typeof principal === "string" ? null : principal.apiKeyScope;
}

export function apiKeyScopeAllowsProject(scope: ApiKeyScope | null, project: Doc<"projects">): boolean {
  if (!scope || scope.kind === "unscoped") {
    return true;
  }

  if (project.organizationId !== scope.organizationId) {
    return false;
  }

  if (scope.projectIds.length === 0) {
    return true;
  }

  return scope.projectIds.includes(project._id);
}

export function apiKeyScopeAllowsOrganization(scope: ApiKeyScope | null, organizationId: Id<"organizations">): boolean {
  if (!scope || scope.kind === "unscoped") {
    return true;
  }

  return scope.organizationId === organizationId;
}

/** How a domain of organization-wide records names its access failures. */
export type OrganizationRecordAccess = {
  managePermission: OrgPermission;
  errors: {
    organizationNotFound: string;
    organizationForbidden: string;
    projectScopedKey: string;
    membershipRequired: string;
  };
};

/**
 * Organization scope for a principal that may be an API key: `requireOrgPermission`
 * and `getOrgMembership` take a user ID only, so the key's organization scope has to
 * be checked here — otherwise a key scoped to one organization could reach another
 * organization's records through its owner's memberships.
 */
async function requireOrganizationScope(
  ctx: MutationCtx | QueryCtx,
  principal: AuthenticatedAccess,
  organizationId: Id<"organizations">,
  access: OrganizationRecordAccess
): Promise<void> {
  await ensure(getActiveOrganizationById(ctx, organizationId)).notNull(access.errors.organizationNotFound);

  const scope = principal.apiKeyScope;
  ensure(apiKeyScopeAllowsOrganization(scope, organizationId)).isTrue(access.errors.organizationForbidden);
  // A key narrowed to projects must not reach organization-wide records: they
  // surface in every project of the organization, so a key that can only reach
  // project A must not read or write them.
  ensure(isBroadApiKeyScope(scope)).isTrue(access.errors.projectScopedKey);
}

/** Read access to an organization's records, honouring API-key scope. */
export async function requireOrganizationMember(
  ctx: MutationCtx | QueryCtx,
  principal: AuthenticatedAccess,
  organizationId: Id<"organizations">,
  access: OrganizationRecordAccess
): Promise<void> {
  await requireOrganizationScope(ctx, principal, organizationId, access);
  await ensure(getOrgMembership(ctx, principal.userId, organizationId)).notNull(access.errors.membershipRequired);
}

/** Manage access to an organization's records, honouring API-key scope. */
export async function requireOrganizationManage(
  ctx: MutationCtx | QueryCtx,
  principal: AuthenticatedAccess,
  organizationId: Id<"organizations">,
  access: OrganizationRecordAccess
): Promise<void> {
  await requireOrganizationScope(ctx, principal, organizationId, access);
  await requireOrgPermission(ctx, principal.userId, organizationId, access.managePermission);
}

async function getProjectAccessDecision(
  ctx: MutationCtx | QueryCtx,
  principal: ProjectAccessPrincipal,
  projectOrId: ProjectAccessTarget,
  permission: ProjectPermission
): Promise<ProjectAccessDecision> {
  const project = await getProjectFromTarget(ctx, projectOrId);
  if (!project || project.isDeleted) {
    return { ok: false, reason: "project-not-found" };
  }

  if (!apiKeyScopeAllowsProject(getPrincipalApiKeyScope(principal), project)) {
    return { ok: false, reason: "permission-denied" };
  }

  // A service account's keys reach its own project alone (docs/specs/cli-team-environments.md#the-projects-service-account).
  const serviceProjectId = typeof principal !== "string" ? principal.serviceProjectId : undefined;
  if (serviceProjectId !== undefined) {
    if (serviceProjectId !== project._id || !SERVICE_ACCOUNT_PERMISSIONS.has(permission)) return { ok: false, reason: "permission-denied" };
    return { ok: true, access: { project, orgMembership: null, projectMembership: null, serviceAccount: true } };
  }

  const userId = getPrincipalUserId(principal);
  const orgMembership = await getOrgMembership(ctx, userId, project.organizationId);
  if (!orgMembership) {
    return { ok: false, reason: "no-org-membership" };
  }

  const membership = await getProjectMembership(ctx, userId, project._id);
  const projectMembership = membership && { ...membership, role: capAgentRole(principal, membership.role as ProjectRole) };
  const access = { project, orgMembership, projectMembership };

  if (hasAuthorizedProjectPermission(access, permission)) {
    return { ok: true, access };
  }

  if (!projectMembership) {
    return { ok: false, reason: "no-project-membership" };
  }

  return { ok: false, reason: "permission-denied" };
}

/** A Space's worker and agent act at most as a project member, whatever the starter's role (cli-team-environments.md#agent-access-to-convoy). */
export function capAgentRole(principal: ProjectAccessPrincipal, role: ProjectRole): ProjectRole {
  return typeof principal !== "string" && principal.teamWorker && role === ProjectRole.PROJECT_ADMIN ? ProjectRole.MEMBER : role;
}

function projectAccessErrorMessage(reason: ProjectAccessDenialReason, permission: ProjectPermission): string {
  switch (reason) {
    case "project-not-found":
      return "Workspace not found";
    case "no-org-membership":
      return "Not a member of this organization";
    case "no-project-membership":
      return "Not a member of this workspace";
    case "permission-denied":
      return `${PERMISSION_DENIED}: ${permission}`;
  }
}

/**
 * Check if user has organization permission. Returns boolean (doesn't throw).
 * Use this in queries where the caller only needs predicate behavior.
 */
export async function hasOrgPermission(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  organizationId: Id<"organizations">,
  permission: OrgPermission
): Promise<boolean> {
  const membership = await getOrgMembership(ctx, userId, organizationId);
  if (!membership) {
    return false;
  }
  return roleHasOrgPermission(membership.role as OrgRole, permission);
}

/**
 * Check if user has project permission. Returns boolean (doesn't throw).
 * Use this in queries where the caller only needs predicate behavior.
 */
export async function hasProjectAccess(
  ctx: QueryCtx | MutationCtx,
  principal: ProjectAccessPrincipal,
  projectOrId: ProjectAccessTarget,
  permission: ProjectPermission
): Promise<boolean> {
  const decision = await getProjectAccessDecision(ctx, principal, projectOrId, permission);
  return decision.ok;
}

/**
 * Batch-resolve which of the given projects the principal can access with
 * `permission`. Missing, deleted, and denied projects are dropped (fail-soft).
 * Use for cross-project feeds that join items to their project.
 */
export async function getAccessibleProjectsById(
  ctx: QueryCtx | MutationCtx,
  principal: ProjectAccessPrincipal,
  projectIds: Id<"projects">[],
  permission: ProjectPermission
): Promise<Map<Id<"projects">, Doc<"projects">>> {
  const projects = await Promise.all(projectIds.map((projectId) => getProjectById(ctx, projectId)));
  const accessible = await Promise.all(
    projects.map(async (project) =>
      project && !project.isDeleted && (await hasProjectAccess(ctx, principal, project, permission))
        ? project
        : null
    )
  );
  return new Map(accessible.filter((project) => project !== null).map((project) => [project._id, project]));
}

/**
 * Check another permission from an existing authorized project access result.
 * This avoids re-reading project and membership documents for repeated checks.
 */
export function hasAuthorizedProjectPermission(access: AuthorizedProjectAccess, permission: ProjectPermission): boolean {
  if (access.serviceAccount) return SERVICE_ACCOUNT_PERMISSIONS.has(permission);
  if (!access.projectMembership) {
    return false;
  }

  return hasProjectPermission(access.projectMembership.role as ProjectRole, permission);
}

/**
 * Get an authorized project access result. Returns null if denied.
 * A `projectMembers` row is the sole grant — org role never substitutes for it
 * (OS-1536). Use this in queries where you want conditional behavior instead of
 * throwing, or when the caller needs the authorized project document.
 */
export async function authorizeProjectAccess(
  ctx: QueryCtx | MutationCtx,
  principal: ProjectAccessPrincipal,
  projectOrId: ProjectAccessTarget,
  permission: ProjectPermission
): Promise<AuthorizedProjectAccess | null> {
  const decision = await getProjectAccessDecision(ctx, principal, projectOrId, permission);
  return decision.ok ? decision.access : null;
}

/**
 * Require an authorized project access result. Throws if the user doesn't have
 * the permission. Use this in mutations where project-level authorization is
 * required, or when the caller needs the authorized project document.
 */
export async function requireAuthorizedProject(
  ctx: MutationCtx | QueryCtx,
  principal: ProjectAccessPrincipal,
  projectOrId: ProjectAccessTarget,
  permission: ProjectPermission,
  options?: AccessOptions
): Promise<AuthorizedProjectAccess> {
  const decision = await getProjectAccessDecision(ctx, principal, projectOrId, permission);

  if (decision.ok) {
    return decision.access;
  }

  if (options?.convexErrorMessage) {
    throw new ConvexError(options.convexErrorMessage);
  }

  const message = projectAccessErrorMessage(decision.reason, permission);
  // ConvexError survives production redaction, so the web UI can recognize it.
  if (decision.reason === "permission-denied") {
    throw new ConvexError(message);
  }
  throw new Error(message);
}

/**
 * Efficiently filter a list of projects by user access.
 * Use this when you already have org membership and a list of projects.
 * Much more efficient than authorizing each project separately.
 *
 * `orgMembership` is the caller's proof of org membership, already fetched; it
 * confers no project access of its own (OS-1536).
 *
 * @param ctx - Query or mutation context
 * @param userId - User to check access for
 * @param orgMembership - User's org membership (already fetched)
 * @param projects - List of projects to filter
 * @param permission - Permission to check
 * @returns Projects the user has access to, each with the caller's `myRole`
 */
export async function filterProjectsByAccess<T extends { _id: Id<"projects"> }>(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  orgMembership: Doc<"organizationMembers">,
  projects: T[],
  permission: ProjectPermission
): Promise<Array<T & { myRole: ProjectRole }>> {
  // One query for every membership the user holds
  const userProjectMemberships = await listProjectMembershipsForUser(
    ctx,
    userId
  );

  // Build a map of projectId -> role for quick lookup
  const projectRoleMap = new Map<string, ProjectRole>();
  for (const membership of userProjectMemberships) {
    projectRoleMap.set(membership.projectId, membership.role as ProjectRole);
  }

  // Filter projects to only those with access
  return projects.flatMap((project) => {
    const myRole = projectRoleMap.get(project._id);
    return myRole && hasProjectPermission(myRole, permission) ? [{ ...project, myRole }] : [];
  });
}

/** What a project run asks for (docs/specs/automations.md#run-as-project): to run at all, a repository's token, or its Guide's submit. */
export type ProjectRunNeed = { kind: "run" } | { kind: "repository_read"; owner: string; name: string } | { kind: "guide_submit" };

export const PROJECT_RUN_REVOKED = "This automation's permissions were revoked";

/**
 * The one check for a project run's thread: its Automation is live, unpaused and Run as Project, holds the grant the need
 * asks for, and the resource is the run's own. Null when allowed, else why not.
 */
export async function checkProjectRunGrant(ctx: QueryCtx | MutationCtx, thread: Doc<"cliThreads">, need: ProjectRunNeed): Promise<string | null> {
  const automation = thread.automationId ? await getAutomationById(ctx, thread.automationId) : null;
  if (!automation || automation.projectId !== thread.projectId || automation.runAs !== "project") return PROJECT_RUN_REVOKED;
  const rows = await listAutomationGrants(ctx, automation._id);
  if (!holdsDesiredGrants(automation, rows)) return PROJECT_RUN_REVOKED;
  // The run's own Guide, in a repository the project still links: an unlinked one revokes the run.
  const guide = thread.pullRequestGuide ? await getGuideByThreadId(ctx, thread._id) : null;
  const link = guide ? await findRepositoryLinkForProjectAndRepository(ctx, thread.projectId, guide.repositoryId) : null;
  if (!guide || link?.status !== "active") return PROJECT_RUN_REVOKED;
  switch (need.kind) {
    case "run":
      return null;
    case "repository_read": {
      // Only the pull request's own repository, by its stable id, whatever else the project links.
      const repository = await getRepositoryById(ctx, guide.repositoryId);
      const same = repository?.owner.toLowerCase() === need.owner.toLowerCase() && repository.name.toLowerCase() === need.name.toLowerCase();
      return holdsGrant(rows, GUIDE_REPOSITORY_READ) && same ? null : PROJECT_RUN_REVOKED;
    }
    case "guide_submit":
      return holdsGrant(rows, GUIDE_SUBMIT) ? null : PROJECT_RUN_REVOKED;
  }
}

/** The repository a project run's token is for: its Guide's, by id. */
export async function projectRunRepositoryId(ctx: QueryCtx | MutationCtx, thread: Doc<"cliThreads">): Promise<Id<"integrationRepositories"> | null> {
  return (await getGuideByThreadId(ctx, thread._id))?.repositoryId ?? null;
}

/** A thread the project's service account owns: its runs check their grants (docs/specs/automations.md#run-as-project). */
export async function isProjectRunThread(ctx: QueryCtx | MutationCtx, thread: Doc<"cliThreads">): Promise<boolean> {
  // Only an Automation starts one: other threads cost no read.
  if (thread.automationId === undefined) return false;
  return (await getUserById(ctx, thread.userId))?.serviceProjectId === thread.projectId;
}

export async function requireProjectRunGrant(ctx: QueryCtx | MutationCtx, thread: Doc<"cliThreads">, need: ProjectRunNeed): Promise<void> {
  const problem = await checkProjectRunGrant(ctx, thread, need);
  if (problem) throw new ConvexError(problem);
}
