import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { OrgPermission, ProjectPermission } from "../../../lib/authz/permissions";
import { getAuthenticatedAccess, getAuthenticatedUser } from "../../lib/access/auth";
import { requireAuthorizedProject, requireOrganizationManage } from "../../lib/access/permissions";
import { ensure } from "../../lib/shared/ensure";
import { errors } from "../errors";

export async function authorize(ctx: QueryCtx, args: { projectId: Id<"projects">; apiKey?: string }, admin = false) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const permission = admin ? ProjectPermission.PROJECT_UPDATE : ProjectPermission.PROJECT_VIEW;
  const { project } = await requireAuthorizedProject(ctx, principal, args.projectId, permission);
  return { ...principal, project };
}

/** Asking for a change, and running an approved one, starts work as a thread does. A viewer can only read. */
export async function authorizeChange(ctx: QueryCtx, args: { projectId: Id<"projects">; apiKey?: string }) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const { project } = await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.CLI_THREAD);
  return { ...principal, project };
}

/** For what only a person may allow. It refuses an API key: the CLI and MCP act with the user's own access, so an agent could allow itself. */
export function requirePerson(ctx: QueryCtx, { apiKey }: { apiKey?: string } = {}) {
  ensure(apiKey === undefined).isTrue(errors.person);
  return getAuthenticatedUser(ctx);
}

export async function authorizeGateways(ctx: QueryCtx, args: { organizationId: Id<"organizations">; apiKey?: string }) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  await requireOrganizationManage(ctx, principal, args.organizationId, {
    managePermission: OrgPermission.GATEWAYS_MANAGE,
    errors: {
      organizationNotFound: errors.organization,
      organizationForbidden: errors.organization,
      projectScopedKey: errors.gatewayScope,
      membershipRequired: errors.gatewayRole,
    },
  });
  return principal;
}

/** For the read-only overview of every project's connections. One answer to every refusal, so it doesn't tell if an organization exists. */
export async function authorizeOverview(ctx: QueryCtx, args: { organizationId: Id<"organizations">; apiKey?: string }) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const { overview } = errors;
  await requireOrganizationManage(ctx, principal, args.organizationId, {
    managePermission: OrgPermission.PROJECTS_MANAGE_ALL,
    errors: { organizationNotFound: overview, organizationForbidden: overview, projectScopedKey: overview, membershipRequired: overview },
  }).catch(() => {
    throw new ConvexError(overview);
  });
}
