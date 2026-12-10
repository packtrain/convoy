import type { LinkedPullRequest } from "@/convex/lib/contracts/github";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { PullRequestStateIcon } from "../pull-request-state-icon";

// An issue's linked PRs (docs/specs/github-issues.md#linked-pull-requests): the row shows one, the reader lists them.

/** Newest first. */
export function newestLinkedPullRequests(linked: LinkedPullRequest[] | undefined): LinkedPullRequest[] {
  return [...(linked ?? [])].sort((a, b) => b.number - a.number);
}

/** The row's PR: the newest open or draft one, else the newest. */
export function rowLinkedPullRequest(linked: LinkedPullRequest[] | undefined): LinkedPullRequest | undefined {
  const newest = newestLinkedPullRequests(linked);
  return newest.find((pr) => pr.state === "open") ?? newest[0];
}

/** A linked PR's state icon and number, and its title with `withTitle`; opens the PR reader. */
export function LinkedPullRequestLink({
  organizationSlug,
  projectAlias,
  repositoryId,
  pullRequest,
  withTitle = false,
  className,
}: {
  organizationSlug: string;
  projectAlias: string;
  repositoryId: string;
  pullRequest: LinkedPullRequest;
  withTitle?: boolean;
  className?: string;
}) {
  return (
    <AppLink
      href={appRoute.projectPullRequest(organizationSlug, projectAlias, repositoryId, pullRequest.number)}
      title={`#${pullRequest.number} ${pullRequest.title}`}
      className={cn("flex min-w-0 items-center gap-1", className)}
    >
      <PullRequestStateIcon pr={pullRequest} className="size-3.5" />
      <span className="shrink-0 font-mono text-xs">#{pullRequest.number}</span>
      {withTitle ? <span className="min-w-0 truncate">{pullRequest.title}</span> : null}
    </AppLink>
  );
}
