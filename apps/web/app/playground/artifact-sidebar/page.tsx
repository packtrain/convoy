"use client";

import { useState } from "react";
import { ArrowLeft, Bot, Eye, FileText, History, Lock, MessageSquare, MoreHorizontal, PanelRight, Users } from "lucide-react";
import { MessageResponse } from "@/components/ai-elements/message";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { TaskType } from "@/components/blocks/tasks/task-ref-with-type";
import { CompactThreadRowContent } from "@/components/blocks/thread/compact-thread-row-content";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { AppLink, routeTarget } from "@/lib/navigation";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import type { ThreadStatus } from "@/lib/threads/types";
import { cn } from "@/lib/utils";
import { INITIAL_ARTIFACTS, TASKS } from "../project-artifacts/fixtures";

// ponytail: static fixtures + local state, no Convex. Real parts: ThreadComposer, CompactThreadRowContent, TaskType.

const ARTIFACT = INITIAL_ARTIFACTS[0];
const OWNER_TASK = TASKS["OS-2849"];
const MIN = 60_000;
const NOW = Date.now();

/** Own: opens. Shared: opens read-only. Unshared teammate thread: a row without a link. */
type Access = "own" | "shared" | "unshared";

interface PastThread {
  id: string;
  title: string;
  status: ThreadStatus;
  cliType: CliTypeSlug;
  lastActivityAt: number;
  access: Access;
  userName?: string;
}

const SEED: PastThread[] = [
  { id: "t1", title: "Add a sequence diagram for the CLI bridge", status: "streaming", cliType: "claude-code", lastActivityAt: NOW - 4 * MIN, access: "own" },
  { id: "t2", title: "Check the Modules section against the repo", status: "completed", cliType: "codex", lastActivityAt: NOW - 3 * 60 * MIN, access: "shared", userName: "Lena Ortiz" },
  { id: "t3", title: "Rewrite Modules for the desktop app", status: "completed", cliType: "claude-code", lastActivityAt: NOW - 26 * 60 * MIN, access: "own" },
  { id: "t4", title: "Draft an ADR for multi-region Convex", status: "waiting_input", cliType: "claude-code", lastActivityAt: NOW - 3 * 24 * 60 * MIN, access: "unshared", userName: "Marco Diaz" },
];

const PROFILE: WorkingDirectorySelectorProfile = {
  _id: "playground-profile" as Id<"cliProfiles">,
  name: "workstation",
  hostname: "workstation.local",
  isOnline: true,
  appVersion: "0.251.0",
  paths: [{ id: "p1", path: "~/src/convoy", label: "convoy" }],
};

const WIDTHS = {
  page: { label: "Full page", note: "Artifact full page: a docked details rail beside the document; the header's Details button hides it." },
  panel: { label: "Narrow panel", note: "Narrow host (Artifacts page side panel, mobile): details open as a drawer from the Details button, never below the document." },
} as const;
type Width = keyof typeof WIDTHS;

export default function ArtifactSidebarPlayground() {
  const [width, setWidth] = useState<Width>("page");
  const [threads, setThreads] = useState<PastThread[]>(SEED);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const narrow = width === "panel";
  const details = (
    <div className="space-y-6">
      <Properties />
      <Threads threads={threads} onCreate={(title) => setThreads((current) => [{ id: `local-${current.length}`, title, status: "pending", cliType: "claude-code", lastActivityAt: Date.now(), access: "own" }, ...current])} />
    </div>
  );

  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back to playground" asChild>
          <AppLink href={routeTarget("/playground")}>
            <ArrowLeft />
          </AppLink>
        </Button>
        <span className="text-sm font-medium">Artifact sidebar</span>
        <div className="ml-2 flex gap-1" role="group" aria-label="Width">
          {(Object.keys(WIDTHS) as Width[]).map((key) => (
            <Button key={key} size="sm" variant={width === key ? "secondary" : "ghost"} aria-pressed={width === key} onClick={() => { setWidth(key); setDetailsOpen(key === "page"); }}>
              {WIDTHS[key].label}
            </Button>
          ))}
        </div>
        <Button size="sm" variant="ghost" onClick={() => setThreads((current) => (current.length ? [] : SEED))}>
          {threads.length ? "Show empty" : "Show threads"}
        </Button>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{WIDTHS[width].note}</span>
      </div>

      <div className={cn("min-h-0 flex-1 overflow-hidden", narrow && "flex justify-end bg-muted/30")}>
        <div className={cn("flex h-full min-h-0 flex-col bg-background", narrow && "w-[640px] border-l shadow-xl")}>
          <ArtifactHeader detailsOpen={detailsOpen} onToggleDetails={() => setDetailsOpen((open) => !open)} />
          <div className="flex min-h-0 flex-1">
            <div className="min-h-0 flex-1 overflow-y-auto">
              <article className="mx-auto w-full max-w-3xl px-4 pt-4 pb-6 sm:px-8 sm:pt-8">
                <MessageResponse>{ARTIFACT.versions[0].content}</MessageResponse>
              </article>
            </div>
            {/* Wide: a docked rail. Narrow: the same content in a drawer, never stacked under the document. */}
            {!narrow && detailsOpen ? (
              <aside aria-label="Artifact details" className="w-[28rem] shrink-0 overflow-y-auto border-l p-5">
                {details}
              </aside>
            ) : null}
          </div>
        </div>
      </div>
      <Sheet open={narrow && detailsOpen} onOpenChange={setDetailsOpen}>
        <SheetContent className="w-[28rem] gap-0 overflow-y-auto p-5 sm:max-w-[28rem]" onOpenAutoFocus={(event) => event.preventDefault()}>
          <SheetTitle className="sr-only">Artifact details</SheetTitle>
          {details}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function ArtifactHeader({ detailsOpen, onToggleDetails }: { detailsOpen: boolean; onToggleDetails: () => void }) {
  return (
    <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3">
      <Button variant="ghost" size="icon-sm" aria-label="Back to artifacts">
        <ArrowLeft />
      </Button>
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{ARTIFACT.name}</span>
      <TooltipExt content="Comments">
        <Button variant="ghost" size="icon-sm">
          <MessageSquare />
        </Button>
      </TooltipExt>
      <TooltipExt content="Version history">
        <Button variant="ghost" size="icon-sm">
          <History />
        </Button>
      </TooltipExt>
      <TooltipExt content="Details">
        <Button variant="ghost" size="icon-sm" aria-pressed={detailsOpen} className={cn(detailsOpen && "bg-muted")} onClick={onToggleDetails}>
          <PanelRight />
        </Button>
      </TooltipExt>
      <TooltipExt content="More">
        <Button variant="ghost" size="icon-sm">
          <MoreHorizontal />
        </Button>
      </TooltipExt>
    </div>
  );
}

function PropertyRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-4">
      <span className="w-24 shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-2 text-sm">{children}</span>
    </div>
  );
}

