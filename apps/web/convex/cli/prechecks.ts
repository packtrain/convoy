import { v } from "convex/values";
import { DEFAULT_PRECHECK_SECONDS } from "../../lib/threads/prechecks";
import { ProjectPermission } from "../../lib/authz/permissions";
import { isCliVersionAtLeast } from "../../lib/threads/cli-version";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { finishAutomationPrecheck, validateAutomationPrecheck } from "../automations/runs";
import { getOptionalAuthenticatedAccess, normalizeApiKeyScope } from "../lib/access/auth";
import { hasProjectAccess } from "../lib/access/permissions";
import { PRECHECK_CLAIM_MS } from "../lib/prechecks";
import { finishRecurrencePrecheck, validateRecurrencePrecheck } from "../tasks/recurrences/core";
import { claimPrecheck, deletePrecheck, extendPrecheck, getPrecheck, listPendingPrechecks } from "./lib/cliPrechecksRepo";
import { getCliProfileById } from "./lib/cliProfilesRepo";
import { getSessionById, isSessionLive, listOnlineSessionsByProfile } from "./lib/cliSessionsRepo";
import { getOnDemandEnvironments, isProfileAvailable } from "./lib/environmentsRepo";
import { findValidAgentKey, isProfileOfKey } from "./lib/permissions";
import type { PrecheckResult } from "./lib/validators";

/** The longest a check waits behind other projects of its computer. */
const MAX_TURN_WAIT_MS = 24 * 60 * 60_000;

const supportsPrechecks = (session: Doc<"cliSessions">) => isCliVersionAtLeast(session.appVersion, "0.258.0");

async function access(ctx: QueryCtx, apiKey?: string) {
  if (apiKey !== undefined) {
    const key = await findValidAgentKey(ctx, apiKey);
    if (!key?.userId) return null;
    return { userId: key.userId, apiKeyScope: normalizeApiKeyScope(key), keyId: key._id, teamWorker: key.teamWorker };
  }
  const auth = await getOptionalAuthenticatedAccess(ctx);
  return auth && { ...auth.principal, keyId: undefined };
}

export const listPending = query({
  args: { profileId: v.id("cliProfiles"), apiKey: v.optional(v.string()) },
  returns: v.array(v.object({ _id: v.id("cliPrechecks") })),
  handler: async (ctx, args) => {
    const principal = await access(ctx, args.apiKey);
    if (!principal || !await isProfileOfKey(ctx, principal, args.profileId)) return [];
    const profile = await getCliProfileById(ctx, args.profileId);
    if (!profile || profile.isDeleted || profile.userId !== principal.userId ||
      !await hasProjectAccess(ctx, principal, profile.projectId, ProjectPermission.CLI_THREAD)) return [];
    const pending = await listPendingPrechecks(ctx, profile._id);
    return pending.map(({ _id }) => ({ _id }));
  },
});

async function finish(ctx: MutationCtx, op: Doc<"cliPrechecks">, result: PrecheckResult) {
  if (op.source.kind === "automation") {
    if (await finishAutomationPrecheck(ctx, op, result) === "reading") return;
  }
  else await finishRecurrencePrecheck(ctx, op, result);
  await deletePrecheck(ctx, op._id);
}

async function expireOp(ctx: MutationCtx, op: Doc<"cliPrechecks">) {
  if (op.awaitingIssue) return finish(ctx, op, { exitCode: 0, error: "The GitHub issue could not be refreshed in time" });
  if (op.sessionId) return finish(ctx, op, { error: "The CLI did not report a precheck result in time" });
  const online = await listOnlineSessionsByProfile(ctx, op.profileId);
  const incompatible = online.length > 0 && !online.some(supportsPrechecks);
  await finish(ctx, op, { error: incompatible ? "Update the CLI to run prechecks" : "No CLI claimed the precheck in time" });
}

/** An online Desktop computer runs its projects in turns, so its unclaimed check waits as a thread does. Spec: docs/specs/cli-user-environments.md#one-project-at-a-time */
async function waitsForTurn(ctx: MutationCtx, op: Doc<"cliPrechecks">): Promise<boolean> {
  if (op.sessionId || op.awaitingIssue || Date.now() - op.createdAt >= MAX_TURN_WAIT_MS) return false;
  const profile = await getCliProfileById(ctx, op.profileId);
  return isProfileAvailable(profile, false, await getOnDemandEnvironments(ctx, [profile]));
}

