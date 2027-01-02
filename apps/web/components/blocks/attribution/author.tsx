"use client";

import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowUpRight, Plug, Zap } from "lucide-react";
import { AgentAvatar } from "@/components/blocks/agents/agent-avatar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { Attribution } from "@/convex/lib/contracts/attribution";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { CLI_TYPE_MAP, getCliEffortOptions, getCliModelOption, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";

/** Who wrote a row: the member, or an agent for them (docs/specs/agent-attribution.md#display). */
export interface Author {
  attribution?: Attribution;
  /** Whose card the member's name opens. Without it the name is plain text. */
  memberId?: Id<"users">;
  memberName: string;
  memberAvatarUrl: string | null;
}

/** The page's project; the thread link shows only when the thread is in it. */
export interface AuthorProjectRoute {
  projectId: Id<"projects">;
  organizationSlug: string;
  projectAlias: string;
}

/** The icon for who wrote it besides the member. */
function writerIcon(attribution: Attribution) {
  const icons: { [K in Attribution["kind"]]: (value: Extract<Attribution, { kind: K }>) => ReactNode } = {
    thread: (value) => renderCliIcon(value.cliType, "size-4"),
    mcpClient: () => <Plug className="size-4" />,
    automation: () => <Zap className="size-4" />,
  };
  return (icons[attribution.kind] as (value: Attribution) => ReactNode)(attribution);
}

/** 32px, or 24px when `compact`. Decorative: every use sits beside the author's name. */
export function AuthorAvatar(props: { author: Author; compact?: boolean; className?: string }) {
  return <span aria-hidden className="contents"><AuthorAvatarImage {...props} /></span>;
}

function AuthorAvatarImage({ author, compact = false, className }: { author: Author; compact?: boolean; className?: string }) {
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
        <AvatarFallback className="bg-muted text-muted-foreground">{writerIcon(attribution)}</AvatarFallback>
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
 * The author's name, with a link to the Automation when one wrote it. A deleted one leads to its page's own "not found".
 * A member's opens a card with their email. An agent's opens one with runtime, model, effort, Environment, and the
 * thread link when `canOpenThread` (only the member can open their own unshared thread).
 * `className` replaces the default text style.
 */
export function AuthorName({
  author,
  projectRoute,
  canOpenThread = false,
  className = "text-sm font-medium text-foreground",
}: { author: Author; projectRoute?: AuthorProjectRoute; canOpenThread?: boolean; className?: string }) {
  const label = getAuthorLabel(author.memberName, author.attribution);
  const { attribution, memberId } = author;
  if (attribution?.kind === "automation") {
    return (
      <span className={className}>
        {memberId ? <MemberCard key={memberId} author={author} memberId={memberId} /> : author.memberName}
        {label.slice(author.memberName.length, -attribution.name.length)}
        {projectRoute ? (
          <AppLink
            href={appRoute.projectAutomationDetail(projectRoute.organizationSlug, projectRoute.projectAlias, attribution.automationId)}
            className="underline underline-offset-4 hover:text-foreground"
          >
            {attribution.name}
          </AppLink>
        ) : attribution.name}
      </span>
    );
  }
  if (!attribution && memberId) {
    return <MemberCard key={memberId} author={author} memberId={memberId} className={className} />;
  }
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
    <NameCard label={label} className={cn("underline decoration-muted-foreground decoration-dotted", className)} contentClassName="w-auto min-w-48">
      <div className="flex items-center gap-2">
        <AuthorAvatar author={author} compact />
        <p className="min-w-0 text-sm font-medium text-foreground">{label}</p>
      </div>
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
          className="-mx-2.5 -mb-2.5 flex items-center gap-1 rounded-b-lg border-t px-2.5 py-2 text-xs font-medium text-foreground underline-offset-4 outline-none hover:bg-accent hover:underline focus-visible:bg-accent focus-visible:underline"
        >
          Open thread
          <ArrowUpRight className="size-3.5 text-muted-foreground" aria-hidden />
        </AppLink>
      )}
    </NameCard>
  );
}

