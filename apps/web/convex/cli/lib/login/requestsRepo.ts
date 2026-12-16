import type { MutationCtx, QueryCtx } from "../../../_generated/server";
import type { Doc, Id } from "../../../_generated/dataModel";
import type { CliLoginRequestStatus } from "../../../lib/contracts/validators";

type Ctx = QueryCtx | MutationCtx;

export async function findLoginRequestByChallengeId(ctx: Ctx, challengeId: string): Promise<Doc<"cliLoginRequests"> | null> {
  return ctx.db
    .query("cliLoginRequests")
    .withIndex("by_challengeId", (q) => q.eq("challengeId", challengeId))
    .unique();
}

export async function findLoginRequestByUserCode(ctx: Ctx, userCode: string): Promise<Doc<"cliLoginRequests"> | null> {
  return ctx.db
    .query("cliLoginRequests")
    .withIndex("by_userCode", (q) => q.eq("userCode", userCode))
    .unique();
}

export async function insertLoginRequest(
  ctx: MutationCtx,
  props: {
    challengeId: string;
    userCode: string;
    verifierHash: string;
    hostname?: string;
    expiresAt: number;
    purpose?: "environment";
    mode?: Doc<"cliLoginRequests">["mode"];
    environmentId?: string;
  }
): Promise<Id<"cliLoginRequests">> {
  return ctx.db.insert("cliLoginRequests", {
    ...props,
    status: "pending" satisfies CliLoginRequestStatus,
    createdAt: Date.now(),
  });
}

/** A team environment's enrollment request: approved by the admin's form, bound to the environment. */
export async function insertTeamEnrollmentRequest(
  ctx: MutationCtx,
  props: { challengeId: string; verifierHash: string; expiresAt: number; environmentId: Id<"environments">; approvedByUserId: Id<"users"> }
): Promise<Id<"cliLoginRequests">> {
  return ctx.db.insert("cliLoginRequests", {
    ...props,
    purpose: "team-environment",
    status: "approved" satisfies CliLoginRequestStatus,
    createdAt: Date.now(),
  });
}

/** Bounded snapshot of unexpired browser requests; team tokens and rows awaiting the janitor don't count. */
export async function takeLiveLoginRequests(ctx: Ctx, limit: number, now: number): Promise<Doc<"cliLoginRequests">[]> {
  const live = (purpose: "environment" | undefined, budget: number) => ctx.db
    .query("cliLoginRequests")
    .withIndex("by_purpose_and_expiresAt", (q) => q.eq("purpose", purpose).gt("expiresAt", now))
    .take(budget);
  const logins = await live(undefined, limit);
  return [...logins, ...(await live("environment", limit - logins.length))];
}

/** A team environment's outstanding tokens; at most one in normal use. */
export async function listTeamEnrollmentRequests(ctx: Ctx, environmentId: Id<"environments">): Promise<Doc<"cliLoginRequests">[]> {
  return ctx.db
    .query("cliLoginRequests")
    .withIndex("by_purpose_and_environmentId", (q) => q.eq("purpose", "team-environment").eq("environmentId", environmentId))
    .take(16);
}

export async function updateLoginRequest(
  ctx: MutationCtx,
  requestId: Id<"cliLoginRequests">,
  patch: { status: CliLoginRequestStatus; approvedByUserId?: Id<"users"> }
): Promise<void> {
  await ctx.db.patch("cliLoginRequests", requestId, patch);
}

/** Delete if present (janitor + successful poll both call this). */
export async function deleteLoginRequestIfExists(ctx: MutationCtx, requestId: Id<"cliLoginRequests">): Promise<void> {
  const request = await ctx.db.get("cliLoginRequests", requestId);
  if (request) {
    await ctx.db.delete("cliLoginRequests", requestId);
  }
}
