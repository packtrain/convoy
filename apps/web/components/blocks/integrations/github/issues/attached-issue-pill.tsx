"use client";

import { useQuery } from "convex/react";
import { CircleDot } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { attachedIssueName, attachedIssueUrl, type AttachedIssue } from "@/convex/lib/contracts/github";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Pill, PillAction, PillContent, PillText } from "@/components/ui/pill";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { AppLink, appRoute } from "@/lib/navigation";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { cn } from "@/lib/utils";
import { IssueStateIcon } from "./issue-overview";

/** An Attached issue, like `AttachedPullRequestPill`: live title and state when its repository is connected, else `owner/name#number`. */
export function AttachedIssuePill({
  issue,
  projectId,
  onRemove,
  className,
}: {
  issue: AttachedIssue;
  projectId?: Id<"projects">;
  /** Composer pills remove instead of linking. */
  onRemove?: () => void;
  className?: string;
}) {
  const { isAuthenticated } = useAppConvexAuth();
  const route = useOptionalCurrentOrgProject();
  const { owner, name, number } = issue;
  const live = useQuery(api.integrations.github.issues.getAttached, isAuthenticated && projectId ? { projectId, owner, name, number } : "skip");
  const fullName = attachedIssueName(issue);
  const content = (
    <PillContent>
      {live ? <IssueStateIcon state={live.state} /> : <CircleDot className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <span className="shrink-0 font-medium">{live === null ? fullName : `#${number}`}</span>
      {live ? <PillText className="text-muted-foreground">{live.title}</PillText> : null}
    </PillContent>
  );
  const tooltip = live ? `#${number} ${live.title} · ${owner}/${name}` : attachedIssueUrl(issue);
  const readerHref = live && route?.projectAlias ? appRoute.projectIssue(route.organizationSlug, route.projectAlias, live.repositoryId, number) : null;

  return (
    <TooltipExt content={tooltip} delayDuration={500}>
      {onRemove ? (
        <Pill className={cn("max-w-[280px]", className)}>
          {content}
          <PillAction onClick={onRemove} aria-label={`Remove ${fullName}`} />
        </Pill>
      ) : (
        <Pill className={cn("max-w-[280px] pr-2 hover:bg-muted", className)}>
          {readerHref ? (
            <AppLink href={readerHref} className="flex min-w-0" aria-label={`Open ${fullName}`}>
              {content}
            </AppLink>
          ) : (
            <a href={attachedIssueUrl(issue)} target="_blank" rel="noreferrer" className="flex min-w-0" aria-label={`Open ${fullName}`}>
              {content}
            </a>
          )}
        </Pill>
      )}
    </TooltipExt>
  );
}
