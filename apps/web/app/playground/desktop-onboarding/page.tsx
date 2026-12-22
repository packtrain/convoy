"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleCheck, Folder, Moon, RotateCcw, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useState } from "react";
import { LogoText } from "@/components/custom/logo/logo-text";
import AntigravityColorIcon from "@/components/icons/antigravity-color";
import CursorIcon from "@/components/icons/cursor";
import GithubCopilotIcon from "@/components/icons/github-copilot";
import OpenCodeIcon from "@/components/icons/opencode";
import ClaudeColorIcon from "@/components/icons/claude-color";
import OpenAIIcon from "@/components/icons/openai";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { appRoute, href } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { Landscape } from "./landscape";

const agents = [
  { name: "Claude Code", provider: "Anthropic", icon: ClaudeColorIcon, guide: "https://code.claude.com/docs/en/setup" },
  { name: "Codex CLI", provider: "OpenAI", icon: OpenAIIcon, guide: "https://developers.openai.com/codex/cli/" },
  { name: "Antigravity", provider: "Google", icon: AntigravityColorIcon, guide: "https://antigravity.google/cli" },
  { name: "OpenCode", provider: "Anomaly", icon: OpenCodeIcon, guide: "https://opencode.ai/docs/" },
  { name: "Cursor CLI", provider: "Cursor", icon: CursorIcon, guide: "https://cursor.com/cli" },
  {
    name: "GitHub Copilot",
    provider: "GitHub",
    icon: GithubCopilotIcon,
    guide: "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
  },
];
type Agent = (typeof agents)[number];
const steps = ["Sign in", "Agent", "Project", "Ready"];
const projects = ["Marketing", "Human Resources", "Sales"];

function WorkingFolderIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 28" className="w-9 shrink-0" shapeRendering="crispEdges">
      <path fill="#a86320" d="M1 4h2V2h10v2h3v2h13v2h2v16h-2v2H3v-2H1z" />
      <path fill="#e39a37" d="M2 5h2V3h8v2h3v2h13v2h2v13H2z" />
      <path fill="#fff9df" d="M4 8h10v2h13v9H4z" />
      <path fill="#ffdc82" d="M2 13h14v-2h14v12h-2v2H4v-2H2z" />
      <path fill="#f6ba50" d="M2 15h15v-2h13v10h-2v2H4v-2H2z" />
      <path fill="#e9a03b" d="M4 23h24v2H4z" />
    </svg>
  );
}

