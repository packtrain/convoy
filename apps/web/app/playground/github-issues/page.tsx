"use client";

import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { formatDistanceToNow } from "date-fns";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUp,
  ArrowUpNarrowWide,
  ArrowUpRight,
  Bot,
  ChevronDown,
  ChevronRight,
  CornerDownLeft,
  CircleCheck,
  CircleDot,
  CircleSlash,
  Gauge,
  GitBranch,
  Github,
  GitPullRequest,
  Link2,
  ListChecks,
  ListFilter,
  MessageSquare,
  MessageSquareMore,
  MessageSquarePlus,
  MoreHorizontal,
  Monitor,
  Paperclip,
  Plus,
  RefreshCw,
  SendHorizontal,
  Sparkles,
  SquarePlus,
  Tag,
  UserPlus,
  Workflow,
} from "lucide-react";
import { toast } from "sonner";
import { PullRequestStateIcon } from "@/components/blocks/integrations";
// eslint-disable-next-line no-restricted-imports -- playground only; reuses the PR description renderer.
import { GithubMarkdown } from "@/components/blocks/integrations/github/github-markdown";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { TimelineHeader, TimelineThreadRowCard } from "@/components/blocks/tasks/task-timeline";
import { ThreadCollapsibleSection } from "@/components/blocks/thread/thread-list-sections";
import { ThreadStatusIndicator } from "@/components/blocks/thread/thread-status-indicator";
import { AgentThreadWorkBadges } from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-cell";
import type { TaskAgentThreadWorkStatus } from "@/lib/tasks/types";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { EmptyState } from "@/components/custom/empty-state";
import { SearchInput } from "@/components/custom/search-input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { badgeVariants } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Pill, PillAction, PillContent, PillText } from "@/components/ui/pill";
import type { TimelineSources } from "@/convex/tasks/lib/timeline/validators";
import { formatCompactRelativeTime, formatRelativeTime } from "@/lib/format-relative-time";
import { AppLink, appRoute, routeTarget } from "@/lib/navigation";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";
import { cn } from "@/lib/utils";
import { CLOSED_COUNT, ISSUES, OPEN_COUNT, type Issue, type IssueLabel, type IssueState, type LinkedPullRequest } from "./fixtures";

const ORG = "opensana";
const PROJECT = "OS";
const ago = (at: number) => formatDistanceToNow(at, { addSuffix: true });

const VIEWS = {
  list: { label: "Issues page", note: "Mirrors the Pull requests page. Right side: Convoy work, assignees, Start thread; GitHub metadata on line 2." },
  reader: { label: "Issue reader", note: "Linear-quiet reader. Click the composer to slide its trays out; Motion sets the speed. Narrow below ~900px for the summary row." },
  thread: { label: "In a thread", note: "Start thread from an issue: the composer carries an issue pill, and the agent reads it with `convoy issues view`." },
} as const;
type View = keyof typeof VIEWS;
/** Composer tray durations to try. */
const MOTION = { fast: 120, normal: 200, slow: 350, "slow-mo": 900 } as const;

/** t3code's glyphs: open green, completed violet, not planned grey; colors on the task status scale (`-600`, dark `-400`). */
const STATE_PRESENTATION: Record<IssueState, { icon: typeof CircleDot; className: string; label: string; verb: string; revert: string }> = {
  open: { icon: CircleDot, className: "text-success", label: "Open", verb: "Reopened", revert: "Reopen" },
  completed: { icon: CircleCheck, className: "text-violet-600 dark:text-violet-400", label: "Closed as completed", verb: "Closed as completed", revert: "Mark completed" },
  not_planned: { icon: CircleSlash, className: "text-muted-foreground", label: "Closed as not planned", verb: "Closed as not planned", revert: "Mark not planned" },
};
const CLOSE_STATES = ["completed", "not_planned"] as const;
/** StatusBadge's and TaskType's badge classes, from the task sidebar. */
const CHIP = "inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs font-medium text-foreground";

function IssueStateIcon({ state, className }: { state: IssueState; className?: string }) {
  const { icon: Icon, className: color, label } = STATE_PRESENTATION[state];
  return <Icon className={cn("size-4 shrink-0", color, className)} aria-label={label} role="img" />;
}

function PrIcon({ pr, className }: { pr: LinkedPullRequest; className?: string }) {
  return <PullRequestStateIcon pr={{ state: pr.state === "draft" ? "open" : pr.state, draft: pr.state === "draft" }} className={className} />;
}

/** GitHub labels drawn as Convoy labels: the task table's chip. */
function LabelChip({ label }: { label: IssueLabel }) {
  return <TaskLabelChip label={{ name: label.name, color: `#${label.color}` }} />;
}

function Login({ login }: { login: string }) {
  return (
    <Avatar className="size-5 ring-1 ring-background">
      <AvatarFallback className="text-[10px]">{login.slice(0, 2).toUpperCase()}</AvatarFallback>
    </Avatar>
  );
}

function TaskLink({ task, withName = false, className }: { task: Issue["tasks"][number]; withName?: boolean; className?: string }) {
  return (
    <AppLink href={appRoute.task(ORG, task.refId)} title={`${task.refId} ${task.name}`} className={cn("flex min-w-0 items-center gap-1.5 rounded-sm hover:text-foreground", className)}>
      <TaskRefWithType refId={task.refId} taskType={resolveTaskTypeSummary(task.type)} refInteractive={false} className="gap-1" refClassName="text-xs text-muted-foreground" />
      {withName ? <span className="min-w-0 truncate font-medium">{task.name}</span> : null}
    </AppLink>
  );
}

/** The imported task's ref after the title, without its type (that can change). Callers align it on the title's baseline. */
function ImportedRef({ issue }: { issue: Issue }) {
  const task = issue.tasks[0];
  if (!task) return null;
  return (
    <span className="flex shrink-0 items-baseline gap-0.5">
      <ChevronRight aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground/60" />
      <AppLink
        href={appRoute.task(ORG, task.refId)}
        title={`Imported as ${task.refId}`}
        className="relative z-10 font-mono text-xs text-muted-foreground hover:text-foreground"
      >
        {task.refId}
      </AppLink>
    </span>
  );
}

