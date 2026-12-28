"use client";

import { ArrowLeft, ArrowUp, ChevronDown, GitBranch, Laptop, Monitor, Moon, Plus, RotateCcw, Smartphone, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useState } from "react";
import { TOP_RIM_CLASS } from "@/components/custom/collapsible-composer";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { AppLink, appRoute, href, useNavigationLocation } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { DirectoryMenu } from "./directory-menu";
import { cases, machineName, type Example, type Place } from "./fixtures";

function Composer({ example, selected, onPick, machineFirst }: {
  example: Example;
  selected: Place;
  onPick: (place: Place) => void;
  machineFirst?: boolean;
}) {
  return (
    <div className="min-w-0 flex-1 @container/composer">
      <div className={cn(TOP_RIM_CLASS, "-mb-3 flex items-center gap-1 rounded-t-xl border border-b-0 border-border/50 bg-muted/50 px-2 pt-1 pb-4")}>
        <DirectoryMenu example={example} selected={selected} onPick={onPick} machineFirst={machineFirst} />
        {selected.repo && (
          <div className="flex shrink-0 items-center gap-1.5 px-2 text-xs">
            {selected.team ? <Plus className="size-3.5 text-info" /> : <Laptop className="size-3.5" />}
            <span className={cn("hidden @lg/composer:inline", selected.team && "text-info")}>
              {selected.team ? "New worktree" : "Work locally"}
            </span>
            <ChevronDown className="size-3 opacity-50" />
            <GitBranch className="ml-2 size-3.5" /> main
          </div>
        )}
      </div>
      <div className="edge-quiet relative rounded-xl border bg-thread-composer-input p-2">
        <textarea
          aria-label="Draft message" rows={2} placeholder="Ask anything…"
          className="block w-full resize-none px-1.5 py-1 text-sm outline-none placeholder:text-muted-foreground"
        />
        <div className="mt-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Plus className="mx-1 size-4" />
          <span>Codex</span><ChevronDown className="size-3" />
          <span className="hidden @sm/composer:inline">GPT-5.4</span>
          <ChevronDown className="hidden size-3 @sm/composer:inline" />
          <Button size="icon-sm" className="ml-auto" shape="pill" disabled aria-label="Send"><ArrowUp /></Button>
        </div>
      </div>
    </div>
  );
}

function Preview({ example }: { example: Example }) {
  const [selected, setSelected] = useState(example.places[example.selected]);
  const compare = example.id === "compare";
  const large = ["team", "many", "offline", "repos"].includes(example.id);
  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-end px-3 pb-5 md:justify-center md:px-8">
      <div className={cn("w-full max-w-xl", compare ? "max-w-4xl" : large ? "md:pt-[min(30rem,54dvh)]" : "md:pt-[min(16rem,43dvh)]")}>
        {compare ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {["Folder first", "Machine first"].map((label, index) => (
              <div key={label} className="min-w-0">
                <h2 className="mb-3 text-sm font-medium">
                  {label}
                  {!index && <span className="ml-2 text-xs text-success">Recommended</span>}
                </h2>
                <Composer example={example} selected={selected} onPick={setSelected} machineFirst={!!index} />
              </div>
            ))}
          </div>
        ) : (
          <Composer example={example} selected={selected} onPick={setSelected} />
        )}
        <div aria-live="polite" className="mt-4 min-h-5 space-y-1 text-center text-xs text-muted-foreground">
          {selected.offline ? (
            <p>{machineName(selected, example.places)} is offline. Reconnect to start a run.</p>
          ) : selected.overloaded && (
            <p className="text-warning">{machineName(selected, example.places)} is overloaded. New runs may be slow or fail.</p>
          )}
          {example.id === "repos" && (
            <p>{selected.repo ? "Git views follow this repository. The agent can still reach the parent folder." : "The agent starts in acme and can reach all three repositories."}</p>
          )}
          {example.id === "repos" && <p className="break-all font-mono">{selected.path}</p>}
        </div>
      </div>
    </section>
  );
}