/** A member's name and the card it opens. The email is read once, when the card first opens, or again after a failure. */
function MemberCard({ author, memberId, className }: { author: Author; memberId: Id<"users">; className?: string }) {
  const convex = useConvex();
  const asked = useRef(false);
  // Undefined until the answer; null when the viewer may not see the email, or the read failed.
  const [profile, setProfile] = useState<FunctionReturnType<typeof api.organizations.members.getProfile>>();
  const readOnce = () => {
    if (asked.current) return;
    asked.current = true;
    setProfile(undefined);
    convex.query(api.organizations.members.getProfile, { userId: memberId }).then(setProfile, () => {
      asked.current = false;
      setProfile(null);
    });
  };
  return (
    // A fixed width, and both lines' height from the start, so the email arrives without moving anything.
    <NameCard label={author.memberName} className={cn("hover:underline focus-visible:underline", className)} contentClassName="w-72" onOpen={readOnce}>
      <div className="flex min-h-9 items-center gap-2">
        <AuthorAvatar author={{ memberName: author.memberName, memberAvatarUrl: author.memberAvatarUrl ?? profile?.avatarUrl ?? null }} />
        <div className="min-w-0 wrap-anywhere">
          <p className="text-sm font-medium text-foreground">{author.memberName}</p>
          {profile === undefined ? <Skeleton className="my-0.5 h-3 w-36" /> : profile && <p className="text-xs text-muted-foreground">{profile.email}</p>}
        </div>
      </div>
    </NameCard>
  );
}

/** A name that opens a card. Hover opens it for a mouse; click, tap, Enter and Space toggle it. */
function NameCard({
  label,
  className,
  contentClassName,
  onOpen,
  children,
}: { label: string; className?: string; contentClassName: string; onOpen?: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // "hover": the mouse opened it and leaving closes it; "pinned": a click, tap or key opened it.
  const mode = useRef<"closed" | "hover" | "pinned">("closed");
  // Focus goes back to the name only if the reader opened the card on purpose.
  const returnFocus = useRef(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const change = (next: boolean) => {
    setOpen(next);
    if (next) onOpen?.();
  };
  const hover = (next: boolean) => (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    clearTimeout(hoverTimer.current);
    if (mode.current === "pinned") return;
    hoverTimer.current = setTimeout(() => {
      if (next) {
        mode.current = "hover";
      } else if (mode.current === "hover") {
        mode.current = "closed";
        returnFocus.current = false;
      } else {
        return;
      }
      change(next);
    }, next ? 300 : 150);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        clearTimeout(hoverTimer.current);
        returnFocus.current = next || mode.current === "pinned";
        mode.current = next ? "pinned" : "closed";
        change(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          onPointerEnter={hover(true)}
          onPointerLeave={hover(false)}
          onClick={(event) => {
            // What the name is in can have a click of its own, such as a comment that shows its place in the text.
            event.stopPropagation();
            // A click on a card the hover opened pins it and takes focus in, as a keyboard open does.
            if (open && mode.current === "hover") {
              event.preventDefault();
              mode.current = "pinned";
              returnFocus.current = true;
              contentRef.current?.focus();
            }
          }}
          className={cn("cursor-pointer rounded-sm text-left underline-offset-4 outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
        >
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        align="start"
        collisionPadding={8}
        aria-label={label}
        className={cn("max-w-80 gap-2", contentClassName)}
        onClick={(event) => event.stopPropagation()}
        onPointerEnter={hover(true)}
        onPointerLeave={hover(false)}
        // A hover must not move focus out of what the reader is doing.
        onOpenAutoFocus={(event) => {
          if (mode.current === "hover") event.preventDefault();
        }}
        // A press on the name is not "outside": Radix would then skip returning focus to it on Escape.
        onInteractOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          if (!returnFocus.current) event.preventDefault();
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  );
}
