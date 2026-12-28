import type { Doc, Id } from "../../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import { ProjectPermission } from "../../../../lib/authz/permissions";
import { getOptionalAuthenticatedAccess, type AccessOptions } from "../../../lib/access/auth";
import { authorizeProjectAccess, type AgentRun, type AuthorizedProjectAccess } from "../../../lib/access/permissions";
import type { GitAccess } from "../../../lib/contracts/attribution";
import { WORKTREE_SETUP_CONTEXT_MIN_CLI_VERSION } from "../../../../lib/worktrees/cli-version";
import { errors } from "../errors";
import { findLinkedAccount } from "./integrationLinkedAccountsRepo";
import { getRepositoryById, normalizeRepositoryId } from "./integrationRepositoriesRepo";
import { findRepositoryLinkForProjectAndRepository, listActiveRepositoryLinksForProject } from "./integrationRepositoryLinksRepo";

type Ctx = QueryCtx | MutationCtx;

/**
 * The caller's project access with `permission`, or null. Project membership
 * is the only grant: an organization role alone never reads integration data.
 */
export async function authorizeIntegrationProject(
  ctx: Ctx,
  projectId: Id<"projects">,
  permission: ProjectPermission,
  apiKey?: string,
  options?: AccessOptions
): Promise<(AuthorizedProjectAccess & { userId: Id<"users"> }) | null> {
  const auth = await getOptionalAuthenticatedAccess(ctx, apiKey, options);
  if (!auth) {
    return null;
  }
  const access = await authorizeProjectAccess(ctx, auth.principal, projectId, permission);
  return access ? { ...access, userId: auth.user._id } : null;
}

/** The caller's Linked GitHub account in the project's organization, for the You and Involves filters; null without one or without access. */
export async function getViewerGithubAccount(ctx: Ctx, projectId: Id<"projects">): Promise<{ userId: number; login: string } | null> {
  const access = await authorizeIntegrationProject(ctx, projectId, ProjectPermission.PROJECT_VIEW);
  const account = access ? await findLinkedAccount(ctx, access.project.organizationId, access.userId) : null;
  return account ? { userId: account.github.userId, login: account.github.login } : null;
}

/** The project's active links when the caller may view the project, else null. */
export async function getReadableRepositoryLinks(ctx: Ctx, projectId: Id<"projects">): Promise<Doc<"integrationRepositoryLinks">[] | null> {
  const access = await authorizeIntegrationProject(ctx, projectId, ProjectPermission.PROJECT_VIEW);
  return access ? listActiveRepositoryLinksForProject(ctx, projectId) : null;
}

/** The project's readable links and their repositories, or the one `repositoryId` names. */
export async function getReadableRepositories(ctx: Ctx, projectId: Id<"projects">, repositoryId: string | undefined) {
  const links = (await getReadableRepositoryLinks(ctx, projectId)) ?? [];
  const scoped = [];
  for (const link of links) {
    if (repositoryId !== undefined && link.repositoryId !== repositoryId) continue;
    const repository = await getRepositoryById(ctx, link.repositoryId);
    if (repository) scoped.push({ link, repository });
  }
  return scoped;
}

/**
 * The project's active link to `repositoryId` when the caller may view the
 * project. A stored repository or PR never authorizes on its own.
 */
export async function getReadableRepositoryLink(
  ctx: Ctx,
  projectId: Id<"projects">,
  /** From a URL, so any string; only the project's own link to it matches. */
  repositoryId: string,
  apiKey?: string
): Promise<Doc<"integrationRepositoryLinks"> | null> {
  return (await getReadableRepositoryAccess(ctx, projectId, repositoryId, apiKey))?.link ?? null;
}

/** `getReadableRepositoryLink` with the caller's project access, for reads that also decide what the caller may change. */
export async function getReadableRepositoryAccess(
  ctx: Ctx,
  projectId: Id<"projects">,
  repositoryId: string,
  apiKey?: string
): Promise<{ access: AuthorizedProjectAccess & { userId: Id<"users"> }; link: Doc<"integrationRepositoryLinks"> } | null> {
  const access = await authorizeIntegrationProject(ctx, projectId, ProjectPermission.PROJECT_VIEW, apiKey);
  const id = access ? normalizeRepositoryId(ctx, repositoryId) : null;
  const link = id ? await findRepositoryLinkForProjectAndRepository(ctx, projectId, id) : null;
  return access && link?.status === "active" ? { access, link } : null;
}

const READ_ONLY_GIT: Record<Exclude<GitAccess, "write">, string> = {
  setup: errors.PUSH_WORKTREE_SETUP,
  outdatedCli: errors.pushNeedsCliUpdate(WORKTREE_SETUP_CONTEXT_MIN_CLI_VERSION),
};

/**
 * Why a Space's run may not write to GitHub, or null: a member's run whose context grants write, never a setup script
 * or project run. Gates pushes and `create-pr` alike.
 */
export function pushRefusal(run: AgentRun, projectRun: boolean): string | null {
  if (projectRun) return errors.PUSH_PROJECT_RUN;
  // Signed before pushing existed, and still live after a deploy.
  if (!run.git) return errors.PUSH_RUN_PREDATES;
  return run.git === "write" ? null : READ_ONLY_GIT[run.git];
}
