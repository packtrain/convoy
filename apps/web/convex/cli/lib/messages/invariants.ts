import { ConvexError } from "convex/values";
import type { Id } from "../../../_generated/dataModel";
import type { MutationCtx } from "../../../_generated/server";
import { ensure } from "../../../lib/shared/ensure";
import { parseAttachedIssue, parseAttachedPullRequest, type AttachedIssue, type AttachedPullRequest } from "../../../lib/contracts/github";
import { errors } from "../../errors";
import { getCliProfileById } from "../cliProfilesRepo";
import { getOnDemandEnvironments, onDemandVersion } from "../environmentsRepo";
import { ANTIGRAVITY_USAGE_MIN_CLI_VERSION, isCliVersionAtLeast } from "../../../../lib/threads/cli-version";
import { getOnlineSessionForProfile } from "../cliSessionsRepo";
import type { CliRuntimeSlug } from "../runtimes/contracts";
import { isHiddenRuntimeCommand } from "../runtimes/registry";

/** Runtimes whose runner answers `/usage` with an account quota report. */
const ACCOUNT_USAGE_RUNTIMES: ReadonlySet<CliRuntimeSlug | undefined> = new Set(["codex", "claude-code", "antigravity"]);

/** A current quota lookup cannot be answered by an offline runner. */
export async function requireRuntimeCommandRunner(
  ctx: MutationCtx,
  args: { profileId: Id<"cliProfiles">; cliType?: CliRuntimeSlug; content: string; runtimeCommand?: boolean },
): Promise<void> {
  // The composer never offers these; MCP and API callers could still send one raw.
  if (args.runtimeCommand && args.cliType && isHiddenRuntimeCommand(args.cliType, args.content)) throw new ConvexError(errors.RUNTIME_COMMAND_HIDDEN);
  if (!args.runtimeCommand || !ACCOUNT_USAGE_RUNTIMES.has(args.cliType) || !/^\/usage(?:\s|$)/.test(args.content)) return;
  const session = await getOnlineSessionForProfile(ctx, args.profileId);
  let appVersion = session?.appVersion;
  if (!session) {
    const profile = await getCliProfileById(ctx, args.profileId);
    appVersion = onDemandVersion(profile, await getOnDemandEnvironments(ctx, [profile]));
    ensure(appVersion !== undefined).isTrue(errors.USAGE_RUNNER_OFFLINE);
  }
  ensure(args.cliType === "antigravity" && !isCliVersionAtLeast(appVersion, ANTIGRAVITY_USAGE_MIN_CLI_VERSION)).isFalse(errors.USAGE_CLI_OUTDATED);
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
