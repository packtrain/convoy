"use client";

import {
  ArrowRight, Check, ChevronDown, Clock3, Copy, GitBranch, GitFork,
  KeyRound, LoaderCircle, Monitor, RotateCcw, Smartphone, Terminal, WifiOff,
} from "lucide-react";
import { useEffect, useState } from "react";

import ClaudeColorIcon from "@/components/icons/claude-color";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const failures = {
  Timeout: {
    icon: Clock3,
    title: "Fetching main timed out",
    hint: "GitHub didn’t respond within 2 minutes. Your message is saved.",
    retry: "Retry fetch",
    log: "git fetch timed out",
  },
  Access: {
    icon: KeyRound,
    title: "GitHub denied SSH access",
    hint: "On MacBook Pro, use an SSH key with read access to acme/app.",
    retry: "Check access again",
    log: "git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.",
  },
  Network: {
    icon: WifiOff,
    title: "Can’t find git.example.invalid",
    hint: "Check the remote address and the VPN connection on MacBook Pro.",
    retry: "Reconnect",
    log: "fatal: unable to access 'https://git.example.invalid/acme/app.git/': Could not resolve host: git.example.invalid",
  },
};

type Scenario = keyof typeof failures;
const designs = ["Timeline", "Banner", "Console"] as const;
type Design = typeof designs[number];

function GitOutput({ log }: { log: string }) {
  const [copy, setCopy] = useState("Copy");
  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(log);
      setCopy("Copied");
    } catch {
      setCopy("Copy failed");
    }
  }
  return (
    <div className="mt-3 rounded-lg bg-zinc-950 px-3 pt-2 pb-3 font-mono text-xs text-zinc-100 dark:ring-1 dark:ring-white/15">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <code><span className="text-zinc-500">$ </span>git fetch origin main</code>
        <Button className="font-sans text-zinc-300 hover:bg-white/15 hover:text-white" size="xs" variant="ghost" onClick={copyOutput}>
          {copy === "Copied" ? <Check /> : <Copy />} {copy}
        </Button>
      </div>
      <pre className="leading-5 wrap-anywhere whitespace-pre-wrap text-rose-300">{log}</pre>
    </div>
  );
}

function Setup({ scenario, design }: { scenario: Scenario; design: Design }) {
  const [expanded, setExpanded] = useState(false);
  const [action, setAction] = useState<"retry" | "sent" | "done" | null>(null);
  const failure = failures[scenario];
  const Icon = failure.icon;
  const timeline = design === "Timeline";
  const banner = design === "Banner";
  const warning = scenario === "Timeout";
  const accent = warning ? "text-amber-700 dark:text-amber-400" : "text-rose-600 dark:text-rose-400";

  useEffect(() => {
    if (action !== "retry") return;
    const timer = setTimeout(() => setAction("done"), 1600);
    return () => clearTimeout(timer);
  }, [action]);

  if (action && action !== "sent") {
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        {action === "retry" ? <><LoaderCircle className="size-4 animate-spin" /> Fetching main…</> : (
          <><Check className="size-4 text-emerald-600" /> Created feat/readme from main</>
        )}
      </div>
    );
  }

  return (
    <section className="text-sm">
      <div className={cn(
        "flex items-center gap-2 text-xs text-muted-foreground",
        timeline ? "pl-1" : "mb-5 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border",
      )}>
        <GitFork className="size-4 rotate-90" />
        Worktree setup
        <span className="flex items-center gap-1.5 font-mono text-foreground">
          main <ArrowRight className="size-3 text-muted-foreground" /> feat/readme
        </span>
      </div>
      <div className={cn(
        "relative",
        timeline && "pt-5 before:absolute before:top-1 before:left-[11px] before:h-4 before:border-l before:border-border",
        banner && "rounded-xl border p-4",
        banner && (warning ? "border-amber-500/35 bg-amber-500/6" : "border-rose-500/25 bg-rose-500/5"),
        design === "Console" && "rounded-xl border p-3.5 shadow-xs",
      )}>
        <div className="flex items-center gap-2.5">
          <span className={cn("grid size-6 shrink-0 place-items-center rounded-full", accent,
            warning ? "bg-amber-500/15" : "bg-rose-500/10")}>
            <Icon className="size-4" />
          </span>
          <h2 className="font-semibold wrap-anywhere">{failure.title}</h2>
        </div>
        <div className={cn(timeline && "pl-[34px]", banner && "@md:pl-[34px]")}>
          <p className={cn("mt-1.5 text-[13px] leading-5 text-muted-foreground", banner && "text-foreground/80")}>{failure.hint}</p>
          {(expanded || design === "Console") && <GitOutput log={failure.log} />}
          {action !== "sent" && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button size="sm" onClick={() => setAction("retry")}><RotateCcw />{failure.retry}</Button>
              {design === "Console" ? (
                <Button size="sm" variant="ghost" onClick={() => setAction("sent")}>Send “continue”</Button>
              ) : (
                <Button size="sm" variant="ghost" className="text-muted-foreground"
                  aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  Details <ChevronDown className={cn(expanded && "rotate-180")} />
                </Button>
              )}
            </div>
          )}
          {expanded && action !== "sent" && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3 text-xs text-muted-foreground">
              <Button size="xs" variant="outline" className="text-foreground" onClick={() => setAction("sent")}>Continue</Button>
              Send “continue” as a new message.
            </div>
          )}
        </div>
      </div>
      {action === "sent" && <div role="status" className="mt-5 ml-auto w-fit rounded-xl bg-muted px-4 py-2">continue</div>}
    </section>
  );
}

