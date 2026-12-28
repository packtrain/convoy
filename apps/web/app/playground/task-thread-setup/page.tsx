"use client";

import { ArrowUp, ChevronRight, Terminal, MessageSquare, MessageSquareMore, RotateCcw } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { externalRoutes } from "@/lib/navigation/routes";
import { buildNoProfileSetupCommands, INTERACTIVE_CONNECT_COMMAND } from "@/lib/threads/setup-commands";
import { cn } from "@/lib/utils";

const machines = ["Pavlos-MBP (Obsolete)", "Pavlos-MBP"];

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL ?? "<convex_url>";
const commands = buildNoProfileSetupCommands({ convexUrl, projectName: "01: Daily Tasks", projectAlias: "dt" });
const instructions = [
  ["Interactive mode", INTERACTIVE_CONNECT_COMMAND],
  ["Backend URL", convexUrl],
  ["Create profile", commands.interactiveSetupCommand],
  ["Connect using the saved profile", commands.connectCommand],
];

export default function TaskThreadSetupPage() {
  const [thread, setThread] = useState(true);
  const [choosing, setChoosing] = useState(false);
  const [machine, setMachine] = useState("");
  const [drafts, setDrafts] = useState({ thread: "", comment: "" });
  const [activity, setActivity] = useState<string[]>([]);
  const mode = thread ? "thread" : "comment";

  function reset() {
    setThread(true);
    setChoosing(false);
    setMachine("");
    setDrafts({ thread: "", comment: "" });
    setActivity([]);
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 text-sm sm:px-8">
      <header className="mb-8 flex items-center justify-between text-xs text-muted-foreground">
        Playground · Task thread setup
        <Button variant="ghost" size="xs" onClick={reset}><RotateCcw /> Reset</Button>
      </header>
      <section className="border-t pt-6">
        <h2 className="mb-5 font-medium">Activity</h2>
        <div className="mb-3 flex gap-1">
          <Button variant="ghost" aria-pressed={thread} className={cn(!thread && "text-muted-foreground")} onClick={() => setThread(true)}>
            <MessageSquareMore /> Start a thread
          </Button>
          <Button variant="ghost" aria-pressed={!thread} className={cn(thread && "text-muted-foreground")} onClick={() => setThread(false)}>
            <MessageSquare /> Add comment
          </Button>
        </div>
        <form className="rounded-xl border bg-card p-3 focus-within:border-ring" onSubmit={(event) => {
          event.preventDefault();
          if (!drafts[mode].trim()) return;
          if (thread && !machine) {
            setChoosing(true);
            return;
          }
          setActivity([`${thread ? "Thread" : "Comment"} · ${drafts[mode]}`, ...activity]);
          setDrafts({ ...drafts, [mode]: "" });
        }}>
          <textarea key={mode} autoFocus className="min-h-16 w-full resize-none bg-transparent px-1 pt-1 outline-none placeholder:text-muted-foreground"
            aria-label={thread ? "Thread message" : "Comment"}
            placeholder={thread ? "Write a message to start a thread…" : "Add a comment…"}
            value={drafts[mode]} onChange={(event) => setDrafts({ ...drafts, [mode]: event.target.value })} />
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            {thread && <span className="text-muted-foreground">Claude Code · Act{machine && ` · ${machine}`}</span>}
            <Button type="submit" className="ml-auto" disabled={!drafts[mode].trim()}>
              Send <ArrowUp />
            </Button>
          </div>
        </form>
        <Dialog open={choosing} onOpenChange={setChoosing}>
          <DialogContent className="max-h-[90dvh] overflow-y-auto p-6 sm:max-w-xl">
            <div className="text-center">
              <Terminal className="mx-auto mb-3 size-10 rounded-full bg-muted p-2 text-muted-foreground" />
              <DialogTitle>Set up an environment</DialogTitle>
              <DialogDescription className="mt-2">Pick an environment to run threads in 01: Daily Tasks.</DialogDescription>
            </div>
            <ul className="divide-y rounded-lg border">
              {machines.map((name) => (
                <li key={name} className="flex items-center gap-2 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 font-medium">
                      <span className="size-2 shrink-0 rounded-full bg-success" />{name}
                    </div>
                    <span className="text-xs text-muted-foreground">Online</span>
                  </div>
                  <Button size="sm" variant="secondary" aria-label={`Set up ${name}`} onClick={() => {
                    setMachine(name);
                    setChoosing(false);
                  }}>
                    Set up
                  </Button>
                </li>
              ))}
            </ul>
            <details className="group">
              <summary className="flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground">
                <ChevronRight className="size-4 group-open:rotate-90" /> Other ways to connect
              </summary>
              {instructions.map(([label, command]) => (
                <div key={label} className="mt-3">
                  <p className="font-medium">{label}</p>
                  <code className="mt-1 block select-all rounded-md bg-muted p-2 text-xs break-all">{command}</code>
                </div>
              ))}
            </details>
            <a href={externalRoutes.docsCliSetupAndConnect} target="_blank" rel="noopener noreferrer" className="text-center underline">
              Read the full setup guide
            </a>
          </DialogContent>
        </Dialog>
        {activity.map((entry, index) => <p key={activity.length - index} className="mt-4 whitespace-pre-wrap break-words">{entry}</p>)}
      </section>
    </main>
  );
}