/** The task table's Runs badges, newest first: a row says whether agents are on the issue, not which task tracks it. */
function IssueThreadBadges({ issue }: { issue: Issue }) {
  if (!issue.threads.length) return null;
  const threads = [...issue.threads].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return (
    <span
      role="img"
      aria-label={`${threads.length} ${threads.length === 1 ? "thread" : "threads"}`}
      title={threads.map((thread) => `${THREAD_STATUS_META[thread.status].label}: ${thread.title}`).join("\n")}
    >
      {/* A fixture thread never shows `checks_running`, the one status agentThreadWork lacks. */}
      <AgentThreadWorkBadges entries={threads.map((thread) => ({ ...thread, status: thread.status as TaskAgentThreadWorkStatus }))} />
    </span>
  );
}

/** State writes go to GitHub at once, so the way back is a second write, named for what it does. */
function announce(state: IssueState, previous: IssueState, what: string, revert: () => void) {
  toast(`${STATE_PRESENTATION[state].verb}: ${what}`, { action: { label: STATE_PRESENTATION[previous].revert, onClick: revert } });
}

export default function GithubIssuesPlayground() {
  const [view, setView] = useState<View>("list");
  const [current, setCurrent] = useState(ISSUES[0].number);
  const open = (number: number) => {
    setCurrent(number);
    setView("reader");
  };
  const issue = ISSUES.find((candidate) => candidate.number === current) ?? ISSUES[0];
  const [motion, setMotion] = useState<keyof typeof MOTION>("normal");

  return (
    <div className="flex h-svh flex-col bg-background text-foreground" style={{ "--composer-ms": `${MOTION[motion]}ms` } as React.CSSProperties}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back to playground" asChild>
          <AppLink href={routeTarget("/playground")}>
            <ArrowLeft />
          </AppLink>
        </Button>
        <span className="text-sm font-medium">GitHub issues (OS-1853)</span>
        <div className="ml-2 flex gap-1" role="group" aria-label="View">
          {(Object.keys(VIEWS) as View[]).map((key) => (
            <Button key={key} size="sm" variant={view === key ? "secondary" : "ghost"} aria-pressed={view === key} onClick={() => setView(key)}>
              {VIEWS[key].label}
            </Button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{VIEWS[view].note}</span>
        {view === "reader" ? (
          <div className="flex items-center gap-1" role="group" aria-label="Composer motion">
            <span className="text-xs text-muted-foreground">Motion</span>
            {(Object.keys(MOTION) as (keyof typeof MOTION)[]).map((key) => (
              <Button key={key} size="xs" variant={motion === key ? "secondary" : "ghost"} aria-pressed={motion === key} onClick={() => setMotion(key)} title={`${MOTION[key]} ms`}>
                {key}
              </Button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">
        {view === "list" ? <IssueList onOpen={open} /> : null}
        {view === "reader" ? <IssueReaderPage issue={issue} onOpen={open} onBack={() => setView("list")} /> : null}
        {view === "thread" ? <ThreadComposerView issue={issue} /> : null}
      </div>
    </div>
  );
}

/* ---------- Issues page (list) ---------- */

const INVOLVEMENT = { all: "Everyone", assigned: "Assigned to you", author: "Opened by you", mentions: "Mentioning you" } as const;
type Involvement = keyof typeof INVOLVEMENT;

function IssueList({ onOpen }: { onOpen: (number: number) => void }) {
  const [tab, setTab] = useState<"open" | "closed">("open");
  const [query, setQuery] = useState("");
  const [involvement, setInvolvement] = useState<Involvement>("all");
  const [labels, setLabels] = useState<string[]>([]);
  const [sort, setSort] = useState<"updated" | "created">("updated");
  const [order, setOrder] = useState<"asc" | "desc">("desc");
  const [selected, setSelected] = useState<number[]>([]);
  const [closing, setClosing] = useState<(typeof CLOSE_STATES)[number] | null>(null);
  const [importing, setImporting] = useState(false);
  const allLabels = [...new Map(ISSUES.flatMap((issue) => issue.labels).map((label) => [label.name, label])).values()];
  const SortIcon = order === "desc" ? ArrowDownWideNarrow : ArrowUpNarrowWide;
  const filtered = involvement !== "all" || labels.length > 0;
  const rows = ISSUES.filter((issue) => (tab === "open" ? issue.state === "open" : issue.state !== "open"))
    .filter((issue) => !query || issue.title.toLowerCase().includes(query.toLowerCase()))
    .filter((issue) => labels.every((name) => issue.labels.some((label) => label.name === name)))
    .filter((issue) => involvement === "all" || (involvement === "assigned" ? issue.assignees.includes("gecko0") : involvement === "author" ? issue.author === "gecko0" : false))
    .sort((a, b) => {
      const key = sort === "updated" ? "updatedAt" : "createdAt";
      return order === "desc" ? b[key] - a[key] : a[key] - b[key];
    });
  const changeTab = (next: "open" | "closed") => {
    setTab(next);
    setSelected([]);
  };

  return (
    <main className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">Issues</h1>
        <Button variant="outline" size="sm">
          Manage repositories
        </Button>
      </header>
      <div className="flex flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-5 py-6 md:px-8">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex gap-1" role="group" aria-label="Issue state">
              {(["open", "closed"] as const).map((name) => (
                <Button key={name} size="sm" variant={tab === name ? "secondary" : "ghost"} aria-pressed={tab === name} onClick={() => changeTab(name)}>
                  {name === "open" ? "Open" : "Closed"}
                  <span className="text-xs tabular-nums text-muted-foreground">{name === "open" ? OPEN_COUNT : CLOSED_COUNT}</span>
                </Button>
              ))}
            </div>
            <div className="flex w-full flex-wrap items-center gap-2">
              <SearchInput
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search issues"
                aria-label="Search issues"
                showClearButton={query !== ""}
                onClear={() => setQuery("")}
                className="min-w-56 flex-1"
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="settings" aria-label="Filter by repository">
                    All repositories
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-max">
                  <DropdownMenuRadioGroup value="all">
                    <DropdownMenuRadioItem value="all">All repositories</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="convoy">opensana/convoy</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="docs">opensana/convoy-docs</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="settings" aria-label="Filter by involvement">
                    Involves: {INVOLVEMENT[involvement]}
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-max">
                  <DropdownMenuRadioGroup value={involvement} onValueChange={(value) => setInvolvement(value as Involvement)}>
                    {(Object.keys(INVOLVEMENT) as Involvement[]).map((key) => (
                      <DropdownMenuRadioItem key={key} value={key}>
                        {INVOLVEMENT[key]}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="settings" aria-label="Filter by label">
                    {labels.length ? `Labels: ${labels.length}` : "All labels"}
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {allLabels.map((label) => (
                    <DropdownMenuCheckboxItem
                      key={label.name}
                      checked={labels.includes(label.name)}
                      onSelect={(event) => event.preventDefault()}
                      onCheckedChange={(checked) => setLabels(checked ? [...labels, label.name] : labels.filter((name) => name !== label.name))}
                    >
                      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: `#${label.color}` }} />
                      {label.name}
                    </DropdownMenuCheckboxItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="settings" aria-label="Sort issues" title={`Sort by ${sort === "created" ? "created on" : "last updated"}`}>
                    <SortIcon />
                    {order === "desc" ? "Newest" : "Oldest"}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={sort} onValueChange={(value) => setSort(value === "created" ? "created" : "updated")}>
                    <DropdownMenuRadioItem value="created">Created on</DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="updated">Last updated</DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>Order</DropdownMenuLabel>
                  <DropdownMenuRadioGroup value={order} onValueChange={(value) => setOrder(value === "asc" ? "asc" : "desc")}>
                    <DropdownMenuRadioItem value="asc">
                      <ArrowUpNarrowWide />
                      Oldest
                    </DropdownMenuRadioItem>
                    <DropdownMenuRadioItem value="desc">
                      <ArrowDownWideNarrow />
                      Newest
                    </DropdownMenuRadioItem>
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          {rows.length ? (
            <SettingsCatalogListFrame>
              {/* The PR list's BulkActionsBar: always shown, actions once something is selected. */}
              <div className="flex min-h-12 flex-wrap items-center gap-3 rounded-t-lg bg-muted/40 px-4 py-2">
                <Checkbox
                  aria-label="Select all visible issues"
                  checked={selected.length === rows.length ? true : selected.length ? "indeterminate" : false}
                  onCheckedChange={(checked) => setSelected(checked === true ? rows.map((issue) => issue.number) : [])}
                />
                <span className="text-xs font-medium">
                  {selected.length ? `${selected.length} of ${rows.length} selected` : `${rows.length} ${rows.length === 1 ? "issue" : "issues"}`}
                </span>
                {selected.length ? (
                  <div className="ml-auto flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setImporting(true)}>
                      <SquarePlus />
                      Import as tasks
                    </Button>
                    {tab === "open" ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button size="sm" variant="outline">
                            Close
                            <ChevronDown />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          {CLOSE_STATES.map((state) => (
                            <DropdownMenuItem key={state} onSelect={() => setClosing(state)}>
                              <IssueStateIcon state={state} />
                              {STATE_PRESENTATION[state].label}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
                      Clear
                    </Button>
                  </div>
                ) : null}
              </div>
              {rows.map((issue) => (
                <IssueRow
                  key={issue.number}
                  issue={issue}
                  showState={tab === "closed" || query !== ""}
                  selected={selected.includes(issue.number)}
                  onSelectedChange={(checked) => setSelected(checked ? [...selected, issue.number] : selected.filter((number) => number !== issue.number))}
                  onOpen={() => onOpen(issue.number)}
                />
              ))}
            </SettingsCatalogListFrame>
          ) : (
            <EmptyState
              icon={CircleDot}
              title={query || filtered ? "No matching issues" : tab === "open" ? "No open issues" : "No closed issues"}
              description={query || filtered ? "Nothing in the connected repositories matches these filters." : "Issues from the connected repositories show up here."}
              action={
                query || filtered ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setQuery("");
                      setInvolvement("all");
                      setLabels([]);
                    }}
                  >
                    Clear filters
                  </Button>
                ) : null
              }
            />
          )}
        </div>
      </div>
      <ImportDialog
        issues={ISSUES.filter((issue) => selected.includes(issue.number))}
        open={importing}
        onClose={() => setImporting(false)}
        onImported={() => setSelected([])}
      />
      <AlertDialog open={closing !== null} onOpenChange={(open) => !open && setClosing(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Close {selected.length} {selected.length === 1 ? "issue" : "issues"} as {closing === "not_planned" ? "not planned" : "completed"}?
            </AlertDialogTitle>
            <AlertDialogDescription>GitHub notifies everyone subscribed to them. You can reopen them later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (closing) announce(closing, "open", `${selected.length} ${selected.length === 1 ? "issue" : "issues"}`, () => undefined);
                setSelected([]);
              }}
            >
              Close {selected.length === 1 ? "issue" : "issues"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

/** Two lines: GitHub's data on the left, then three fixed slots: Convoy work, assignees, Start thread. */
function IssueRow({
  issue,
  showState,
  selected,
  onSelectedChange,
  onOpen,
}: {
  issue: Issue;
  /** Off on the Open tab, where every row is open. */
  showState: boolean;
  selected: boolean;
  onSelectedChange: (checked: boolean) => void;
  onOpen: () => void;
}) {
  const pr = issue.pullRequests[0];
  return (
    <div className={cn("relative flex items-center gap-3 p-4 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50", selected && "bg-accent/60")}>
      <Checkbox className="relative z-10 mt-0.5 self-start" aria-label={`Select issue #${issue.number}`} checked={selected} onCheckedChange={(checked) => onSelectedChange(checked === true)} />
      <span className="min-w-0 flex-1 space-y-1">
        <span className="flex min-w-0 items-center gap-1.5">
          {showState ? <IssueStateIcon state={issue.state} /> : null}
          <span className="flex min-w-0 items-baseline gap-1.5">
            <button
              type="button"
              onClick={onOpen}
              title={issue.title}
              className="truncate text-left text-sm font-medium after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {issue.title}
            </button>
            <ImportedRef issue={issue} />
          </span>
        </span>
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0">
            {issue.repository} #{issue.number} · {issue.author} · {formatCompactRelativeTime(issue.updatedAt)}
          </span>
          {issue.labels.length ? (
            <span className="hidden min-w-0 items-center gap-1 overflow-hidden sm:flex">
              {issue.labels.slice(0, 3).map((label) => (
                <LabelChip key={label.name} label={label} />
              ))}
            </span>
          ) : null}
          {issue.commentCount ? (
            <span className="shrink-0">
              · {issue.commentCount} {issue.commentCount === 1 ? "comment" : "comments"}
            </span>
          ) : null}
        </span>
      </span>
      {/* Packed against the action, no fixed columns: a missing item leaves no hole. */}
      <span className="relative z-10 flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
        <IssueThreadBadges issue={issue} />
        {pr ? (
          <span title={`Pull request #${pr.number} · ${pr.state}: ${pr.title}`} className="flex items-center gap-1">
            <PrIcon pr={pr} className="size-3.5" />#{pr.number}
          </span>
        ) : null}
        {issue.assignees.length ? (
          <span className="hidden -space-x-1 sm:flex" title={issue.assignees.join(", ")}>
            {issue.assignees.slice(0, 3).map((login) => (
              <Login key={login} login={login} />
            ))}
          </span>
        ) : null}
      </span>
      <Button variant="ghost" size="icon-sm" aria-label="Start thread" title="Start thread" className="relative z-10 shrink-0">
        <MessageSquarePlus />
      </Button>
    </div>
  );
}

/* ---------- Issue reader ---------- */

function IssueReaderPage({ issue, onOpen, onBack }: { issue: Issue; onOpen: (number: number) => void; onBack: () => void }) {
  return (
    <main className="flex h-full min-h-0 flex-col md:flex-row">
      <IssueBrowser current={issue.number} onOpen={onOpen} onBack={onBack} />
      <IssueReader key={issue.number} issue={issue} onBack={onBack} />
    </main>
  );
}

/** Same card rows as the PR browser's BrowserRow: number, title, time, then repository and threads. */
function IssueBrowser({ current, onOpen, onBack }: { current: number; onOpen: (number: number) => void; onBack: () => void }) {
  const [query, setQuery] = useState("");
  const currentClosed = ISSUES.find((issue) => issue.number === current)?.state !== "open";
  const row = (issue: Issue) => {
    const selected = issue.number === current;
    return (
      <div
        key={issue.number}
        className={cn("relative mb-1 rounded-lg bg-muted/50 transition-colors hover:bg-muted", selected && "bg-primary/10 ring-1 ring-primary/20 ring-inset hover:bg-primary/10")}
      >
        <div className="px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2">
            {issue.state === "open" ? null : <IssueStateIcon state={issue.state} className="size-3.5" />}
            <span className="shrink-0 font-mono text-xs font-medium text-muted-foreground">#{issue.number}</span>
            <span className="flex min-w-0 items-baseline gap-2">
              <button
                type="button"
                onClick={() => onOpen(issue.number)}
                aria-current={selected ? "page" : undefined}
                title={issue.title}
                className="min-w-0 truncate text-left text-sm leading-5 font-medium after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
              >
                {issue.title}
              </button>
              <ImportedRef issue={issue} />
            </span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground/70">{formatRelativeTime(issue.updatedAt)}</span>
          </div>
          <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground/70">
            <span className="min-w-0 truncate">{issue.repository}</span>
            <span className="ml-auto flex shrink-0 items-center gap-1.5">
              <IssueThreadBadges issue={issue} />
            </span>
          </div>
        </div>
      </div>
    );
  };
  // A search spans every state, as in the PR browser.
  const needle = query.trim().toLowerCase().replace(/^#/, "");
  const matches = ISSUES.filter((issue) => issue.title.toLowerCase().includes(needle) || String(issue.number).startsWith(needle));
  return (
    <aside aria-label="Issue browser" className="hidden w-80 shrink-0 flex-col border-r md:flex">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3">
        <Button variant="ghost" size="icon-sm" aria-label="Back to issues" title="Back to issues" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <span className="flex-1 text-sm font-medium">Issues</span>
        <Button variant="ghost" size="icon-sm" aria-label="Filter issues" title="Filter issues" className="text-muted-foreground">
          <ListFilter />
        </Button>
      </header>
      <div className="flex h-[41px] shrink-0 items-center border-b px-1 [&_[data-slot=dropdown-search-input-wrapper]]:w-full [&_[data-slot=dropdown-search-input-wrapper]]:p-0">
        <DropdownSearchInput
          aria-label="Search issues"
          placeholder="Search issues…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          showClearButton={query !== ""}
          onClear={() => setQuery("")}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {query ? (
          <div className="px-2 pt-2">{matches.length ? matches.map(row) : <p className="p-3 text-sm text-muted-foreground">No matching issues</p>}</div>
        ) : (
          <>
            <div className="px-2 pt-2">{ISSUES.filter((issue) => issue.state === "open").map(row)}</div>
            {/* ponytail: a second storage key forces Closed open while a closed issue is current; production owns the section state. */}
            <ThreadCollapsibleSection
              key={currentClosed ? "current" : "rest"}
              label="Closed"
              storageKey={`playground:issue-browser-section:Closed${currentClosed ? ":current" : ""}`}
              defaultCollapsed={!currentClosed}
              compactLayout={false}
            >
              <div className="px-2">{ISSUES.filter((issue) => issue.state !== "open").map(row)}</div>
            </ThreadCollapsibleSection>
          </>
        )}
      </div>
    </aside>
  );
}

function IssueReader({ issue, onBack }: { issue: Issue; onBack: () => void }) {
  const [state, setStateValue] = useState<IssueState>(issue.state);
  const setState = (next: IssueState) => {
    const previous = state;
    if (next === previous) return;
    setStateValue(next);
    announce(next, previous, `#${issue.number}`, () => setStateValue(previous));
  };
  const view = { ...issue, state };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* A breadcrumb, as in Linear: the title shows once, in the page. */}
      <header className="@container/issue-header flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <Button variant="ghost" size="icon-sm" aria-label="Back to issues" title="Back to issues" className="-ml-2 md:hidden" onClick={onBack}>
          <ArrowLeft />
        </Button>
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
          <button type="button" onClick={onBack} className="shrink-0 cursor-pointer text-muted-foreground hover:text-foreground">
            Issues
          </button>
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="hidden shrink-0 text-muted-foreground @md/issue-header:inline">{issue.repository}</span>
          <ChevronRight className="hidden size-3.5 shrink-0 text-muted-foreground @md/issue-header:block" />
          <span aria-current="page" className="flex shrink-0 items-center gap-1.5 font-medium">
            <IssueStateIcon state={state} className="size-3.5" />#{issue.number}
          </span>
        </nav>
        {state === "open" ? (
          <div className="flex">
            <Button variant="outline" size="sm" className="rounded-r-none border-r-0" onClick={() => setState("completed")} aria-label="Close as completed" title="Close as completed">
              <CircleCheck className="text-violet-600 dark:text-violet-300/90" />
              <span className="hidden @xl/issue-header:inline">Close issue</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon-sm" className="rounded-l-none" aria-label="Close as">
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {CLOSE_STATES.map((key) => (
                  <DropdownMenuItem key={key} onSelect={() => setState(key)}>
                    <IssueStateIcon state={key} />
                    {STATE_PRESENTATION[key].label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setState("open")} aria-label="Reopen issue" title="Reopen issue">
            <CircleDot className="text-success" />
            <span className="hidden @xl/issue-header:inline">Reopen</span>
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Refresh from GitHub" title="Refresh from GitHub">
          <RefreshCw />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Open on GitHub" title="Open on GitHub">
          <ArrowUpRight />
        </Button>
      </header>
      <div className="@container min-h-0 flex-1 overflow-auto">
        <IssueOverview issue={view} onStateChange={setState} />
      </div>
    </div>
  );
}

/** Linear's card edge: a faint light border inside a 1px dark ring (dark mode), so a block sits in the page without a hard line. */
const RIM = "edge-quiet";
function Property({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h3 className="flex h-5 items-center justify-between text-sm text-muted-foreground">
        {label}
        {action}
      </h3>
      {children}
    </div>
  );
}

const SIDE_ROW = "-mx-1.5 flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 hover:bg-muted/50";
const EmptyValue = () => <span className="flex h-7 items-center text-muted-foreground">None</span>;

/** The real sidebar's add button: ghost icon-sm at size-7, as AssigneesButton. Spreads the rest, so it can be a menu trigger. */
function PropertyButton({ icon, label, ...props }: { icon: ReactNode; label: string } & ComponentProps<typeof Button>) {
  return (
    <Button variant="ghost" size="icon-sm" aria-label={label} title={label} className="-my-1.5 size-7 text-muted-foreground [&_svg]:size-3.5" {...props}>
      {icon}
    </Button>
  );
}

/** One menu for both ways a task meets an issue: import the issue, or link a task that exists. Link is a stub. */
function TaskMenu({ issue, trigger }: { issue: Issue; trigger: ReactNode }) {
  const [importing, setImporting] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setImporting(true)}>
            <SquarePlus />
            Import as task
          </DropdownMenuItem>
          <DropdownMenuItem>
            <Link2 />
            Link existing task
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ImportDialog issues={[issue]} open={importing} onClose={() => setImporting(false)} />
    </>
  );
}

/** Fixture Lists; the first is the project's default. */
const LISTS = ["Inbox", "Now", "Next", "Followups"];

/** Asks only for the List (docs/specs/github-issues.md#import-as-task); everything else comes from the issue. */
function ImportDialog({ issues, open, onClose, onImported }: { issues: Issue[]; open: boolean; onClose: () => void; onImported?: () => void }) {
  const [list, setList] = useState(LISTS[0]);
  const what = issues.length === 1 ? `#${issues[0].number}` : `${issues.length} issues`;
  return (
    <ConfirmDialog
      open={open}
      onClose={onClose}
      size="sm"
      title={issues.length === 1 ? "Import as task" : `Import ${issues.length} issues as tasks`}
      description="Title, body and labels come along. GitHub gets the convoy label and a comment linking back."
      confirm={{
        label: "Import",
        onClick: () => {
          toast.success(`Imported ${what} into ${list}`);
          onImported?.();
        },
      }}
    >
      <Select value={list} onValueChange={setList}>
        <SelectTrigger aria-label="List" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {LISTS.map((name, index) => (
            <SelectItem key={name} value={name}>
              {name}
              {index === 0 ? <span className="text-muted-foreground">Default</span> : null}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ConfirmDialog>
  );
}

/** `chip` is the task sidebar's StatusBadge look; the narrow pane passes its own badge classes. */
function StatusSelect({ state, onChange, className }: { state: IssueState; onChange: (state: IssueState) => void; className?: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn("flex cursor-pointer items-center gap-2 text-sm hover:opacity-80", className)}
        aria-label={`Status: ${STATE_PRESENTATION[state].label}`}
      >
        {className ? (
          <>
            <IssueStateIcon state={state} />
            {STATE_PRESENTATION[state].label}
          </>
        ) : (
          <span className={CHIP}>
            <IssueStateIcon state={state} className="size-3" />
            {STATE_PRESENTATION[state].label}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuRadioGroup value={state} onValueChange={(value) => onChange(value as IssueState)}>
          {(Object.keys(STATE_PRESENTATION) as IssueState[]).map((key) => (
            <DropdownMenuRadioItem key={key} value={key}>
              <IssueStateIcon state={key} />
              {STATE_PRESENTATION[key].label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SummaryItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </span>
  );
}

/** GitHub's markdown headings sit near the title's size; here they drop to body size so the title stays the one big line. */
const QUIET_HEADINGS = "[&_:is(h1,h2,h3,h4,h5,h6)]:mt-5! [&_:is(h1,h2,h3,h4,h5,h6)]:mb-1.5! [&_:is(h1,h2,h3,h4,h5,h6)]:text-sm! [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold!";

/** The real thread card, on the quiet surface. */
const QUIET_THREAD_CARDS =
  "[&_[data-timeline-thread-card]]:mx-0 [&_[data-timeline-thread-card]>div]:edge-quiet [&_[data-timeline-thread-card]>div:hover]:bg-muted/50";

function IssueOverview({ issue, onStateChange }: { issue: Issue; onStateChange: (state: IssueState) => void }) {
  const [sources, setSources] = useState<TimelineSources>({ comments: true, threads: true, activity: true });
  const [sort, setSort] = useState<"asc" | "desc">("desc");
  const [mode, setMode] = useState<ComposerMode>("thread");
  const [focusKey, setFocusKey] = useState(0);
  const compose = (next: ComposerMode) => {
    setMode(next);
    setFocusKey((key) => key + 1);
  };
  const composer = <IssueComposer issue={issue} mode={mode} onModeChange={compose} focusKey={focusKey} />;
  const entries = [
    ...(sources.activity
      ? [
          { kind: "activity" as const, key: "opened", at: issue.createdAt, text: `${issue.author} opened this issue`, icon: <CircleDot className="size-3.5 text-success" /> },
          ...issue.events.map((event) => ({ kind: "activity" as const, key: event.id, at: event.at, text: event.text, icon: EVENT_ICONS[event.kind] })),
        ]
      : []),
    ...(sources.comments ? issue.comments.map((comment) => ({ kind: "comment" as const, key: `c${comment.id}`, at: comment.at, comment })) : []),
    ...(sources.threads ? issue.threads.map((thread) => ({ kind: "thread" as const, key: thread.threadId, at: thread.createdAt, thread })) : []),
  ].sort((a, b) => (sort === "asc" ? a.at - b.at : b.at - a.at));
  const blocks: (typeof entries)[] = [];
  for (const entry of entries) {
    const last = blocks.at(-1);
    if (entry.kind === "activity" && last?.[0].kind === "activity") last.push(entry);
    else blocks.push([entry]);
  }
  const untracked = issue.tasks.length === 0;

  return (
    <div className="mx-auto grid w-full max-w-6xl gap-12 px-4 pt-4 pb-6 @xl:px-8 @xl:pt-12 @4xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        {/* Too narrow for the properties column: Status moves beside the title and the rest into the summary row, as on the PR Overview. */}
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-xl font-semibold">
            {issue.title} <span className="font-normal text-muted-foreground">#{issue.number}</span>
          </h2>
          <StatusSelect
            state={issue.state}
            onChange={onStateChange}
            className={cn(badgeVariants({ variant: "outline" }), "h-7 shrink-0 gap-1.5 px-2.5 text-sm hover:bg-accent @4xl:hidden")}
          />
        </div>
        <section aria-label="Issue summary" className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs empty:hidden @4xl:hidden">
          <SummaryItem label="Task">
            {untracked ? (
              <TaskMenu
                issue={issue}
                trigger={
                  <button type="button" className="flex cursor-pointer items-center gap-0.5 hover:text-foreground">
                    Add
                    <ChevronDown className="size-3" />
                  </button>
                }
              />
            ) : (
              issue.tasks.map((task) => <TaskLink key={task.refId} task={task} />)
            )}
          </SummaryItem>
          {issue.pullRequests.length ? (
            <SummaryItem label="Pull requests">
              {issue.pullRequests.map((pr) => (
                <AppLink key={pr.number} href={appRoute.projectPullRequest(ORG, PROJECT, issue.repository, pr.number)} title={pr.title} className="flex items-center gap-1 hover:underline">
                  <PrIcon pr={pr} className="size-3.5" />#{pr.number}
                </AppLink>
              ))}
            </SummaryItem>
          ) : null}
          {issue.assignees.length ? <SummaryItem label="Assignees">{issue.assignees.join(", ")}</SummaryItem> : null}
          {issue.labels.length ? (
            <SummaryItem label="Labels">
              {issue.labels.map((label) => (
                <LabelChip key={label.name} label={label} />
              ))}
            </SummaryItem>
          ) : null}
          {issue.milestone ? <SummaryItem label="Milestone">{issue.milestone}</SummaryItem> : null}
          {issue.subIssues ? (
            <SummaryItem label="Sub-issues">
              <a href="#" className="tabular-nums hover:underline">
                {issue.subIssues.done}/{issue.subIssues.total} done
              </a>
            </SummaryItem>
          ) : null}
        </section>
        <section aria-label="Description" className={cn("mt-6 min-h-40", QUIET_HEADINGS)}>
          <GithubMarkdown>{issue.body}</GithubMarkdown>
        </section>
        <section aria-label="Activity" className="group/activity mt-10 border-t border-border/50 pt-4">
          {/* The open thread tray reaches into the header without covering it, so the header fades out rather than poke out above it. The comment tray stays below it. */}
          <div
            className={cn(
              "-mx-4 transition-opacity duration-(--composer-ms)",
              sort === "desc" && "group-has-[[data-composer-open]]/activity:pointer-events-none group-has-[[data-composer-open]]/activity:opacity-0"
            )}
          >
            <TimelineHeader sources={sources} sortDirection={sort} onToggleSource={(source, enabled) => setSources({ ...sources, [source]: enabled })} onSortDirectionChange={setSort} hasThreadSource />
          </div>
          {sort === "desc" ? composer : null}
          {!sources.comments && !sources.threads && !sources.activity ? <p className="py-3 text-sm text-muted-foreground">Every source is hidden. Turn one on in the filter.</p> : null}
          <div className={QUIET_THREAD_CARDS}>
            {blocks.map((block) => {
              const first = block[0];
              if (first.kind === "thread") return <TimelineThreadRowCard key={first.key} thread={first.thread} organizationSlug={ORG} projectAlias={PROJECT} />;
              if (first.kind === "comment") {
                return (
                  <CommentCard key={first.key} comment={first.comment} />
                );
              }
              return (
                <div key={first.key} className="relative py-1 pl-8">
                  <span aria-hidden className="absolute top-4 bottom-4 left-[13px] w-px bg-border/60" />
                  {block.map((entry) =>
                    entry.kind === "activity" ? (
                      <div key={entry.key} className="flex items-start gap-2 py-1.5">
                        <span className="absolute left-1 flex size-5 items-center justify-center bg-background text-muted-foreground">{entry.icon}</span>
                        <p className="text-sm leading-5 text-muted-foreground">
                          {entry.text}
                          <span className="text-xs whitespace-nowrap"> · {ago(entry.at)}</span>
                        </p>
                      </div>
                    ) : null
                  )}
                </div>
              );
            })}
          </div>
          {sort === "asc" ? composer : null}
        </section>
      </div>
      <aside aria-label="Issue properties" className="hidden space-y-6 text-sm @4xl:block">
        <Property label="Status">
          <StatusSelect state={issue.state} onChange={onStateChange} />
        </Property>
        <Property label="Threads" action={<PropertyButton icon={<Plus />} label="Start thread" onClick={() => compose("thread")} />}>
          {issue.threads.length ? (
            issue.threads.map((thread) => (
              <AppLink
                key={thread.threadId}
                href={appRoute.projectThreadDetail(ORG, PROJECT, thread.threadId)}
                title={`${THREAD_STATUS_META[thread.status].label}: ${thread.title}`}
                className={SIDE_ROW}
              >
                <ThreadStatusIndicator status={thread.status} isDone={thread.isDone} showDoneCheck resting="placeholder" className="flex size-4 shrink-0 items-center justify-center" />
                <span className="min-w-0 truncate">{thread.title}</span>
              </AppLink>
            ))
          ) : (
            <EmptyValue />
          )}
        </Property>
        <Property label="Tasks" action={untracked ? <TaskMenu issue={issue} trigger={<PropertyButton icon={<Plus />} label="Add task" />} /> : undefined}>
          {issue.tasks.length ? issue.tasks.map((task) => <TaskLink key={task.refId} task={task} withName className={SIDE_ROW} />) : <EmptyValue />}
        </Property>
        <Property label="Pull requests">
          {issue.pullRequests.length ? (
            issue.pullRequests.map((pr) => (
              <AppLink key={pr.number} href={appRoute.projectPullRequest(ORG, PROJECT, issue.repository, pr.number)} title={`#${pr.number} ${pr.title} (${pr.state})`} className={SIDE_ROW}>
                <PrIcon pr={pr} />
                <span className="min-w-0 flex-1 truncate">{pr.title}</span>
                <span className="shrink-0 font-mono text-xs text-muted-foreground">#{pr.number}</span>
              </AppLink>
            ))
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">A PR whose description says &quot;Fixes #{issue.number}&quot; shows up here.</p>
          )}
        </Property>
        <Property label="Assignees" action={<PropertyButton icon={<UserPlus />} label="Edit assignees" />}>
          {issue.assignees.length ? (
            issue.assignees.map((login) => (
              <span key={login} className="flex h-7 items-center gap-2">
                <Login login={login} />
                {login}
              </span>
            ))
          ) : (
            <EmptyValue />
          )}
        </Property>
        <Property label="Labels" action={<PropertyButton icon={<Tag />} label="Edit labels" />}>
          {issue.labels.length ? (
            <div className="flex flex-wrap gap-1">
              {issue.labels.map((label) => (
                <LabelChip key={label.name} label={label} />
              ))}
            </div>
          ) : (
            <EmptyValue />
          )}
        </Property>
        {issue.milestone ? <Property label="Milestone">{issue.milestone}</Property> : null}
        {issue.subIssues ? (
          <Property label="Sub-issues">
            <a href="#" title="Open sub-issues on GitHub" className={SIDE_ROW}>
              <span
                role="progressbar"
                aria-label="Sub-issues done"
                aria-valuemin={0}
                aria-valuemax={issue.subIssues.total}
                aria-valuenow={issue.subIssues.done}
                className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
              >
                <span className="block h-full bg-success" style={{ width: `${(issue.subIssues.done / issue.subIssues.total) * 100}%` }} />
              </span>
              <span className="text-xs tabular-nums text-muted-foreground">
                {issue.subIssues.done}/{issue.subIssues.total}
              </span>
              <ArrowUpRight className="size-3.5 text-muted-foreground" />
            </a>
          </Property>
        ) : null}
      </aside>
    </div>
  );
}

function CommentCard({ comment }: { comment: Issue["comments"][number] }) {
  return (
    <article className="group py-3 pl-1">
      <header className="mb-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <Login login={comment.author} />
        <span className="text-sm font-medium text-foreground">{comment.author}</span>
        <a href="#" className="hover:underline">
          {ago(comment.at)}
        </a>
        <Button variant="ghost" size="icon" aria-label="Comment actions" className="-my-1 ml-auto size-6 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100">
          <MoreHorizontal className="size-4" />
        </Button>
      </header>
      <GithubMarkdown>{comment.body}</GithubMarkdown>
    </article>
  );
}

const EVENT_ICONS: Record<Issue["events"][number]["kind"], ReactNode> = {
  labeled: <Tag className="size-3.5" />,
  assigned: <UserPlus className="size-3.5" />,
  referenced: <GitPullRequest className="size-3.5" />,
  closed: <CircleCheck className="size-3.5" />,
  reopened: <CircleDot className="size-3.5" />,
  task: <ListChecks className="size-3.5" />,
};

type ComposerMode = "thread" | "comment";

/** A ThreadComposer top-bar chip (machine, worktree, agent, workflow). */
function BarChip({ icon: Icon, children }: { icon: typeof Plus; children: ReactNode }) {
  return (
    <button type="button" className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground">
      <Icon className="size-3.5 shrink-0 opacity-70" />
      <span className="truncate">{children}</span>
      <ChevronDown className="size-3 shrink-0 opacity-60" />
    </button>
  );
}

/**
 * Stand-in for the PR composer, reshaped: the mode line sits on top, and at rest the input is a single quiet line.
 * Focus slides the context out around it without moving it: the top tray rises from behind its top edge (over the
 * mode line), the bottom tray unfolds below. Both sides stay mounted with their own drafts.
 */
function IssueComposer({ issue, mode, onModeChange, focusKey }: { issue: Issue; mode: ComposerMode; onModeChange: (mode: ComposerMode) => void; focusKey: number }) {
  const [drafts, setDrafts] = useState<Record<ComposerMode, string>>({ thread: "", comment: "" });
  const [focused, setFocused] = useState(false);
  // A draft keeps the composer open after blur, so the text never hides behind the one-line input.
  const open = focused || drafts[mode] !== "";
  const inputs = useRef<Partial<Record<ComposerMode, HTMLTextAreaElement | null>>>({});
  useEffect(() => {
    if (focusKey) inputs.current[mode]?.focus();
  }, [focusKey, mode]);
  // A click on a tray control must not take focus out of the input (Safari doesn't focus buttons on click).
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();
  const attach = (
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Attach files" title="Attach files" className="text-muted-foreground">
      <Paperclip />
    </Button>
  );

  return (
    <div
      data-composer-open={(open && mode === "thread") || undefined}
      className="relative py-3"
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      {/* Mode buttons hand focus straight to the input, so the rising tray can't land on a button mid-click. */}
      <div role="group" aria-label="Composer" className="flex items-center gap-5 pl-1.5" onMouseDown={keepFocus}>
        <ModeButton icon={MessageSquareMore} label="Start a thread" active={mode === "thread"} onClick={() => onModeChange("thread")} />
        <ModeButton icon={MessageSquare} label="Add comment" active={mode === "comment"} onClick={() => onModeChange("comment")} />
      </div>
      <div className="relative mt-1">
        {/* Top tray: clipped to the space above the input, so it rises out from behind the input's top edge. */}
        <div className="pointer-events-none absolute -inset-x-px bottom-full z-10 overflow-hidden px-px pt-px" onMouseDown={keepFocus}>
          <div
            inert={!open}
            className={cn(
              "transition-transform duration-(--composer-ms) ease-out dark:shadow-[-1px_0_0_0_rgb(0_0_0/0.35),1px_0_0_0_rgb(0_0_0/0.35),0_-1px_0_0_rgb(0_0_0/0.35)]",
              mode === "thread" ? "rounded-t-xl" : "rounded-t-lg",
              open ? "pointer-events-auto translate-y-0" : "translate-y-full"
            )}
          >
            {mode === "thread" ? (
              <>
                <div className="flex items-center gap-1 overflow-hidden rounded-t-xl border border-b-0 border-border/50 bg-muted px-1.5 pt-1 pb-1">
                  <BarChip icon={Monitor}>gecko0-mbp · convoy</BarChip>
                  <BarChip icon={GitBranch}>Worktree from main</BarChip>
                  <BarChip icon={Bot}>Default agent</BarChip>
                  <BarChip icon={Workflow}>No workflow</BarChip>
                </div>
                <div className="flex flex-wrap gap-1.5 border-x border-border/50 bg-card px-3 pt-2.5 pb-1">
                  <IssuePill issue={issue} />
                </div>
              </>
            ) : (
              <div className="flex items-center gap-1.5 rounded-t-lg border border-b-0 border-border/50 bg-card px-3 pt-3 pb-0.5 text-xs text-muted-foreground">
                <Github className="size-3.5" />
                Comments on GitHub as gecko0
              </div>
            )}
          </div>
        </div>
        {(["thread", "comment"] as const).map((key) => (
          <div
            key={key}
            className={cn(
              "border border-border/50 bg-card transition-[border-radius,box-shadow] duration-(--composer-ms)",
              open
                ? "rounded-b-lg border-t-transparent dark:shadow-[-1px_0_0_0_rgb(0_0_0/0.35),1px_0_0_0_rgb(0_0_0/0.35),0_1px_0_0_rgb(0_0_0/0.35)]"
                : cn("rounded-lg", RIM),
              mode === key ? "block" : "hidden"
            )}
          >
            <textarea
              ref={(element) => {
                inputs.current[key] = element;
              }}
              rows={1}
              aria-label={key === "thread" ? "Thread prompt" : "GitHub comment"}
              value={drafts[key]}
              onChange={(event) => setDrafts({ ...drafts, [key]: event.target.value })}
              className={cn(
                "block w-full resize-none bg-transparent px-3 py-2.5 text-sm outline-none transition-[min-height] duration-(--composer-ms) placeholder:text-muted-foreground",
                open ? "min-h-[72px]" : "min-h-10"
              )}
              placeholder={key === "thread" ? "Start a new thread..." : "Leave a comment..."}
            />
            {/* Bottom tray: unfolds below the input. */}
            <div className={cn("grid transition-[grid-template-rows] duration-(--composer-ms) ease-out", open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")} onMouseDown={keepFocus}>
              <div className="min-h-0 overflow-hidden">
                <div inert={!open} className="flex items-center gap-1 px-2 pb-2">
                  {key === "thread" ? (
                    <>
                      {attach}
                      <BarChip icon={Bot}>Claude Code</BarChip>
                      <BarChip icon={Sparkles}>Opus 5.5</BarChip>
                      <BarChip icon={Gauge}>High</BarChip>
                      <BarChip icon={ListChecks}>Build</BarChip>
                    </>
                  ) : null}
                  {/* Comment mode copies CommentInput: a faint attach beside Send, and its return-arrow Send. */}
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {key === "comment" ? <span className="opacity-50 hover:opacity-100">{attach}</span> : null}
                    <Button type="button" size="icon-sm" disabled={!drafts[key].trim()} aria-label={key === "thread" ? "Start thread" : "Send comment"} title={key === "thread" ? "Start thread" : "Send comment"}>
                      {key === "thread" ? <ArrowUp /> : <CornerDownLeft />}
                    </Button>
                  </span>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ModeButton({ icon: Icon, label, active, onClick }: { icon: typeof MessageSquare; label: string; active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("flex cursor-pointer items-center gap-2 py-1 text-sm transition-colors", active ? "text-foreground" : "text-muted-foreground hover:text-foreground")}
    >
      <Icon className="size-4 shrink-0" />
      {label}
    </button>
  );
}

function IssuePill({ issue, onRemove }: { issue: Issue; onRemove?: () => void }) {
  return (
    <Pill className="max-w-[280px]" title={`#${issue.number} ${issue.title} · ${issue.repository}`}>
      <PillContent>
        <IssueStateIcon state={issue.state} />
        <span className="shrink-0 font-medium">#{issue.number}</span>
        <PillText className="text-muted-foreground">{issue.title}</PillText>
      </PillContent>
      {onRemove ? <PillAction onClick={onRemove} aria-label={`Remove #${issue.number}`} /> : null}
    </Pill>
  );
}

/** Inside a sentence: glyph and number only, the title in the tooltip. */
function IssueChip({ issue }: { issue: Issue }) {
  return (
    <a
      href="#"
      title={`#${issue.number} ${issue.title} · ${issue.repository}`}
      className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 align-baseline text-sm font-medium hover:bg-muted/70"
    >
      <IssueStateIcon state={issue.state} className="size-3.5 self-center" />#{issue.number}
    </a>
  );
}

/* ---------- In a thread ---------- */

function ThreadComposerView({ issue }: { issue: Issue }) {
  const [attached, setAttached] = useState(true);
  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-6 overflow-y-auto px-6 py-10">
      <section className="space-y-2">
        <h2 className="text-sm font-medium">New thread, opened from the issue&apos;s Start thread</h2>
        <div className="rounded-xl border bg-card shadow-xs">
          {attached ? (
            <div className="flex flex-wrap gap-1.5 px-3 pt-3">
              <IssuePill issue={issue} onRemove={() => setAttached(false)} />
            </div>
          ) : null}
          <textarea
            aria-label="Thread prompt"
            defaultValue={`Fix ${issue.repository}#${issue.number}. Open a PR that closes it.`}
            className="block min-h-[96px] w-full resize-none bg-transparent p-3 text-sm outline-none"
          />
          <div className="flex items-center justify-between gap-2 px-3 pb-3 text-xs text-muted-foreground">
            <span>Claude Code · gecko0-mbp · worktree</span>
            <Button size="icon-sm" aria-label="Send" title="Send">
              <SendHorizontal />
            </Button>
          </div>
        </div>
        {!attached ? (
          <Button size="xs" variant="ghost" onClick={() => setAttached(true)}>
            Re-attach #{issue.number}
          </Button>
        ) : null}
      </section>
      <section className="space-y-2">
        <h2 className="text-sm font-medium">Issue link in an agent reply</h2>
        <div className="rounded-lg border p-4 text-sm leading-6">
          Pushed the fix in #486. It closes <IssueChip issue={issue} /> once merged.
        </div>
      </section>
      <section className="space-y-2 rounded-lg border border-dashed p-4">
        <h2 className="text-xs font-medium text-muted-foreground">Mockup note, not UI: what the agent receives</h2>
        <pre className="overflow-x-auto font-mono text-xs leading-5 whitespace-pre-wrap text-muted-foreground">
          {[
            `Attached GitHub issue: ${issue.repository}#${issue.number} — ${issue.title}`,
            `Read it with: convoy issues view ${issue.repository}#${issue.number} --comments`,
            "",
            `Fix ${issue.repository}#${issue.number}. Open a PR that closes it.`,
          ].join("\n")}
        </pre>
        <p className="text-xs text-muted-foreground">
          As with attached PRs, the prompt carries the reference, not the body. The thread then shows under the issue&apos;s Threads, and the PR it
          opens (&quot;Fixes #{issue.number}&quot;) under Linked pull requests.
        </p>
      </section>
    </div>
  );
}
