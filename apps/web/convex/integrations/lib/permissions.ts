import { ConvexError } from "convex/values";
import type { Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { OrgPermission, ProjectPermission } from "../../../lib/authz/permissions";
import { getAuthenticatedAccess } from "../../lib/access/auth";
import { requireAuthorizedProject, requireOrganizationManage } from "../../lib/access/permissions";
import { errors } from "../errors";

export async function authorize(ctx: QueryCtx, args: { projectId: Id<"projects">; apiKey?: string }, admin = false) {
  const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
  const permission = admin ? ProjectPermission.PROJECT_UPDATE : ProjectPermission.PROJECT_VIEW;
  const { project } = await requireAuthorizedProject(ctx, principal, args.projectId, permission);
  return { ...principal, project };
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
