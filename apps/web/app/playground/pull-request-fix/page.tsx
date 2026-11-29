"use client";

import { useState } from "react";
import { ArrowLeft, CircleX } from "lucide-react";
// eslint-disable-next-line no-restricted-imports -- playground only; the module keeps the button internal.
import { PullRequestFixButton, type PullRequestThread } from "@/components/blocks/integrations/github/pull-request-threads";
import { Button } from "@/components/ui/button";
import { AppLink, routeTarget } from "@/lib/navigation";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import { cn } from "@/lib/utils";

const PROMPT = "Rebase #10 on main, resolve the conflicts, and push.";

const MINUTE = 60_000;
const now = Date.now();
const task = (refId: string, name: string, type: string) => ({ _id: refId, refId, name, taskType: resolveTaskTypeSummary(type), isArchived: false });
const thread = (id: string, title: string, extra: Partial<PullRequestThread> = {}) =>
  ({ _id: id, title, cliType: "claude-code", lastActivityAt: now - 3 * MINUTE, ...extra }) as unknown as PullRequestThread;
const implement = thread("t1", "OS-2647 — implement", { associatedTask: task("OS-2647", "Multi-repo picker", "feature") } as Partial<PullRequestThread>);

const SCENARIOS = {
  loading: { label: "Threads loading", threads: undefined, note: "No chevron until the subscription answers." },
  none: { label: "No threads", threads: [], note: "Plain Fix, as before." },
  one: { label: "One own thread", threads: [implement], note: "The chevron lists the thread." },
  several: {
    label: "Several, long titles",
    threads: [
      implement,
      thread("t2", "CR OS-2647 — GPT-6 Astra, round 1", {
        cliType: "codex",
        lastActivityAt: now - 56 * MINUTE,
        associatedTask: task("OS-2647", "Multi-repo picker", "feature"),
      } as Partial<PullRequestThread>),
      thread("t3", "Multi-repo projects: one folder with a git repo per subfolder, repo discovery shared by project add and the TUI", {
        lastActivityAt: now - 22 * 60 * MINUTE,
        associatedTask: task("OS-2520", "Multi-repo projects", "epic"),
      } as Partial<PullRequestThread>),
      thread("t6", "Rebase #10 on main, resolve the conflicts, and push.", { associatedTask: task("OS-2662", "Flaky rebase", "bug") } as Partial<PullRequestThread>),
      thread("t7", "Why does the stack map skip merged layers?", { cliType: "codex", lastActivityAt: now - 4 * 24 * 60 * MINUTE }),
      thread("t4", ""),
    ],
    note: "Long titles truncate; a thread without a task has no ref; an untitled thread reads New thread.",
  },
  foreign: {
    label: "Teammate + group only",
    threads: [thread("t5", "Ann's review", { ownerName: "Ann" }), thread("g1", "Workflow group", { kind: "group" } as Partial<PullRequestThread>)],
    note: "Nothing sendable: plain Fix.",
  },
  mixed: {
    label: "Own + teammate + group",
    threads: [implement, thread("t5", "Ann's review", { ownerName: "Ann" }), thread("g1", "Workflow group", { kind: "group" } as Partial<PullRequestThread>)],
    note: "Only the own thread is offered.",
  },
} satisfies Record<string, { label: string; threads: PullRequestThread[] | undefined; note: string }>;
type ScenarioKey = keyof typeof SCENARIOS;

/** Markup copied from the Overview's Conflicts card (pull-request-overview.tsx). */
function ConflictsCard({ threads, onDraft }: { threads: PullRequestThread[] | undefined; onDraft: (prompt: string) => void }) {
  return (
    <section aria-label="Conflicts" className="flex items-center gap-3 rounded-lg border p-3">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
        <CircleX className="size-4.5 text-destructive" />
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="text-sm font-medium">Conflicts with main</span>
        <span className="truncate text-xs text-muted-foreground">Resolve them before this can merge.</span>
      </div>
      <div className="ml-auto shrink-0">
        <PullRequestFixButton threads={threads} prompt={PROMPT} onDraft={onDraft} />
      </div>
      <Button size="xs" variant="ghost" className="shrink-0" asChild>
        <a href="https://github.com" target="_blank" rel="noreferrer">
          Resolve on GitHub
        </a>
      </Button>
    </section>
  );
}

export default function PullRequestFixPlayground() {
  const [scenarioKey, setScenarioKey] = useState<ScenarioKey>("several");
  const [drafted, setDrafted] = useState<string | null>(null);
  const scenario = SCENARIOS[scenarioKey];
  return (
    <main className="flex min-h-screen flex-col bg-background text-foreground">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
        <AppLink href={routeTarget("/playground")} className="mr-2 inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
        </AppLink>
        <span className="font-medium">Pull request Fix</span>
        <span className="rounded-md border border-border px-2 py-0.5 text-muted-foreground">OS-2650 · real button, fixture threads</span>
        <span className="mx-2 h-4 w-px bg-border" />
        {(Object.keys(SCENARIOS) as ScenarioKey[]).map((key) => (
          <Button key={key} size="xs" variant={key === scenarioKey ? "default" : "outline"} onClick={() => setScenarioKey(key)}>
            {SCENARIOS[key].label}
          </Button>
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-6">
        <p className="text-xs text-muted-foreground">
          {scenario.note} Picking a thread calls the real send with a fixture ID, so it ends in the error toast.
        </p>
        {(
          [
            ["PR page · Overview", "max-w-2xl"],
            ["Thread sidebar · narrow", "max-w-[360px]"],
          ] as const
        ).map(([title, width]) => (
          <section key={title} className="flex flex-col gap-3">
            <h2 className="text-sm font-medium">{title}</h2>
            <div className={cn("w-full", width)}>
              <ConflictsCard threads={scenario.threads} onDraft={setDrafted} />
            </div>
          </section>
        ))}
        <p className="text-xs text-muted-foreground">Composer draft: {drafted ?? "none yet (click Fix)"}</p>
      </div>
    </main>
  );
}