function Person({ name }: { name: string }) {
  return (
    <>
      <Avatar className="size-5">
        <AvatarFallback className="text-[10px]">{name.slice(0, 1)}</AvatarFallback>
      </Avatar>
      <span className="truncate">{name}</span>
    </>
  );
}

function Properties() {
  const latest = ARTIFACT.versions[0];
  return (
    <section className="space-y-1">
      <h3 className="mb-2 text-sm font-medium">Properties</h3>
      <PropertyRow label="Type">Markdown</PropertyRow>
      <PropertyRow label="Owner">
        <Person name={ARTIFACT.owner} />
      </PropertyRow>
      <PropertyRow label="Visibility">
        <Users className="size-3.5 text-muted-foreground" />
        Team
      </PropertyRow>
      <PropertyRow label="Task">
        <TaskType taskType={resolveTaskTypeSummary(OWNER_TASK.type)} variant="icon" />
        <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">{OWNER_TASK.ref}</span>
        <span className="truncate">{OWNER_TASK.name}</span>
      </PropertyRow>
      {/* An agent's write names the person running it; which agent is recorded, not shown. Opens the version history. */}
      <PropertyRow label="Updated">
        <button type="button" title="Open version history" className="flex min-w-0 cursor-pointer items-center gap-2 hover:underline">
          <Avatar className="size-5">
            <AvatarFallback className="text-[10px]">{latest.source === "agent" ? <Bot className="size-3" /> : ARTIFACT.owner.slice(0, 1)}</AvatarFallback>
          </Avatar>
          <span className="truncate">
            {formatCompactRelativeTime(latest.at)} ago by {ARTIFACT.owner}
          </span>
        </button>
      </PropertyRow>
    </section>
  );
}

function Threads({ threads, onCreate }: { threads: PastThread[]; onCreate: (title: string) => void }) {
  const [cliType, setCliType] = useState<CliTypeSlug>("claude-code");
  const [composerKey, setComposerKey] = useState(0);

  return (
    <section>
      <h3 className="mb-2 text-sm font-medium">Threads</h3>
      <ThreadComposer
        key={composerKey}
        onSubmit={({ text }) => {
          if (!text.trim()) return;
          onCreate(text.trim());
          setComposerKey((value) => value + 1);
        }}
        textareaPlaceholder="Start a new thread..."
        initialAttachedArtifacts={[{ artifactId: ARTIFACT.id as Id<"artifacts">, name: ARTIFACT.name }]}
        isAttachedArtifactsRemovable={false}
        containerClassName="p-0"
        contentClassName="max-w-none"
        textareaClassName="min-h-[88px] p-3"
        selectorsProps={{
          profiles: [PROFILE],
          profileId: String(PROFILE._id),
          pathId: "p1",
          cliType,
          mode: undefined,
          cliModel: undefined,
          onCliTypeChange: setCliType,
          onModeChange: () => {},
        }}
      />
      {threads.length ? (
        <ul className="mt-3 overflow-hidden rounded-md border bg-card edge-quiet">
          {threads.map((thread) => (
            <ThreadRow key={thread.id} thread={thread} />
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">No threads about this artifact yet.</p>
      )}
    </section>
  );
}

const ACCESS_HINT: Record<Access, { icon?: typeof Eye; tooltip?: string }> = {
  own: {},
  shared: { icon: Eye, tooltip: "Shared with you: opens read-only" },
  unshared: { icon: Lock, tooltip: "Not shared with you" },
};

function ThreadRow({ thread }: { thread: PastThread }) {
  const hint = ACCESS_HINT[thread.access];
  const Icon = hint.icon;
  const linked = thread.access !== "unshared";

  return (
    <li className={cn("relative border-t first:border-t-0", linked && "cursor-pointer hover:bg-muted/50")}>
      {/* Playground: a linked row would be an AppLink overlay, as in TimelineThreadRowCard. */}
      {linked ? <button type="button" className="absolute inset-0 z-0" aria-label={`Open thread ${thread.title}`} /> : null}
      <CompactThreadRowContent
        title={thread.title}
        status={thread.status}
        cliType={thread.cliType}
        lastActivityAt={thread.lastActivityAt}
        forceStatusIndicator
        showStatusLabel
        userName={thread.userName}
        className={cn(!linked && "opacity-70")}
        titlePrefix={
          Icon && hint.tooltip ? (
            <TooltipExt content={hint.tooltip}>
              <span className="pointer-events-auto flex shrink-0 text-muted-foreground">
                <Icon className="size-3.5" />
              </span>
            </TooltipExt>
          ) : undefined
        }
      />
    </li>
  );
}