export const expire = internalMutation({
  args: { opId: v.id("cliPrechecks") },
  returns: v.null(),
  handler: async (ctx, { opId }) => {
    const op = await getPrecheck(ctx, opId);
    if (!op || Date.now() < op.expiresAt) return null;
    if (await waitsForTurn(ctx, op)) {
      const expiresAt = Math.min(Date.now() + PRECHECK_CLAIM_MS, op.createdAt + MAX_TURN_WAIT_MS);
      await extendPrecheck(ctx, opId, expiresAt);
      await ctx.scheduler.runAt(expiresAt, internal.cli.prechecks.expire, { opId });
    } else await expireOp(ctx, op);
    return null;
  },
});

const sessionArgs = { opId: v.id("cliPrechecks"), sessionId: v.id("cliSessions"), apiKey: v.optional(v.string()) };

async function eligible(
  ctx: MutationCtx,
  args: { opId: Id<"cliPrechecks">; sessionId: Id<"cliSessions">; apiKey?: string },
  phase: "claim" | "complete",
) {
  const principal = await access(ctx, args.apiKey);
  if (!principal) return null;
  const op = await getPrecheck(ctx, args.opId);
  if (!op || op.awaitingIssue || op.userId !== principal.userId || op.sessionId !== (phase === "claim" ? undefined : args.sessionId)) return null;
  const session = await getSessionById(ctx, args.sessionId);
  if (!session?.isOnline || session.profileId !== op.profileId || !supportsPrechecks(session) ||
    (principal.keyId && principal.keyId !== session.apiKeyId) || !await isSessionLive(ctx, session._id, Date.now())) return null;
  if (Date.now() >= op.expiresAt && !await waitsForTurn(ctx, op)) {
    await expireOp(ctx, op);
    return null;
  }
  if (!await isProfileOfKey(ctx, principal, op.profileId) || !await hasProjectAccess(ctx, principal, op.projectId, ProjectPermission.CLI_THREAD)) return null;
  const profile = await getCliProfileById(ctx, op.profileId);
  const target = profile?.paths.find((entry) => entry.id === op.pathId);
  // A worktree's repository, which the CLI compares with what is on disk now.
  const parentPath = target?.kind === "worktree" ? profile?.paths.find((entry) => entry.id === target.parentPathId)?.path : undefined;
  if (!profile || profile.isDeleted || profile.userId !== op.userId || profile.projectId !== op.projectId ||
    target?.path !== op.path || (target.kind === "worktree" && parentPath === undefined)) {
    await finish(ctx, op, { error: "Precheck target changed or is unavailable" });
    return null;
  }
  const valid = op.source.kind === "automation" ? await validateAutomationPrecheck(ctx, op) : await validateRecurrencePrecheck(ctx, op);
  if (!valid) {
    await finish(ctx, op, { error: "Precheck is no longer authorized or eligible" });
    return null;
  }
  return { op, parentPath };
}

export const claim = mutation({
  args: sessionArgs,
  returns: v.union(v.null(), v.object({ pathId: v.string(), path: v.string(), parentPath: v.optional(v.string()), script: v.string(), checkTimeoutSeconds: v.number(), env: v.record(v.string(), v.string()) })),
  handler: async (ctx, args) => {
    const found = await eligible(ctx, args, "claim");
    if (!found) return null;
    const { op, parentPath } = found;
    const checkTimeoutSeconds = op.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS;
    const expiresAt = Date.now() + checkTimeoutSeconds * 1000 + 60_000;
    await claimPrecheck(ctx, op._id, args.sessionId, expiresAt);
    await ctx.scheduler.runAt(expiresAt, internal.cli.prechecks.expire, { opId: op._id });
    return { pathId: op.pathId, path: op.path, parentPath, script: op.script, checkTimeoutSeconds, env: op.env };
  },
});

const failures = {
  bash: "Bash is unavailable",
  stopped: "Precheck stopped before it finished",
  moved: "The checkout no longer belongs to the project's repository",
};

export const complete = mutation({
  args: {
    ...sessionArgs,
    exitCode: v.optional(v.number()),
    error: v.optional(v.union(v.literal("timeout"), v.literal("bash"), v.literal("stopped"), v.literal("moved"))),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const op = (await eligible(ctx, args, "complete"))?.op;
    if (!op) return null;
    const { exitCode, error } = args;
    if (error === "timeout") {
      const seconds = op.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS;
      await finish(ctx, op, { error: `Timed out after ${seconds} second${seconds === 1 ? "" : "s"}` });
    } else if (error) await finish(ctx, op, { error: failures[error] });
    else if (exitCode !== undefined && Number.isInteger(exitCode) && exitCode >= 0 && exitCode <= 255) {
      await finish(ctx, op, { exitCode });
    } else await finish(ctx, op, { error: failures.stopped });
    return null;
  },
});
