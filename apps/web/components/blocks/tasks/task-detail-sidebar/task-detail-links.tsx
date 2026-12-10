"use client";

import { format } from "date-fns";
import { useQuery } from "convex/react";
import { CircleDot } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute } from "@/lib/navigation";
import { PullRequestLink } from "@/components/blocks/integrations";
import { EXTERNAL_LINK_PRESENTATION } from "@/lib/tasks/external-link-presentation";
import {
  getExternalLinkLabel,
  type TaskExternalLink,
  type TaskExternalLinkInput,
} from "@/lib/tasks/external-links";
import { cn } from "@/lib/utils";

function getTaskDetailLinkLabel(link: TaskExternalLinkInput): string {
  const label = getExternalLinkLabel(link);

  if (link.kind !== "pull_request" || label.startsWith("PR:") || label.startsWith(link.identifier ?? "\0")) {
    return label;
  }

  return `PR: ${label}`;
}

function getTaskDetailLinkTitle(link: TaskExternalLink): string {
  if (Number.isFinite(link.updatedAt)) {
    return `Updated ${format(new Date(link.updatedAt), "PPpp")}`;
  }

  return `Created ${format(new Date(link.createdAt), "PPpp")}`;
}

/**
 * One external link as kind-colored icon + label; an anchor when it has a URL.
 * Shared with the thread tool-call rows (OS-1769).
 */
export function TaskExternalLinkLabel({
  link,
  title,
  className,
}: {
  link: TaskExternalLinkInput;
  title?: string;
  className?: string;
}) {
  const { icon: Icon, color } = EXTERNAL_LINK_PRESENTATION[link.kind];
  const url = "url" in link ? link.url : undefined;
  const rowClassName = cn(
    "flex min-w-0 items-center gap-1.5 text-sm text-foreground",
    className
  );
  const content = (
    <>
      <Icon className={cn("size-3.5 shrink-0", color)} />
      <span className="truncate">{getTaskDetailLinkLabel(link)}</span>
    </>
  );

  if (url && link.kind === "pull_request") {
    return (
      <PullRequestLink url={url} title={title} className={cn(rowClassName, "transition-opacity hover:opacity-80")}>
        {content}
      </PullRequestLink>
    );
  }

  if (url) {
    return (
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        title={title}
        className={cn(rowClassName, "transition-opacity hover:opacity-80")}
      >
        {content}
      </a>
    );
  }

  return (
    <span title={title} className={rowClassName}>
      {content}
    </span>
  );
}

/**
 * Read-only list of a task's external links (commits, branches, PRs, URLs).
 * Links are created via MCP/CLI; items with a URL open in a new tab.
 */
export function TaskDetailLinks({ links }: { links: TaskExternalLink[] }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
      {links.map((link) => (
        <TaskExternalLinkLabel
          key={link.id}
          link={link}
          title={getTaskDetailLinkTitle(link)}
        />
      ))}
    </div>
  );
}

/** Task detail's Issues row: its Tracked issues, as of their import, each opening the reader (docs/specs/github-issues.md#tracked-issues). */
export function TaskDetailIssues({ taskId, organizationSlug, projectAlias }: { taskId: Id<"tasks">; organizationSlug: string; projectAlias: string }) {
  const issues = useQuery(api.integrations.github.trackedIssues.listForTask, { taskId });
  if (!issues?.length) return null;
  return (
    <div className="flex items-start gap-4">
      <span className="w-24 text-sm text-muted-foreground">Issues</span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
        {issues.map((issue) => (
          <AppLink
            key={`${issue.repository}#${issue.number}`}
            // By name, which survives the repository being disconnected and connected again.
            href={appRoute.projectIssue(organizationSlug, projectAlias, issue.repository, issue.number)}
            title={issue.url}
            className="flex min-w-0 items-center gap-1.5 text-sm text-foreground transition-opacity hover:opacity-80"
          >
            {/* No stored state, so no open/closed color. */}
            <CircleDot className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <span className="text-muted-foreground">
                {issue.repository}#{issue.number}
              </span>{" "}
              {issue.title}
            </span>
          </AppLink>
        ))}
      </div>
    </div>
  );
}
