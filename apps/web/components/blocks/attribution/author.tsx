"use client";

import { Plug } from "lucide-react";
import { AgentAvatar } from "@/components/blocks/agents/agent-avatar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import type { Id } from "@/convex/_generated/dataModel";
import type { Attribution } from "@/convex/lib/contracts/attribution";
import { CLI_TYPE_MAP, getCliEffortOptions, getCliModelOption, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Who wrote a row: the member, or an agent for them (docs/specs/agent-attribution.md#display). */
export interface Author {
  attribution?: Attribution;
  memberName: string;
  memberAvatarUrl: string | null;
}

/** The page's project; the thread link shows only when the thread is in it. */
export interface AuthorProjectRoute {
  projectId: Id<"projects">;
  organizationSlug: string;
  projectAlias: string;
}

function agentLabel(attribution: Attribution): string {
  if (attribution.kind === "mcpClient") return attribution.clientName ?? "MCP client";
  return attribution.agent?.name ?? CLI_TYPE_MAP[attribution.cliType];
}

function authorLabel({ attribution, memberName }: Author): string {
  return attribution ? `${agentLabel(attribution)} for ${memberName}` : memberName;
}

/** 32px, or 24px when `compact`. */
export function AuthorAvatar({ author, compact = false, className }: { author: Author; compact?: boolean; className?: string }) {
  const { attribution } = author;
  const size = compact ? "size-6" : "size-8";
  if (attribution?.kind === "thread" && attribution.agent) {
    return (
      <AgentAvatar name={attribution.agent.name} color={attribution.agent.color} size={compact ? "xs" : "sm"} className={cn("shrink-0", size, className)} />
    );
  }
  if (attribution) {
    return (
      <Avatar className={cn("shrink-0", size, className)}>
        <AvatarFallback className="bg-muted text-muted-foreground" role="img" aria-label={agentLabel(attribution)}>
          {attribution.kind === "thread" ? renderCliIcon(attribution.cliType, "size-4") : <Plug className="size-4" />}
        </AvatarFallback>
      </Avatar>
    );
  }
  return (
    <Avatar className={cn("shrink-0", size, className)}>
      <AvatarImage src={author.memberAvatarUrl ?? undefined} />
      <AvatarFallback className={compact ? "text-[10px]" : "text-xs"}>{author.memberName.slice(0, 2).toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}

/**
 * The author's name; an agent's carries a hover with runtime, model, effort, Environment, and the
 * thread link when `canOpenThread` (only the member can open their own unshared thread).
 * `className` replaces the default text style.
 */
export function AuthorName({
  author,
  projectRoute,
  canOpenThread = false,
  className = "text-sm font-medium text-foreground",
}: { author: Author; projectRoute?: AuthorProjectRoute; canOpenThread?: boolean; className?: string }) {
  const label = authorLabel(author);
  const { attribution } = author;
  if (attribution?.kind !== "thread") {
    return <span className={className}>{label}</span>;
  }
  const model = attribution.model && (getCliModelOption(attribution.cliType, attribution.model)?.label ?? attribution.model);
  const effort = attribution.effort
    && (getCliEffortOptions(attribution.cliType).find((option) => option.value === attribution.effort)?.label ?? attribution.effort);
  const rows: Array<[string, string]> = [
    ["Runtime", CLI_TYPE_MAP[attribution.cliType]],
    ...(model ? [["Model", model] as [string, string]] : []),
    ...(effort ? [["Effort", effort] as [string, string]] : []),
    ...(attribution.environment ? [["Environment", attribution.environment.name] as [string, string]] : []),
  ];
  return (
    <HoverCard openDelay={300}>
      <HoverCardTrigger asChild>
        <span tabIndex={0} className={cn("cursor-default rounded-sm underline decoration-dotted decoration-muted-foreground/50 underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}>
          {label}
        </span>
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-auto min-w-48">
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {rows.map(([term, value]) => (
            <div key={term} className="contents">
              <dt className="text-muted-foreground">{term}</dt>
              <dd className="text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {canOpenThread && projectRoute?.projectId === attribution.projectId && (
          <AppLink
            href={appRoute.projectThreadDetail(projectRoute.organizationSlug, projectRoute.projectAlias, attribution.threadId)}
            className="mt-2 block text-xs text-primary hover:underline"
          >
            Open thread
          </AppLink>
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
