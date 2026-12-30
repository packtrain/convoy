"use client";

import type { ReactElement } from "react";
import { useQuery } from "convex/react";
import { GitPullRequest } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { attachedPullRequestName, attachedPullRequestUrl, type AttachedPullRequest } from "@/convex/lib/contracts/github";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { getThreadPullRequestPresentation } from "@/lib/threads/pull-request";
import { PullRequestLink } from "./pull-request-link";
import { displayState } from "./pull-request-state-icon";

type PullRequestName = Pick<AttachedPullRequest, "owner" | "name" | "number">;

/** Hover card with a PR's stored state, title, author and age; reads only while open (docs/specs/github-integration.md#composer-references). */
export function PullRequestHoverCard({
  pullRequest,
  projectId,
  children,
}: {
  pullRequest: PullRequestName;
  projectId?: Id<"projects">;
  children: ReactElement;
}) {
  if (!projectId) return children;
  return (
    <HoverCard openDelay={250} closeDelay={100}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent side="top" align="start" collisionPadding={12} className="pointer-events-auto z-[110] w-80 max-w-[calc(100vw-24px)] p-3" onMouseDown={(event) => event.preventDefault()}>
        <CardBody pullRequest={pullRequest} projectId={projectId} />
      </HoverCardContent>
    </HoverCard>
  );
}

function CardBody({ pullRequest, projectId }: { pullRequest: PullRequestName; projectId: Id<"projects"> }) {
  const { owner, name, number } = pullRequest;
  const pr = useQuery(api.integrations.github.pullRequests.getAttached, { projectId, owner, name, number });
  const heading = (
    <span className="truncate text-xs text-muted-foreground">
      {owner}/{name} #{number}
    </span>
  );
  if (pr === undefined) {
    return (
      <div className="flex flex-col gap-1.5" role="status" aria-label="Loading pull request">
        {heading}
        <Skeleton className="h-5 w-11/12" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    );
  }
  if (pr === null) {
    return (
      <div className="flex flex-col gap-1">
        {heading}
        <span className="text-muted-foreground">Not synced to this workspace.</span>
        <a href={attachedPullRequestUrl(pullRequest)} target="_blank" rel="noopener noreferrer" className="text-info hover:underline">
          Open on GitHub
        </a>
      </div>
    );
  }
  const state = getThreadPullRequestPresentation(displayState(pr));
  const StateIcon = state.icon;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        {heading}
        <span className="text-muted-foreground">·</span>
        <span className={`flex shrink-0 items-center gap-1 text-xs ${state.colorClass}`}>
          <StateIcon className="size-3.5" aria-hidden />
          {state.stateLabel}
        </span>
      </div>
      <span className="line-clamp-3 font-medium text-foreground">{pr.title}</span>
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Avatar className="size-4">
          <AvatarImage src={`https://github.com/${pr.author}.png?size=32`} alt="" />
          <AvatarFallback className="text-[8px]">{pr.author.slice(0, 2).toUpperCase()}</AvatarFallback>
        </Avatar>
        <span className="truncate">{pr.author}</span>
        <span className="shrink-0">· updated {formatRelativeTime(pr.providerUpdatedAt).toLowerCase()}</span>
      </div>
    </div>
  );
}

/** A sent message's `owner/repo#123`: opens the PR reader, hover shows the card. */
export function PullRequestReferenceChip({ pullRequest, projectId }: { pullRequest: PullRequestName; projectId?: Id<"projects"> }) {
  const fullName = attachedPullRequestName(pullRequest);
  return (
    <PullRequestHoverCard pullRequest={pullRequest} projectId={projectId}>
      <span data-pull-request-mention={fullName} className="whitespace-nowrap">
        <PullRequestLink url={attachedPullRequestUrl(pullRequest)} title={projectId ? undefined : fullName} className="font-medium text-info hover:underline">
          <GitPullRequest className="mr-1 inline-block size-3.5 align-[-0.125em]" aria-hidden />
          {pullRequest.name}#{pullRequest.number}
        </PullRequestLink>
      </span>
    </PullRequestHoverCard>
  );
}
