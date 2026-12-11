"use client";

import { useState } from "react";
import { ArrowLeft, ChevronRight, UserRound } from "lucide-react";
import { PullRequestStateIcon } from "@/components/blocks/integrations";
import { AgentThreadWorkBadges } from "@/components/blocks/tasks/agent-thread-work/agent-thread-work-cell";
import type { Id } from "@/convex/_generated/dataModel";
import type { TaskAgentThreadWorkStatus } from "@/lib/tasks/types";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
// eslint-disable-next-line no-restricted-imports -- playground only; the real state glyph.
import { IssueStateIcon } from "@/components/blocks/integrations/github/issues/issue-overview";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type Label = { name: string; color: string };
type Issue = {
  number: number;
  title: string;
  updated: string;
  labels: Label[];
  assignees: string[];
  task?: string;
  pr?: { state: "open" | "merged"; draft: boolean };
  threads?: TaskAgentThreadWorkStatus[];
};

const CONVOY = { name: "convoy", color: "7c5cff" };
const BUG = { name: "bug", color: "d73a4a" };
const REPO = "opensana-sandbox";

const ISSUES: Issue[] = [
  { number: 8, title: "Rename syncRepository target kinds", updated: "5m", labels: [CONVOY], assignees: [], task: "OS-1017", threads: ["streaming"] },
  { number: 4, title: "Docs: explain the reconcile cron", updated: "21h", labels: [{ name: "documentation", color: "0075ca" }, { name: "good first issue", color: "7057ff" }, CONVOY], assignees: [] },
  { number: 3, title: "Add CSV export to the tasks table", updated: "21h", labels: [{ name: "enhancement", color: "a2eeef" }, CONVOY], assignees: [], pr: { state: "open", draft: true } },
  { number: 5, title: "Crash when a webhook arrives before the first import finishes, leaving the repository stuck in syncing", updated: "21h", labels: [BUG, { name: "backend", color: "1d00ff" }, CONVOY], assignees: ["gecko0"], threads: ["completed", "waiting_input"] },
  { number: 2, title: "Search box loses focus after clearing filters", updated: "21h", labels: [BUG, { name: "ui", color: "1f6feb" }, { name: "p1", color: "b60205" }, CONVOY], assignees: ["gecko0", "mira"], pr: { state: "merged", draft: false } },
  { number: 9, title: "Flaky activity test on a 200 ms timer", updated: "22h", labels: [BUG, { name: "help wanted", color: "008672" }, { name: "good first issue", color: "7057ff" }, CONVOY, { name: "p2", color: "fbca04" }, { name: "tests", color: "bfd4f2" }], assignees: ["gecko0"] },
];

function Labels({ labels, shown = 3 }: { labels: Label[]; shown?: number }) {
  const rest = labels.slice(shown);
  return (
    <span className="flex min-w-0 items-center gap-2.5 overflow-hidden">
      {labels.slice(0, shown).map((label) => (
        <span key={label.name} className="flex shrink-0 items-center gap-1">
          <span className="size-2 rounded-full" style={{ backgroundColor: `#${label.color}` }} />
          {label.name}
        </span>
      ))}
      {rest.length ? <span title={rest.map((label) => label.name).join(", ")}>+{rest.length}</span> : null}
    </span>
  );
}

/** Threads, PR and assignees packed against the right edge; a dashed avatar stands in for no assignees. */
function Trailing({ issue }: { issue: Issue }) {
  return (
    <span className="flex shrink-0 items-center gap-3 max-sm:hidden">
      {issue.threads ? <AgentThreadWorkBadges entries={issue.threads.map((status, at) => ({ threadId: `t${at}` as Id<"cliThreads">, cliType: "claude", status }))} /> : null}
      {issue.pr ? <PullRequestStateIcon pr={issue.pr} /> : null}
      {issue.assignees.length ? (
        <span className="flex -space-x-1.5" title={`Assigned to ${issue.assignees.join(", ")}`}>
          {issue.assignees.slice(0, 3).map((login) => (
            <Avatar key={login} className="size-6 ring-2 ring-background">
              <AvatarFallback className="text-[10px]">{login.slice(0, 2).toUpperCase()}</AvatarFallback>
            </Avatar>
          ))}
        </span>
      ) : (
        // Holds the avatar's place, so the PR and threads sit at the same spot on every row.
        <span title="No assignees" className="flex size-6 items-center justify-center rounded-full border border-dashed border-muted-foreground/40 text-muted-foreground/60">
          <UserRound className="size-3.5" />
        </span>
      )}
    </span>
  );
}

function IssueRow({ issue, manyRepos, selected, onSelect }: { issue: Issue; manyRepos: boolean; selected: boolean; onSelect: (on: boolean) => void }) {
  return (
    <div className={cn("group relative flex items-center gap-3 px-4 py-3 transition-colors last:rounded-b-lg hover:bg-muted/50", selected && "bg-accent/60")}>
      {/* The state glyph sits on the title line; hover or selection swaps it for the checkbox. */}
      <span className="relative z-10 mt-0.5 grid size-4 shrink-0 self-start place-items-center">
        <IssueStateIcon state="open" className={cn("col-start-1 row-start-1 group-hover:invisible group-focus-within:invisible", selected && "invisible")} />
        <Checkbox
          className={cn("col-start-1 row-start-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100", selected && "opacity-100")}
          checked={selected}
          onCheckedChange={(on) => onSelect(on === true)}
          aria-label={`Select issue #${issue.number}`}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex min-w-0 items-baseline gap-1.5">
          <a
            href="#"
            onClick={(event) => event.preventDefault()}
            title={issue.title}
            className="min-w-0 truncate text-sm font-medium after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
          >
            {issue.title}
          </a>
          {issue.task ? (
            <span className="flex shrink-0 items-baseline gap-0.5 font-mono text-xs text-muted-foreground">
              <ChevronRight aria-hidden className="size-3.5 self-center text-muted-foreground/60" />
              {issue.task}
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">
            {manyRepos ? `${REPO}#${issue.number}` : `#${issue.number}`} · {issue.updated} ago
          </span>
          {issue.labels.length ? (
            <>
              <span aria-hidden className="text-muted-foreground/40">
                |
              </span>
              <Labels labels={issue.labels} />
            </>
          ) : null}
        </span>
      </span>
      <Trailing issue={issue} />
    </div>
  );
}

export default function IssueRowLayoutsPage() {
  const [manyRepos, setManyRepos] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="space-y-2">
        <AppLink href={routeTarget("/playground")} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Playground
        </AppLink>
        <h1 className="text-xl font-semibold">Issue row</h1>
        <p className="text-sm text-muted-foreground">
          Title, then one muted line: ref, age and labels. On the right, packed against the edge: threads, linked PR, assignees. The state glyph becomes the checkbox on hover.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={manyRepos} onCheckedChange={setManyRepos} /> Project has several repositories (shows the repo name, without the owner)
        </label>
      </div>
      <div className="divide-y rounded-lg border">
        <div className="flex items-center gap-3 px-4 py-3 text-xs font-medium">
          <Checkbox aria-label="Select all" /> 6 issues
        </div>
        {ISSUES.map((issue) => (
          <IssueRow
            key={issue.number}
            issue={issue}
            manyRepos={manyRepos}
            selected={selected.includes(issue.number)}
            onSelect={(on) => setSelected((ids) => (on ? [...ids, issue.number] : ids.filter((id) => id !== issue.number)))}
          />
        ))}
      </div>
    </div>
  );
}