export default function ThreadErrorsPage() {
  const [scenario, setScenario] = useState<Scenario>("Timeout");
  const [design, setDesign] = useState<Design>("Timeline");
  const [narrow, setNarrow] = useState(false);
  const [reset, setReset] = useState(0);

  return (
    <main className="h-dvh overflow-auto bg-muted/40 px-3 py-6 sm:py-12">
      <div className="mx-auto max-w-[740px]">
        <header className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-sm font-semibold">Thread errors <span className="ml-1 font-normal text-muted-foreground">Playground</span></h1>
          <div className="flex gap-1">
            <Button size="sm" variant="ghost" className="hidden sm:inline-flex" aria-pressed={narrow} onClick={() => setNarrow(!narrow)}>
              {narrow ? <Monitor /> : <Smartphone />} {narrow ? "Wide" : "Narrow"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReset(reset + 1)}><RotateCcw /> Reset</Button>
          </div>
        </header>
        <div className="mb-4 flex flex-wrap justify-between gap-2">
          <div className="flex gap-1 rounded-lg border bg-background p-1">
            {designs.map((name) => (
              <Button key={name} size="sm" variant={design === name ? "default" : "ghost"}
                aria-pressed={design === name} onClick={() => setDesign(name)}>
                {name === "Console" && <Terminal />}{name}
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {(Object.keys(failures) as Scenario[]).map((name) => (
              <Button key={name} size="sm" variant={scenario === name ? "outline" : "ghost"}
                aria-pressed={scenario === name} onClick={() => setScenario(name)}>{name}</Button>
            ))}
          </div>
        </div>
        <article className={cn("@container mx-auto rounded-2xl border bg-background shadow-xs", narrow && "max-w-[375px]")}>
          <div className="flex items-center justify-between gap-2 border-b px-5 py-4 text-sm font-medium">
            README changes
            <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground"><GitBranch className="size-3.5" /> acme/app</span>
          </div>
          <div className="mx-auto max-w-[690px] px-4 pt-6 pb-10 @md:px-6">
            <div className="ml-auto w-fit rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-sm">Update the README</div>
            <div className="mt-2 mb-8 flex items-center justify-end gap-1.5 text-xs text-muted-foreground">
              <ClaudeColorIcon className="size-3.5" /> 8:30 AM
            </div>
            <Setup key={scenario + design + reset} scenario={scenario} design={design} />
          </div>
        </article>
        <p className="mt-4 text-center text-xs text-muted-foreground">Simulated thread · No Git commands run</p>
      </div>
    </main>
  );
}
