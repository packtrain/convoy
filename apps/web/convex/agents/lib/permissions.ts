import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { getOrgMembership } from "../../lib/accessRepo";
import { ensure } from "../../lib/shared/ensure";
import { getActiveOrganizationById } from "../../organizations/lib/organizationsRepo";
import { getOptionalAuthenticatedUser } from "../../lib/access/auth";
import { getAgentById } from "./agentsRepo";
import { errors } from "../errors";

type Ctx = QueryCtx | MutationCtx;

export async function requireActiveOrganization(ctx: Ctx, organizationId: Id<"organizations">) {
  return ensure(getActiveOrganizationById(ctx, organizationId)).notNull(errors.ORGANIZATION_NOT_FOUND);
}

/** Any member of an active organization reads its Agent templates. */
export async function canReadOrganizationAgents(ctx: Ctx, userId: Id<"users">, organizationId: Id<"organizations">): Promise<boolean> {
  const organization = await getActiveOrganizationById(ctx, organizationId);
  if (!organization) {
    return false;
  }

  const membership = await getOrgMembership(ctx, userId, organizationId);
  return membership !== null;
}

/** The template the signed-in member may read, or null: not signed in, deleted, or not their organization's. */
export async function getReadableAgent(ctx: Ctx, agentId: Id<"agents">): Promise<Doc<"agents"> | null> {
  const user = await getOptionalAuthenticatedUser(ctx);
  const agent = user ? await getAgentById(ctx, agentId) : null;
  if (!user || !agent || agent.isDeleted) return null;
  return (await canReadOrganizationAgents(ctx, user._id, agent.organizationId)) ? agent : null;
}
