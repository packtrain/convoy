"use client";

import {
  ArrowUpRight,
  Bell,
  Check,
  ChevronRight,
  Info,
  Star,
  Coffee,
  Ellipsis,
  FolderOpen,
  Folders,
  Laptop,
  LayoutDashboard,
  LogOut,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  Sparkles,
  Square,
  Sun,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useState, type ReactNode } from "react";
import Claude from "@/components/icons/claude-color";
import OpenAI from "@/components/icons/openai";
import Cursor from "@/components/icons/cursor";
import OpenCode from "@/components/icons/opencode";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { Panorama } from "./landscape";

const tabs = [
  ["Overview", LayoutDashboard],
  ["Projects", Folders],
  ["Agents", Sparkles],
  ["Preferences", Settings2],
] as const;
type Tab = (typeof tabs)[number][0];
const accountName = "Maya Chen";
const email = "maya@northwind.example";
const task = "Prepare December campaign report";
const agents = [
  { name: "Claude Code", icon: Claude, version: "2.1.8", guide: "https://code.claude.com/docs/en/setup" },
  { name: "Codex CLI", icon: OpenAI, version: "0.94.0", guide: "https://developers.openai.com/codex/cli/" },
  { name: "Cursor CLI", icon: Cursor, version: "1.4.0", guide: "https://cursor.com/cli" },
  { name: "OpenCode", icon: OpenCode, version: "1.1.2", guide: "https://opencode.ai/docs/" },
];
const root = "~/Documents/Convoy";
const catalog = ["Marketing", "Human Resources", "Sales", "Design", "Operations"];
const initial = catalog
  .slice(0, 3)
  .map((name) => ({ name, path: name === "Sales" ? "~/Desktop/Sales" : root + "/" + name, missing: name === "Sales" }));
type Project = (typeof initial)[number];
type Panel =
  | "Rename computer"
  | "Stop task"
  | "Connect project"
  | "Change folder"
  | "Locate folder"
  | "Default location"
  | "Disconnect project"
  | "View thread"
  | "Open project"
  | "Show in Finder"
  | "Open Convoy"
  | "Account"
  | "Sign out"
  | "Diagnostics"
  | "View logs"
  | "Check for updates"
  | "Install agent"
  | "Sign in"
  | "Manage account";
const muted = "text-[#646d69] dark:text-[#abb6b2]";
const heading = "text-[17px] font-semibold tracking-[-.025em]";
const card = "rounded-2xl border border-current/10 bg-white dark:bg-white/[.035]";
const group = cn(card, "divide-y divide-current/10");
const row = "flex items-center gap-3.5 px-4 py-3.5";
const settingsCard = cn(card, row, "mt-4");
const small = "h-8 rounded-lg px-3 text-[13px] font-medium";
const iconButton = "size-8 rounded-lg";
const primary = "bg-[#202824] text-white hover:bg-[#35413c] dark:bg-[#f3f5ee] dark:text-[#202824] dark:hover:bg-white";

