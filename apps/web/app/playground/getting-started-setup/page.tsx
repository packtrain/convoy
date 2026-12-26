"use client";

import { useRef } from "react";
import {
  ArrowUpRight,
  Bot,
  CalendarSync,
  ChevronRight,
  Columns3,
  Github,
  Layers,
  Monitor,
  PanelsTopLeft,
  Workflow,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Playground, type LauncherProps } from "../getting-started/project";

export default function GettingStartedSetup() {
  return <Playground Launcher={SetupPanel} />;
}

const icons: Record<string, LucideIcon> = {
  machine: Monitor,
  github: Github,
  agent: Bot,
  automation: Workflow,
  repeat: CalendarSync,
  sections: Layers,
  board: Columns3,
};

function SetupPanel({ cards, launch, dismiss }: LauncherProps) {
  const panel = useRef<HTMLDialogElement>(null);
  const [[first, title, description, action], ...others] = cards;
  function choose(id: string) {
    panel.current?.close();
    launch(id);
  }

  return (
    <>
      <div className="absolute bottom-3 left-3 z-10 w-[216px] sm:bottom-17">
        <button
          aria-haspopup="dialog"
          onClick={() => panel.current?.showModal()}
          className="group block w-full rounded-lg border bg-card p-3 text-left shadow-xs transition-colors hover:bg-accent"
        >
          <PanelsTopLeft size={17} className="mb-3 text-muted-foreground" />
          <span className="flex items-center justify-between text-sm font-medium">
            Getting started
            <ArrowUpRight size={14} className="text-muted-foreground group-hover:text-foreground" />
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">Set up your project</span>
        </button>
        <Button
          aria-label="Dismiss Getting started"
          className="absolute right-1.5 top-1.5"
          size="icon-xs"
          variant="ghost"
          onClick={dismiss}
        >
          <X />
        </Button>
      </div>
      <dialog
        ref={panel}
        aria-labelledby="setup-title"
        onClick={(event) => {
          if (event.target === panel.current) panel.current.close();
        }}
        className="fixed inset-auto bottom-3 left-3 m-0 max-h-[calc(100dvh-1.5rem)] w-[min(456px,calc(100vw-1.5rem))] max-w-none overflow-auto rounded-xl border bg-popover text-popover-foreground shadow-xl backdrop:bg-black/10 sm:bottom-16 sm:max-h-[calc(100dvh-5rem)] motion-safe:open:animate-in motion-safe:open:fade-in motion-safe:open:slide-in-from-bottom-3"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between bg-popover py-3 pl-5 pr-3">
          <h2 id="setup-title" className="text-base font-semibold tracking-tight">
            Getting started
          </h2>
          <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={() => panel.current?.close()}>
            <X />
          </Button>
        </div>
        <div className="px-2 pb-2">
          <button
            onClick={() => choose(first)}
            className="group relative mx-1 mb-2 block w-[calc(100%-0.5rem)] overflow-hidden rounded-lg border bg-muted/50 p-4 text-left hover:bg-muted"
          >
            <span className="relative z-10 block max-w-[68%]">
              <span className="block text-sm font-semibold">{title}</span>
              <span className="mt-1 block text-[13px] leading-5 text-muted-foreground">
                {first === "invite" ? "Assign tasks to teammates and review their work in Alpine." : description}
              </span>
              <span className={buttonVariants({ size: "sm", className: "mt-3" })}>{action}</span>
            </span>
            <SetupDrawing invite={first === "invite"} />
          </button>
          {(
            [
              ["Project setup", ["machine", "github"]],
              ["Agents and automation", ["agent", "automation", "repeat"]],
              ["Task views", ["sections", "board"]],
            ] as const
          ).map(([heading, ids]) => (
            <section key={heading} className="border-b py-2 last:border-none last:pb-0">
              <h3 className="mb-1 px-3 text-xs font-medium text-muted-foreground">{heading}</h3>
              {others
                .filter(([id]) => ids.some((item) => item === id))
                .map(([id, name]) => {
                  const Icon = icons[id];
                  return (
                    <button
                      key={id}
                      onClick={() => choose(id)}
                      className="group flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent"
                    >
                      <Icon size={16} className="text-muted-foreground" />
                      {name}
                      <ChevronRight size={14} className="ml-auto text-muted-foreground/60 group-hover:text-foreground" />
                    </button>
                  );
                })}
            </section>
          ))}
        </div>
      </dialog>
    </>
  );
}

function SetupDrawing({ invite }: { invite: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 148 140"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      className="absolute inset-y-0 right-0 h-full w-[34%] text-muted-foreground"
    >
      <defs>
        <pattern id="setup-dots" width="8" height="8" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r=".85" stroke="none" fill="currentColor" />
        </pattern>
      </defs>
      <path fill="url(#setup-dots)" stroke="none" opacity=".32" d="M0 0h148v140H0z" />
      <g strokeLinejoin="round" className="fill-card">
        {invite ? (
          <>
            <path d="M23 62 65 32l42 30v49H23z" />
            <rect x="34" y="39" width="62" height="58" rx="3" />
            <circle cx="65" cy="55" r="6" />
            <path d="M54 72a11 8 0 0 1 22 0M23 62l42 27 42-27v49H23z" />
            <path d="m23 111 37-25q5-4 10 0l37 25" />
            <rect x="84" y="27" width="25" height="25" rx="5" className="fill-background" />
            <path d="M96.5 33v13M90 39.5h13" className="stroke-foreground" />
          </>
        ) : (
          <>
            <rect x="21" y="40" width="90" height="60" rx="4" />
            <path d="M13 100h106l-5 6H18zM36 56l8 7-8 7m12 0h13" />
          </>
        )}
      </g>
    </svg>
  );
}
