import { Bot, ChevronRight, Columns3, Github, Laptop, ListTree, Repeat, UserPlus, X, Zap, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Harbor } from "./harbor";

const groups = [
  { title: "Set up", actions: ["invite", "machine", "github"] },
  { title: "Delegate", actions: ["agent", "automation"] },
  { title: "Organize", actions: ["sections", "board", "repeat"] },
];
const icons: Record<string, LucideIcon> = {
  invite: UserPlus,
  machine: Laptop,
  github: Github,
  agent: Bot,
  automation: Zap,
  sections: ListTree,
  board: Columns3,
  repeat: Repeat,
};

export function GuideHeader({ group, onClose }: { group: number; onClose: () => void }) {
  return (
    <div className="relative">
      <Harbor group={group} />
      <Button
        aria-label="Close"
        variant="ghost"
        size="icon-sm"
        className="absolute right-3 top-3 bg-background/85 shadow-sm hover:bg-background"
        onClick={onClose}
      >
        <X />
      </Button>
    </div>
  );
}

export function Guide({
  cards,
  group,
  onGroup,
  launch,
  invited,
}: {
  cards: string[][];
  group: number;
  onGroup: (index: number) => void;
  launch: (item: string) => void;
  invited: boolean;
}) {
  const descriptions: Record<string, string> = {
    invite: "Share tasks and review work together.",
    agent: "Choose a code reviewer or bug investigator and edit its instructions.",
    automation: "Try a rule that triages new bugs or drafts weekly release notes.",
  };
  return (
    <>
      <div className="px-5 pt-5 sm:px-7">
        <h2 className="text-[26px] font-semibold leading-tight tracking-[-0.045em]">Getting started</h2>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {invited ? "Your team connected GitHub. Link your own account." : "What would you like to do in Alpine?"}
        </p>
        <div role="group" aria-label="Explore by goal" className="mt-3 flex gap-6 border-b">
          {groups.map(({ title }, i) => (
            <button
              key={title}
              aria-pressed={i === group}
              className={`border-b-2 py-2.5 text-sm font-medium transition-colors ${i === group ? "border-current" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              onClick={() => onGroup(i)}
            >
              {title}
            </button>
          ))}
        </div>
      </div>
      <div
        key={group}
        className="grid min-h-[238px] auto-rows-fr gap-1 px-2 py-3 sm:px-4 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-300"
      >
        {groups[group].actions.map((kind) => {
          const card = cards.find(([id]) => id === kind);
          if (!card) return null;
          const [, title, description] = card;
          const Icon = icons[kind];
          return (
            <button
              key={kind}
              className="group flex w-full items-center gap-3 rounded-xl p-3 text-left transition-colors hover:bg-foreground/5 focus-visible:bg-foreground/5"
              onClick={() => launch(kind)}
            >
              <span className="flex flex-1 items-start gap-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-background/70 shadow-xs">
                  <Icon size={19} strokeWidth={1.6} />
                </span>
                <span className="flex-1">
                  <span className="block text-[15px] font-medium tracking-tight">{title}</span>
                  <span className="mt-0.5 block text-[13px] leading-5 text-muted-foreground">{descriptions[kind] ?? description}</span>
                </span>
              </span>
              <ChevronRight size={16} className="text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </button>
          );
        })}
      </div>
    </>
  );
}
