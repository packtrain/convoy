import { ConvexError } from "convex/values";
import type { Id } from "../../../_generated/dataModel";
import type { MutationCtx } from "../../../_generated/server";
import { ensure } from "../../../lib/shared/ensure";
import { parseAttachedIssue, parseAttachedPullRequest, type AttachedIssue, type AttachedPullRequest } from "../../../lib/contracts/github";
import { errors } from "../../errors";
import { getCliProfileById } from "../cliProfilesRepo";
import { getOnDemandEnvironments, isProfileAvailable } from "../environmentsRepo";
import { getOnlineSessionForProfile } from "../cliSessionsRepo";
import type { CliRuntimeSlug } from "../runtimes/contracts";
import { isHiddenRuntimeCommand } from "../runtimes/registry";

/** A current quota lookup cannot be answered by an offline runner. */
export async function requireRuntimeCommandRunner(
  ctx: MutationCtx,
  args: { profileId: Id<"cliProfiles">; cliType?: CliRuntimeSlug; content: string; runtimeCommand?: boolean },
): Promise<void> {
  // The composer never offers these; MCP and API callers could still send one raw.
  if (args.runtimeCommand && args.cliType && isHiddenRuntimeCommand(args.cliType, args.content)) throw new ConvexError(errors.RUNTIME_COMMAND_HIDDEN);
  if (!args.runtimeCommand || (args.cliType !== "codex" && args.cliType !== "claude-code") || !/^\/usage(?:\s|$)/.test(args.content)) return;
  if (await getOnlineSessionForProfile(ctx, args.profileId)) return;
  const profile = await getCliProfileById(ctx, args.profileId);
  ensure(isProfileAvailable(profile, false, await getOnDemandEnvironments(ctx, [profile]))).isTrue(errors.USAGE_RUNNER_OFFLINE);
}

/** The PR a create, send, or attach names, parsed; unset stays unset. */
export function requireAttachedPullRequest(url: string | undefined): AttachedPullRequest | undefined {
  if (url === undefined) return undefined;
  const pullRequest = parseAttachedPullRequest(url);
  if (!pullRequest) throw new ConvexError(errors.PULL_REQUEST_URL_INVALID);
  return pullRequest;
}

/** The Issue a create, send, or attach names, parsed; unset stays unset. */
export function requireAttachedIssue(url: string | undefined): AttachedIssue | undefined {
  if (url === undefined) return undefined;
  const issue = parseAttachedIssue(url);
  if (!issue) throw new ConvexError(errors.ISSUE_URL_INVALID);
  return issue;
}