export default function WorkingDirectoryPlayground() {
  const { resolvedTheme, setTheme } = useTheme();
  const mobile = useIsMobile();
  const [example, setExample] = useState(cases[0]);
  const [phone, setPhone] = useState(false);
  const [revision, setRevision] = useState(0);
  const frame = new URLSearchParams(useNavigationLocation().search).get("preview");
  const embedded = cases.find((item) => item.id === frame);
  if (embedded) {
    return <main className="flex h-dvh flex-col bg-background"><Preview key={embedded.id} example={embedded} /></main>;
  }

  const previewKey = `${example.id}-${revision}`;
  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      <header data-preview-controls className="flex shrink-0 items-center gap-2 border-b px-3 py-3 md:px-5">
        <AppLink href={appRoute.playground()} aria-label="Back to playground" className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /><span className="hidden md:inline">Playground</span>
        </AppLink>
        <span className="mx-2 hidden text-sm text-muted-foreground/60 md:inline">/</span>
        <h1 className="text-sm font-medium">Working directory</h1>
        <div className="ml-auto hidden gap-0.5 rounded-lg bg-muted p-0.5 md:flex">
          {[false, true].map((small) => (
            <Button key={String(small)} variant="ghost" size="sm" aria-pressed={phone === small}
              className={cn("gap-1.5 text-muted-foreground", phone === small && "bg-background text-foreground shadow-xs hover:bg-background")}
              onClick={() => setPhone(small)}>
              {small ? <><Smartphone />Phone · 390 px</> : <><Monitor />Desktop</>}
            </Button>
          ))}
        </div>
        <Button className="ml-auto md:ml-1" variant="ghost" size="icon-sm" aria-label="Reset example" title="Reset example" onClick={() => setRevision(revision + 1)}>
          <RotateCcw />
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Toggle theme" title="Toggle theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
          <Moon className="dark:hidden" /><Sun className="hidden dark:block" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside data-preview-controls className="hidden w-60 shrink-0 flex-col overflow-y-auto border-r bg-sidebar px-3 py-6 md:flex">
          <h2 className="mb-2 px-3 text-xs font-medium text-muted-foreground">Examples</h2>
          <nav className="space-y-0.5" aria-label="Examples">
            {cases.map((item, index) => (
              <button
                key={item.id}
                type="button"
                aria-current={example === item ? "true" : undefined}
                onClick={() => { setExample(item); setRevision(revision + 1); }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground aria-current:bg-sidebar-accent aria-current:font-medium aria-current:text-foreground"
              >
                <span className="font-mono text-xs text-muted-foreground">{String(index + 1).padStart(2, "0")}</span>
                {item.label}
              </button>
            ))}
          </nav>
          <p className="mx-3 mt-5 border-t pt-4 text-[13px] leading-5 text-muted-foreground">{example.hint}</p>
          <p className="mt-auto px-3 pt-5 text-xs text-muted-foreground">OS-3341 · Mock data</p>
        </aside>
        <div className="space-y-3 p-4 md:hidden">
          <Select value={example.id} onValueChange={(id) => setExample(cases.find((item) => item.id === id) ?? cases[0])}>
            <SelectTrigger className="w-full cursor-pointer" aria-label="Example"><SelectValue /></SelectTrigger>
            <SelectContent>{cases.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{example.hint}</p>
        </div>
        {phone && !mobile ? (
          <div className="flex flex-1 items-center justify-center bg-muted/40 p-5">
            <iframe
              key={previewKey}
              title="Phone preview"
              className="h-full max-h-[844px] w-[390px] rounded-3xl bg-background shadow-sm ring-1 ring-border"
              src={href({ ...appRoute.playgroundDemo("working-directory"), query: { preview: example.id } })}
            />
          </div>
        ) : <Preview key={previewKey} example={example} />}
      </div>
    </main>
  );
}