function Choice({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: string[];
  onChange: (s: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger aria-label={label} className="max-w-full text-[13px]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item} value={item}>
            {item}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
function Toggle({
  label,
  detail,
  icon,
  initial = false,
}: {
  label: string;
  detail: string;
  icon: ReactNode;
  initial?: boolean;
}) {
  return (
    <label className={cn(row, "cursor-pointer")}>
      {icon}
      <span className="flex-1">
        <span className="font-medium">{label}</span>
        <span className={cn("block text-[13px]", muted)}>{detail}</span>
      </span>
      <Switch defaultChecked={initial} className="data-checked:bg-emerald-600 [&_[data-slot=switch-thumb]]:bg-white" />
    </label>
  );
}
function FolderIcon() {
  return (
    <svg aria-hidden viewBox="0 0 32 28" className="w-8 shrink-0" shapeRendering="crispEdges">
      <path fill="#ad6d25" d="M1 4h2V2h10v2h3v2h13v2h2v16h-2v2H3v-2H1z" />
      <path fill="#e39a37" d="M2 5h2V3h8v2h3v2h13v2h2v13H2z" />
      <path fill="#fff9df" d="M4 8h10v2h13v9H4z" />
      <path fill="#ffdc82" d="M2 13h14v-2h14v12h-2v2H4v-2H2z" />
      <path fill="#f6ba50" d="M2 15h15v-2h13v10h-2v2H4v-2H2z" />
    </svg>
  );
}

export default function DesktopSettings() {
  const [revision, reset] = useState(0);
  return <Preview key={revision} restart={() => reset(revision + 1)} />;
}

function Preview({ restart }: { restart: () => void }) {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const night = resolvedTheme === "dark";
  const [tab, setTab] = useState<Tab>("Overview");
  const [computer, setComputer] = useState("Maya’s MacBook Pro");
  const [network, setNetwork] = useState("Online");
  const [paused, setPaused] = useState(false);
  const [running, setRunning] = useState(true);
  const [signedOut, setSignedOut] = useState(false);
  const online = network === "Online" && !paused && !signedOut;
  const working = running && online;
  const status = signedOut ? "Signed out" : paused ? "Paused" : network;
  const [projects, setProjects] = useState(initial);
  const [base, setBase] = useState(root);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState("Marketing");
  const [agentIndex, setAgentIndex] = useState(0);
  const [states, setStates] = useState(["Ready", "Sign-in required", "Not installed", "Not installed"]);
  const [preferred, setPreferred] = useState(agents[0].name);
  const [copied, setCopied] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const available = catalog.filter((name) => !projects.some((p) => p.name === name));
  const current = projects.find((p) => p.name === selected);
  const agent = agents[agentIndex];
  const diagnostics = [
    computer + " · " + status,
    "Convoy Connect 1.8.0",
    projects.length + " connected projects",
    ...projects.filter((p) => p.missing).map((p) => p.name + " folder missing"),
    ...agents.map((a, i) => a.name + " · " + states[i]),
  ].join("\n");
  function show(next: Panel, project?: Project) {
    setCopied(false);
    setConnecting(false);
    if (project) setSelected(project.name);
    if (next === "Connect project") {
      setSelected(available[0]);
      setDraft(base + "/" + available[0]);
    } else setDraft(next === "Rename computer" ? computer : next === "Default location" ? base : (project?.path ?? ""));
    setPanel(next);
  }
  function saveFolder() {
    const updated = { name: selected, path: draft.trim(), missing: false };
    setProjects(current ? projects.map((p) => (p.name === selected ? updated : p)) : [...projects, updated]);
    setPanel(null);
  }
  function setAgentStatus(value: string) {
    setStates(states.map((s, i) => (i === agentIndex ? value : s)));
    setPanel(null);
  }
  function projectRow(p: Project) {
    const busy = p.name === "Marketing" && running;
    return (
      <div key={p.name} className={cn(row, "flex-wrap gap-y-1")}>
        <FolderIcon />
        <div className="min-w-0 flex-1">
          <p className="font-medium">{p.name}</p>
          <p className={cn(muted, "truncate text-[13px]")} title={p.path}>
            {p.path}
          </p>
        </div>
        {p.missing ? (
          <button
            className="flex h-8 cursor-pointer items-center gap-2 text-[13px] font-medium text-amber-800 dark:text-amber-300"
            onClick={() => show("Locate folder", p)}
          >
            <TriangleAlert size={16} />
            <span className="hidden sm:inline">Folder missing</span>
            <span className="underline decoration-current/40 underline-offset-4 hover:decoration-current">Locate</span>
          </button>
        ) : (
          <span
            className={cn(
              "flex items-center gap-2 text-[13px]",
              busy && working ? "text-emerald-700 dark:text-emerald-400" : muted
            )}
          >
            <span className={cn("size-1.5 rounded-full", busy && working ? "bg-emerald-500" : "bg-current/50")} />
            {!online ? status : busy ? "Working" : "Ready"}
          </span>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button aria-label={"Actions for " + p.name} variant="ghost" className={iconButton}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => show("Open project", p)}>Open project</DropdownMenuItem>
            <DropdownMenuItem disabled={p.missing} onSelect={() => show("Show in Finder", p)}>
              Show in Finder
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show(p.missing ? "Locate folder" : "Change folder", p)}>
              {p.missing ? "Locate folder" : "Change folder"}
            </DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={() => show("Disconnect project", p)}>
              Disconnect project
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  }
  const busyFolder = running && selected === "Marketing" && Boolean(current);
  const folderPanel =
    panel === "Change folder" ||
    panel === "Locate folder" ||
    panel === "Connect project" ||
    panel === "Default location";
  const duplicate =
    panel !== "Default location" && projects.some((p) => p.name !== selected && p.path === draft.trim());
  const confirm = (label: string, action: () => void, disabled = false) => (
    <Button
      disabled={disabled}
      className={cn("justify-self-end", primary)}
      onClick={() => {
        action();
        setPanel(null);
      }}
    >
      {label}
    </Button>
  );
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-[#e8e8e3] p-2 text-sm text-[#202824] sm:p-6 dark:bg-[#101415] dark:text-[#f3f5ef]">
      <section
        aria-label="Convoy Connect settings"
        className="flex w-full max-w-[880px] flex-col overflow-hidden rounded-[20px] bg-[#fcfcf9] shadow-[0_28px_75px_-24px_#172f3855,0_3px_10px_#13262114] ring-1 ring-black/10 dark:bg-[#1e2324] dark:ring-white/10"
      >
        <header className="relative isolate flex h-44 shrink-0 items-end justify-between gap-2 overflow-hidden px-5 pb-5 text-white sm:px-8 sm:pb-6">
          <Panorama night={night} moving={working} />
          <div aria-hidden className="absolute top-4 left-4 flex gap-2">
            {["#ff6058", "#ffbd44", "#29c840"].map((color) => (
              <span key={color} style={{ background: color }} className="size-3 rounded-full ring-1 ring-black/10" />
            ))}
          </div>
          <div className="relative min-w-0 drop-shadow-md">
            <div className="mb-1 flex items-center gap-2 text-[13px] font-medium">
              <span
                className={cn("size-2 rounded-full ring-4 ring-white/15", online ? "bg-[#61f49c]" : "bg-amber-300")}
              />
              {status}
            </div>
            <h1 className="flex items-center gap-1 text-xl font-semibold tracking-[-.04em] sm:text-[29px]">
              <span className="truncate">{computer}</span>
              {!signedOut && (
                <Button
                  aria-label="Rename computer"
                  variant="ghost"
                  className="size-8 opacity-80 hover:bg-white/15 hover:text-white"
                  onClick={() => show("Rename computer")}
                >
                  <Pencil />
                </Button>
              )}
            </h1>
          </div>
          {!signedOut && (
            <div className="absolute top-3 right-3 flex gap-2 sm:relative sm:top-auto sm:right-auto">
              <Button
                className="rounded-lg border border-white/30 bg-black/25 text-white backdrop-blur-md hover:bg-black/40"
                onClick={() => setPaused(!paused)}
              >
                {paused ? <Play /> : <Pause />}
                {paused ? "Resume" : "Pause"}
              </Button>
              <Button
                aria-label="Open Convoy"
                className="rounded-lg bg-[#fffefa] text-[#202824] hover:bg-white"
                onClick={() => show("Open Convoy")}
              >
                <span className="hidden sm:inline">Open Convoy</span>
                <ArrowUpRight />
              </Button>
            </div>
          )}
        </header>
        {signedOut ? (
          <div className="grid min-h-80 place-content-center justify-items-center gap-4 p-6">
            <h2 className={heading}>You’ve signed out</h2>
            <p>Your folders are still on this computer.</p>
            <Button onClick={restart}>Sign back in</Button>
          </div>
        ) : (
          <>
            <nav
              aria-label="Settings"
              className="flex justify-evenly border-b border-current/10 px-2 sm:justify-start sm:gap-7 sm:px-8"
            >
              {tabs.map(([title, Icon]) => (
                <button
                  key={title}
                  aria-current={tab === title ? "page" : undefined}
                  onClick={() => setTab(title)}
                  className={cn(
                    "flex cursor-pointer flex-col items-center gap-1 border-b-2 py-3 text-[11px] font-medium transition-colors hover:text-current sm:flex-row sm:gap-2 sm:py-4 sm:text-sm",
                    tab === title ? "border-current" : "border-transparent " + muted
                  )}
                >
                  <Icon className="size-4" />
                  {title}
                </button>
              ))}
            </nav>
            <div className="min-h-[450px] px-4 py-5 sm:px-8 sm:py-6">
              {tab === "Overview" && (
                <div className="mb-5">
                  <h2 className={cn(heading, "mb-3")}>Activity</h2>
                  <div className={cn(group, row, "flex-wrap divide-y-0 py-4")}>
                    <div className="grid size-11 shrink-0 place-items-center rounded-xl bg-[#fff1e5] dark:bg-[#492e26]">
                      {running ? <Claude width={30} height={30} /> : <Coffee className="text-orange-600" />}
                    </div>
                    <div className="min-w-36 flex-1">
                      <h3 className="text-[15px] font-semibold tracking-tight">
                        {running ? task : online ? "Ready for work" : "No active tasks"}
                      </h3>
                      <p className={cn(muted, "mt-1 text-[13px]")}>
                        {running
                          ? "Claude Code · Marketing · " + (working ? "Started 4 min ago" : status)
                          : "Start a thread in Convoy to run a task here."}
                      </p>
                    </div>
                    {running && (
                      <div className="ml-auto flex gap-2">
                        <Button variant="outline" className={small} onClick={() => show("View thread")}>
                          View thread <ArrowUpRight />
                        </Button>
                        <Button
                          variant="outline"
                          className={cn(small, "text-red-700 dark:text-red-300")}
                          onClick={() => show("Stop task")}
                        >
                          <Square className="size-3 fill-current" />
                          Stop
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              )}
              {(tab === "Overview" || tab === "Projects") && (
                <>
                  <div className="mb-2 flex items-center justify-between">
                    <h2 className={heading}>Connected projects</h2>
                    {tab === "Overview" ? (
                      <Button variant="ghost" className={cn(small, muted)} onClick={() => setTab("Projects")}>
                        Manage <ChevronRight />
                      </Button>
                    ) : (
                      <Button
                        disabled={!available.length}
                        className={cn(small, primary)}
                        onClick={() => show("Connect project")}
                      >
                        <Plus />
                        Connect project
                      </Button>
                    )}
                  </div>
                  <div className={group}>
                    {projects.length ? (
                      projects.map(projectRow)
                    ) : (
                      <p className={row}>No projects connected. Your computer is still enrolled.</p>
                    )}
                  </div>
                  {tab === "Projects" && (
                    <div className={settingsCard}>
                      <FolderOpen className="w-8 shrink-0" size={21} />
                      <div className="min-w-0 flex-1">
                        <p className="font-medium">Default location for new projects</p>
                        <p className={cn(muted, "truncate text-[13px]")}>{base}</p>
                      </div>
                      <Button className={small} variant="outline" onClick={() => show("Default location")}>
                        Change
                      </Button>
                    </div>
                  )}
                </>
              )}
              {tab === "Agents" && (
                <>
                  <div className="mb-3 flex items-center justify-between">
                    <h2 className={heading}>AI agents</h2>
                    <Button variant="ghost" className={small} onClick={() => setScanned(true)}>
                      {scanned ? <Check /> : <RefreshCw />}
                      {scanned ? "Scan complete" : "Check again"}
                    </Button>
                  </div>
                  <div className={group}>
                    {agents.map((a, i) => (
                      <div key={a.name} className={row}>
                        <a.icon width={28} height={28} />
                        <div className="flex-1">
                          <h3 className="font-medium">{a.name}</h3>
                          <p className={cn(muted, "text-[13px]")}>
                            {states[i]}
                            {states[i] !== "Not installed" && " · v" + a.version}
                          </p>
                        </div>
                        {states[i] === "Ready" ? (
                          <Button asChild variant="ghost" className={small}>
                            <a href={a.guide} target="_blank" rel="noreferrer">
                              Setup guide <ArrowUpRight />
                            </a>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            className={small}
                            onClick={() => {
                              setAgentIndex(i);
                              show(states[i] === "Not installed" ? "Install agent" : "Sign in");
                            }}
                          >
                            {states[i] === "Not installed" ? "Install" : "Sign in"}
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className={cn(settingsCard, "flex-wrap")}>
                    <Star className="w-7 shrink-0" size={20} />
                    <div className="flex-1">
                      <h3 className="font-medium">Preferred agent</h3>
                      <p className={cn(muted, "text-[13px]")}>Used for new threads on this computer.</p>
                    </div>
                    <Choice
                      label="Preferred agent"
                      value={preferred}
                      items={agents.filter((_, i) => states[i] === "Ready").map((a) => a.name)}
                      onChange={setPreferred}
                    />
                  </div>
                </>
              )}
              <div hidden={tab !== "Preferences"}>
                <h2 className={cn(heading, "mb-3")}>General</h2>
                <div className={group}>
                  <Toggle
                    icon={<Laptop size={18} />}
                    initial
                    label="Start at login"
                    detail="Connect automatically when you log in."
                  />
                  <Toggle
                    icon={<Bell size={18} />}
                    initial
                    label="Desktop notifications"
                    detail="When a task finishes, fails or needs your input."
                  />
                  <Toggle
                    icon={<Coffee size={18} />}
                    label="Keep awake during tasks"
                    detail="Prevents sleep while agents work. Uses more battery."
                  />
                  <div className={row}>
                    <Sun size={18} />
                    <span className="flex-1 font-medium">Appearance</span>
                    <Choice
                      label="Appearance"
                      value={theme === "light" ? "Light" : theme === "dark" ? "Dark" : "System"}
                      items={["System", "Light", "Dark"]}
                      onChange={(v) => setTheme(v.toLowerCase())}
                    />
                  </div>
                </div>
                <div className={cn(settingsCard, "flex-wrap")}>
                  <Info size={18} />
                  <div className="min-w-36 flex-1">
                    <h3 className="font-medium">Convoy Connect</h3>
                    <p className={cn(muted, "text-[13px]")}>Version 1.8.0</p>
                  </div>
                  {(["Diagnostics", "View logs", "Check for updates"] as const).map((item) => (
                    <Button variant="outline" key={item} className={small} onClick={() => show(item)}>
                      {item}
                    </Button>
                  ))}
                </div>
              </div>
            </div>
            <footer className="flex items-center justify-between border-t border-current/10 bg-black/[.018] px-5 py-3 sm:px-8 dark:bg-white/[.02]">
              <button onClick={() => show("Account")} className="flex cursor-pointer items-center gap-3 text-left">
                <span className="grid size-8 place-items-center rounded-full bg-[#c6ded9] text-xs font-semibold text-[#24514a]">
                  MC
                </span>
                <span className="font-medium">
                  {accountName}
                  <span className={cn(muted, "block text-xs font-normal sm:ml-2 sm:inline")}>{email}</span>
                </span>
                <ChevronRight size={15} />
              </button>
              <Button variant="ghost" className={cn(small, muted)} onClick={() => show("Sign out")}>
                <LogOut />
                Sign out
              </Button>
            </footer>
          </>
        )}
      </section>
      <nav
        aria-label="Preview controls"
        className={cn("flex flex-wrap items-center justify-center gap-2 text-xs", muted)}
      >
        <span className="mr-2">Preview only</span>
        {!signedOut && (
          <>
            <Choice
              label="Connection"
              value={network}
              items={["Online", "Reconnecting", "Offline"]}
              onChange={setNetwork}
            />
            <Button
              variant="ghost"
              className="text-xs"
              disabled={!projects.some((p) => p.name === "Marketing" && !p.missing)}
              onClick={() => setRunning(!running)}
            >
              {running ? "Simulate idle" : "Simulate task"}
            </Button>
          </>
        )}
        <Button aria-label="Restart preview" variant="ghost" className={iconButton} onClick={restart}>
          <RotateCcw />
        </Button>
        <Button
          aria-label="Switch theme"
          variant="ghost"
          className={iconButton}
          onClick={() => setTheme(night ? "light" : "dark")}
        >
          {night ? <Sun /> : <Moon />}
        </Button>
      </nav>
      <Dialog
        open={!!panel}
        onOpenChange={(v) => {
          if (!v) setPanel(null);
        }}
      >
        <DialogContent className="sm:max-w-[420px]">
          <DialogTitle>{connecting ? "Choose a working folder" : panel}</DialogTitle>
          <DialogDescription>
            {folderPanel
              ? panel === "Default location"
                ? "Existing folders stay where they are."
                : panel === "Connect project" && !connecting
                  ? "Select a project in Northwind."
                  : "Choose a sample folder for " + selected + ". No files will move."
              : "Convoy Connect · Desktop preview"}
          </DialogDescription>
          {panel === "Rename computer" && (
            <>
              <Input
                aria-label="Computer name"
                maxLength={52}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
              {confirm("Save", () => setComputer(draft.trim()), !draft.trim())}
            </>
          )}
          {panel === "Connect project" && !connecting && (
            <>
              <Choice
                label="Project"
                value={selected}
                items={available}
                onChange={(v) => {
                  setSelected(v);
                  setDraft(base + "/" + v);
                }}
              />
              <Button onClick={() => setConnecting(true)}>Continue</Button>
            </>
          )}
          {folderPanel && (panel !== "Connect project" || connecting) && (
            <>
              <Input aria-label="Folder location" value={draft} onChange={(e) => setDraft(e.target.value)} />
              {[
                ...new Set(
                  panel === "Default location"
                    ? [root, "~/Desktop/Convoy"]
                    : [base + "/" + selected, "~/Documents/" + selected, "~/Desktop/" + selected]
                ),
              ].map((path) => (
                <Button
                  key={path}
                  variant="outline"
                  className="h-auto justify-start whitespace-normal [overflow-wrap:anywhere]"
                  onClick={() => setDraft(path)}
                >
                  <FolderOpen />
                  {path}
                  {draft === path && <Check className="ml-auto" />}
                </Button>
              ))}
              {duplicate && <p role="alert">Another project already uses this folder.</p>}
              {panel !== "Default location" && busyFolder ? (
                <p>Stop the active task before changing its folder.</p>
              ) : (
                <div className="flex justify-end gap-2">
                  {connecting && (
                    <Button variant="ghost" onClick={() => setConnecting(false)}>
                      Back
                    </Button>
                  )}
                  {confirm(
                    connecting ? "Connect project" : "Use folder",
                    () => (panel === "Default location" ? setBase(draft.trim()) : saveFolder()),
                    !draft.trim() || duplicate
                  )}
                </div>
              )}
            </>
          )}
          {panel === "Disconnect project" && (
            <>
              <p>
                Disconnect {selected} from this computer? Your files will stay in {current?.path}.
              </p>
              {busyFolder ? (
                <p>Stop the active task first.</p>
              ) : (
                confirm("Disconnect", () => setProjects(projects.filter((p) => p.name !== selected)))
              )}
            </>
          )}
          {panel === "Stop task" && (
            <>
              <p>Stop “{task}”? Changes already made to files will remain.</p>
              {confirm("Stop task", () => setRunning(false))}
            </>
          )}
          {panel === "View thread" && (
            <>
              <strong>Marketing · {task}</strong>
              <p>Claude Code · {working ? "Working" : status}</p>
              <p className={cn(group, "p-4")}>
                I’ve compared the December campaigns. I’m drafting the report with the results by channel.
              </p>
            </>
          )}
          {panel === "Open Convoy" && (
            <>
              <p>In Desktop this opens your workspace in the browser.</p>
              {projects.map((p) => (
                <Button variant="outline" key={p.name} onClick={() => show("Open project", p)}>
                  {p.name}
                  <ArrowUpRight />
                </Button>
              ))}
            </>
          )}
          {(panel === "Open project" || panel === "Show in Finder") && (
            <>
              <strong>{selected}</strong>
              <p className="[overflow-wrap:anywhere]">{current?.path}</p>
              <p>
                {panel === "Show in Finder"
                  ? "Desktop would reveal this folder in Finder."
                  : "Desktop would open this project in Convoy on the web."}
              </p>
            </>
          )}
          {(panel === "Account" || panel === "Manage account") && (
            <>
              <UserRound />
              <strong>{accountName}</strong>
              <p>{email} · Northwind</p>
              {panel === "Account" ? (
                <Button onClick={() => show("Manage account")}>
                  Manage account <ArrowUpRight />
                </Button>
              ) : (
                <p>Desktop would open account settings in your browser.</p>
              )}
            </>
          )}
          {panel === "Sign out" && (
            <>
              <p>
                Sign out of {email} on this computer? {running && "This stops the active task. "}Local files stay on
                this Mac.
              </p>
              <p>{projects.map((p) => p.name).join(", ")}</p>
              {confirm("Sign out", () => setSignedOut(true))}
            </>
          )}
          {panel === "Check for updates" && <p>Convoy Connect 1.8.0 is up to date.</p>}
          {panel === "View logs" && (
            <pre className="text-xs whitespace-pre-wrap">
              {[
                "09:40  Started Convoy Connect",
                "09:41  Checked project folders",
                "09:42  " + status,
                working ? "09:43  Started Marketing task" : "",
              ].join("\n")}
            </pre>
          )}
          {panel === "Diagnostics" && (
            <>
              <pre className="text-xs whitespace-pre-wrap">{diagnostics}</pre>
              <Button
                onClick={async () => {
                  await navigator.clipboard.writeText(diagnostics);
                  setCopied(true);
                }}
              >
                {copied ? "Copied" : "Copy diagnostics"}
              </Button>
            </>
          )}
          {(panel === "Install agent" || panel === "Sign in") && (
            <>
              <agent.icon width={36} height={36} />
              <strong>{agent.name}</strong>
              <a className="underline" target="_blank" rel="noreferrer" href={agent.guide}>
                Open official setup guide
              </a>
              <p>This preview simulates setup on your computer.</p>
              <Button onClick={() => setAgentStatus(panel === "Install agent" ? "Sign-in required" : "Ready")}>
                {panel === "Install agent" ? "Simulate installation" : "Simulate sign-in"}
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}