export default function DesktopOnboarding() {
  const { resolvedTheme, setTheme } = useTheme();
  const night = resolvedTheme === "dark";
  const [step, setStep] = useState(0);
  const [installed, setInstalled] = useState<Agent[]>([]);
  const [selection, setAgent] = useState<Agent | null>(null);
  const ranked = [...agents.filter((item) => installed.includes(item)), ...agents.filter((item) => !installed.includes(item))];
  const [first, second] = installed.length >= 2 ? ranked : agents;
  const agent = selection ?? first;
  const cards = [first, agent === first ? second : agent];
  const [project, setProject] = useState(projects[0]);
  const [customFolders, setCustomFolders] = useState<Record<string, string>>({});
  const [choosingFolder, setChoosingFolder] = useState(false);
  const suggestedFolder = `~/Documents/Convoy/${project}`;
  const folder = customFolders[project] ?? suggestedFolder;
  const [startup, setStartup] = useState(true);
  const [waiting, setWaiting] = useState(false);

  function goTo(index: number) {
    setStep(index);
    setWaiting(false);
  }

  const screens = [
    {
      title: waiting ? "Check your browser" : "Welcome to Convoy Connect",
      description: waiting
        ? "Sign in to Convoy and approve this computer. Then come back here to finish setup."
        : "Connect this computer so your AI agent can work with local files when you start a task in Convoy.",
      action: waiting ? "I’ve signed in" : "Sign in with your browser",
    },
    {
      title: "Choose your agent",
      description: "Pick the one you have an account for. You only need one to get started.",
      action: `I’ve set up ${agent.name}`,
    },
    {
      title: "Connect a project",
      description: `Choose a Convoy project for ${agent.name} to work on. You can connect more projects later in Settings.`,
      action: "Connect this computer",
    },
    {
      title: "You’re connected",
      description: "Choose this computer when you start a task. Pause work from the Convoy icon in your menu bar or system tray.",
      action: "Open Convoy",
    },
  ];
  const screen = screens[step];
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-[#e8e8e3] p-4 text-[#202421] sm:p-8 dark:bg-[#121516] dark:text-[#f4f3ec]">
      <section
        aria-label="Convoy Connect setup"
        className="grid w-full max-w-[900px] overflow-hidden rounded-[20px] bg-[#fffefa] shadow-[0_32px_70px_-24px_#192c3445,0_4px_12px_#16242a12] ring-1 ring-black/10 md:grid-cols-[40%_1fr] dark:bg-[#202325] dark:ring-white/10"
      >
        <div className="relative h-40 overflow-hidden md:h-auto">
          <div className="absolute inset-x-0 top-1/2 aspect-[3/5] -translate-y-[38%] md:inset-0 md:aspect-auto md:translate-y-0">
            <Landscape step={step} night={night} />
          </div>
          <div aria-hidden className="absolute top-4 left-4 flex gap-2">
            {["#ff6058", "#ffbd44", "#29c840"].map((color) => (
              <span key={color} style={{ background: color }} className="size-3 rounded-full ring-1 ring-black/10" />
            ))}
          </div>
        </div>
        <div className="flex min-w-0 flex-col px-7 py-8 sm:px-12 md:min-h-[600px] lg:px-16 lg:py-12">
          <header className="flex items-center justify-between">
            <LogoText className="w-[100px]" />
            <div aria-label={`Step ${step + 1} of 4`} className="flex gap-1.5">
              {steps.map((label, index) => (
                <span
                  key={label}
                  className={cn("h-1 w-5 rounded-full transition-colors", index <= step ? "bg-current" : "bg-current/15")}
                />
              ))}
            </div>
          </header>
          <div
            key={`${step}-${waiting}`}
            aria-live="polite"
            className="my-auto py-9 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300"
          >
            {step === 3 && <CircleCheck className="mb-5 size-10 text-emerald-600 dark:text-emerald-400" />}
            <h1
              className={cn(
                "font-semibold tracking-[-0.045em] text-balance",
                step === 0 && !waiting ? "text-[clamp(34px,4vw,46px)] leading-[1.08]" : "text-[32px] leading-[1.13]"
              )}
            >
              {screen.title}
            </h1>
            <p className="mt-4 text-[15px] leading-6 text-[#646963] dark:text-[#b6bbb9]">{screen.description}</p>
            {step === 1 && (
              <div className="mt-6">
                <div className="grid grid-cols-2 gap-3">
                  {cards.map((choice) => (
                    <button
                      key={choice.name}
                      aria-pressed={choice === agent}
                      onClick={() => setAgent(choice)}
                      className={cn(
                        "relative cursor-pointer rounded-xl border p-4 text-left transition-colors hover:bg-current/5",
                        choice === agent ? "border-current bg-current/[0.035] ring-1 ring-current" : "border-current/15"
                      )}
                    >
                      <choice.icon width={28} height={28} />
                      <span className="mt-3 block text-[15px] font-semibold">{choice.name}</span>
                      <span className="block text-xs opacity-65">{choice.provider}</span>
                      {choice === agent && <Check className="absolute top-4 right-4 size-4" />}
                    </button>
                  ))}
                </div>
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
                  <a
                    className="inline-flex items-center gap-1 underline decoration-current/35 underline-offset-4 hover:decoration-current"
                    href={agent.guide}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {agent.name} setup guide <ArrowUpRight className="size-4" />
                  </a>
                  <DropdownMenu>
                    <DropdownMenuTrigger className="flex cursor-pointer items-center gap-1 py-1 opacity-75 hover:opacity-100">
                      More agents <ChevronDown className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="min-w-52 rounded-xl p-1.5">
                      {ranked.filter((choice) => !cards.includes(choice)).map((choice) => (
                        <DropdownMenuItem
                          key={choice.name}
                          className="cursor-pointer gap-3 rounded-lg py-2.5"
                          onSelect={() => setAgent(choice)}
                        >
                          <choice.icon width={18} height={18} />
                          {choice.name}
                          {installed.includes(choice) && <span className="ml-auto text-xs opacity-65">Installed</span>}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            )}
            {step === 2 && (
              <div className="mt-6 text-sm">
                <label htmlFor="project" className="font-medium">
                  Project
                </label>
                <Select value={project} onValueChange={setProject}>
                  <SelectTrigger
                    id="project"
                    className="mt-2 w-full cursor-pointer rounded-xl border-current/20 px-4 data-[size=default]:h-12"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" className="rounded-xl bg-[#fffefa] p-1 dark:bg-[#292d30]">
                    {projects.map((name) => (
                      <SelectItem key={name} value={name} className="cursor-pointer rounded-lg py-2.5">
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="mt-5 font-medium">Working folder</p>
                <div className="mt-2">
                  <Dialog open={choosingFolder} onOpenChange={setChoosingFolder}>
                    <DialogTrigger className="group flex w-full cursor-pointer items-center gap-3 rounded-xl border border-black/10 bg-[#f7f6f0] p-3 text-left transition-colors hover:border-black/25 focus-visible:ring-2 focus-visible:ring-current/40 focus-visible:ring-offset-2 focus-visible:outline-none dark:border-white/15 dark:bg-white/5 dark:hover:border-white/35">
                      <WorkingFolderIcon />
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        <span className="block font-medium">{folder.split("/").pop()}</span>
                        <span className="mt-0.5 block text-xs opacity-70">{folder}</span>
                      </span>
                      <span className="shrink-0 rounded-lg border border-black/15 bg-white px-3 py-1.5 text-[13px] font-medium shadow-xs transition group-hover:shadow-sm group-active:translate-y-px dark:border-white/15 dark:bg-white/10 dark:group-hover:bg-white/15">
                        Change
                      </span>
                    </DialogTrigger>
                    <DialogContent className="sm:max-w-sm">
                      <DialogTitle>Choose a folder for {project}</DialogTitle>
                      <DialogDescription>
                        This preview uses sample folders. The desktop app will open your computer’s folder picker.
                      </DialogDescription>
                      {[suggestedFolder, `~/Documents/${project}`, `~/Desktop/${project}`].map((path) => (
                        <Button
                          key={path}
                          variant="outline"
                          className="h-auto justify-start py-3 text-left whitespace-normal [overflow-wrap:anywhere]"
                          onClick={() => {
                            setCustomFolders({ ...customFolders, [project]: path });
                            setChoosingFolder(false);
                          }}
                        >
                          <Folder />
                          {path}
                          {path === folder && <Check className="ml-auto" />}
                        </Button>
                      ))}
                    </DialogContent>
                  </Dialog>
                </div>
                <p className="mt-2 text-[13px] opacity-70">
                  {folder === suggestedFolder
                    ? "Convoy will create this folder for you."
                    : `${agent.name} can read and edit files in this folder.`}
                </p>
              </div>
            )}
            {step === 3 && (
              <div className="mt-6 text-sm">
                <div className="flex items-center gap-3 rounded-xl border border-current/10 bg-current/[0.035] p-4">
                  <WorkingFolderIcon />
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold">{project}</p>
                    <p className="mt-1 text-[13px] opacity-70 [overflow-wrap:anywhere]">{folder}</p>
                  </div>
                  <span
                    role="img"
                    aria-label={agent.name}
                    title={agent.name}
                    className="flex h-11 shrink-0 items-center border-l border-current/10 pr-1 pl-5"
                  >
                    <agent.icon width={36} height={36} />
                  </span>
                </div>
                <label className="mt-4 flex cursor-pointer items-center justify-between gap-3">
                  Start Convoy Connect when I log in
                  <Switch
                    checked={startup}
                    onCheckedChange={setStartup}
                    className="cursor-pointer data-checked:bg-success [&_[data-slot=switch-thumb]]:bg-white"
                  />
                </label>
              </div>
            )}
          </div>
          <footer className="flex items-center gap-3">
            {(step > 0 || waiting) && (
              <Button
                variant="outline"
                aria-label="Back"
                className="size-12 rounded-xl bg-transparent"
                onClick={() => goTo(Math.max(0, step - 1))}
              >
                <ArrowLeft />
              </Button>
            )}
            <Button
              className="h-12 flex-1 rounded-xl bg-[#222623] text-[15px] font-medium text-white hover:bg-[#373c38] dark:bg-[#f2f3eb] dark:text-[#202421] dark:hover:bg-white"
              onClick={() => {
                if (!step && !waiting) setWaiting(true);
                else if (step === 3) window.open(href(appRoute.home()), "_blank", "noopener");
                else goTo(step + 1);
              }}
            >
              {screen.action}
              {(!step && !waiting) || step === 3 ? <ArrowUpRight /> : <ArrowRight />}
            </Button>
          </footer>
        </div>
      </section>
      <nav aria-label="Prototype controls" className="flex flex-wrap items-center justify-center gap-1 text-xs">
        <span className="mr-3 opacity-60">Preview only</span>
        {steps.map((label, index) => (
          <Button
            key={label}
            size="sm"
            variant="ghost"
            aria-current={index === step ? "step" : undefined}
            className={cn("text-xs", step === index ? "bg-current/10" : "opacity-65")}
            onClick={() => goTo(index)}
          >
            {label}
          </Button>
        ))}
        {step === 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="text-xs opacity-65">
                Installed ({installed.length}) <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              {agents.map((choice) => (
                <DropdownMenuCheckboxItem
                  key={choice.name}
                  checked={installed.includes(choice)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={(checked) => {
                    setInstalled(checked ? [...installed, choice] : installed.filter((item) => item !== choice));
                    setAgent(null);
                  }}
                >
                  {choice.name}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Restart preview"
          onClick={() => {
            goTo(0);
            setAgent(null);
            setInstalled([]);
            setProject(projects[0]);
            setCustomFolders({});
            setStartup(true);
          }}
        >
          <RotateCcw />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Switch theme" onClick={() => setTheme(night ? "light" : "dark")}>
          {night ? <Sun /> : <Moon />}
        </Button>
      </nav>
    </main>
  );
}
