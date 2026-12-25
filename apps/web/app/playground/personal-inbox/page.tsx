"use client";

import { Command } from "cmdk";
import { useEffect, useRef, useState } from "react";
import {
  Archive,
  ChevronDown,
  PanelLeft,
  Moon,
  Sun,
  House,
  Command as CommandIcon,
  Folder,
  CalendarDays,
  CornerDownLeft,
  ArchiveRestore,
  ArrowLeft,
  ArrowUp,
  Bell,
  Bot,
  Box,
  Check,
  ChevronLeft,
  ArrowUpRight,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  CodeXml,
  FileText,
  GitPullRequest,
  Globe,
  Hash,
  Inbox,
  Layers,
  ListChecks,
  Mail,
  Menu,
  MessagesSquare,
  Orbit,
  PanelsTopLeft,
  RadioTower,
  Search,
  Smartphone,
  Sparkles,
  Terminal,
  X,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const projects = [
  { name: "Convoy", icon: Layers, color: "text-indigo-500", lists: ["Engineering", "Design", "Bugs", "Launch"] },
  { name: "Mobile", icon: Smartphone, color: "text-orange-500", lists: ["iOS", "Android", "Beta feedback"] },
  { name: "Website", icon: Globe, color: "text-teal-500", lists: ["Design", "Growth"] },
  { name: "Developer tools", icon: Terminal, color: "text-blue-500", lists: ["CLI", "Extensions"] },
  { name: "Documentation", icon: FileText, color: "text-purple-500", lists: ["Guides", "API reference"] },
  { name: "Orbit", icon: Orbit, color: "text-pink-500", lists: ["Ideas", "Next up"] },
  { name: "Studio", icon: PanelsTopLeft, color: "text-sky-500", lists: ["Clients", "Invoices"] },
  { name: "Lab", icon: Box, color: "text-amber-500", lists: ["Experiments", "Reading"] },
];
const orgs = ["OpenSana", "Personal"];
const orgOf = (id: number) => (id < 5 ? 0 : 1);
const followUps = [
  ["Review accessibility feedback", "Fix the empty state", "Verify release notes"],
  ["Test passkeys on Android", "Invite the next beta group"],
  ["Check trial conversions"],
  ["Document the extension API"],
  ["Add request examples"],
  ["Choose a calendar provider"],
  ["Reconcile October payments"],
  ["Read the evaluation report"],
];
const tasks = [
  "Set a default for new workspaces",
  "Polish the sign-in flow",
  "Publish the pricing page",
  "Update the CLI installer",
  "Write the quickstart",
  "Sync calendar events",
  "Send the design proposal",
  "Compare search models",
];
const sources = {
  Atlas: [Bot, "bg-indigo-500 text-white"],
  Slack: [Hash, "bg-fuchsia-100 text-fuchsia-800"],
  Scout: [Sparkles, "bg-teal-600 text-white"],
  Email: [Mail, "bg-sky-100 text-sky-800"],
  Forge: [CodeXml, "bg-orange-100 text-orange-800"],
} as const;
type Message = {
  source: keyof typeof sources;
  sender?: string;
  project: number;
  time: string;
  title: string;
  body: string;
  choices?: string[][];
  context: string;
  done?: boolean;
};
const messages: Message[] = [
  {
    source: "Atlas",
    project: 0,
    time: "9:42 AM",
    title: "Which view should open by default?",
    context: "OS-3241",
    body: "I’ve finished the workspace switcher. There’s one decision left before I wire up onboarding. Where should we land people when they open a workspace for the first time?",
    choices: [
      ["All projects", "Show work across the whole organization."],
      ["First project", "Open the first project they have access to."],
      ["Ask during setup", "Let each person choose their starting view."],
    ],
  },
  {
    source: "Slack",
    sender: "Maya Chen",
    project: 1,
    time: "9:28 AM",
    title: "Mention in #mobile",
    context: "#mobile",
    body: "Can you take a look at the new sign-in flow before we send the beta out? I’ve added the latest screens to the task.",
  },
  {
    source: "Scout",
    project: 5,
    time: "9:14 AM",
    title: "Calendar sync is ready for review",
    context: "ORB-82",
    body: "I fixed the duplicate events after reconnecting a calendar and added coverage for recurring meetings. All 24 checks passed.",
    done: true,
  },
  {
    source: "Email",
    sender: "Leo Martin",
    project: 6,
    time: "8:51 AM",
    title: "Re: Design proposal",
    context: "leo@example.com",
    body: "Thursday works for me. Could you send over the revised scope before our call?",
  },
  {
    source: "Forge",
    project: 3,
    time: "8:32 AM",
    title: "Installer checks passed",
    context: "DEV-117",
    body: "I verified the installer on macOS and Linux. Both installs completed without warnings.",
    done: true,
  },
  {
    source: "Slack",
    sender: "Sam Rivera",
    project: 2,
    time: "Yesterday",
    title: "Thread in #launch",
    context: "#launch",
    body: "The pricing page is up on staging. Are we ready to publish?",
  },
  {
    source: "Atlas",
    project: 4,
    time: "Yesterday",
    title: "Pick a quickstart example",
    context: "DOC-42",
    body: "Which example should lead the new developer guide?",
    choices: [
      ["Create a task", "Start with a single command."],
      ["Run an assistant", "Walk through a complete session."],
    ],
  },
  {
    source: "Email",
    sender: "Ada Kim",
    project: 7,
    time: "Monday",
    title: "Search results",
    context: "ada@example.com",
    body: "I’ve finished comparing the two models. Want to go through the results together?",
  },
];

function Sender({ item }: { item: Message }) {
  const [Icon, color] = sources[item.source];
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", color)}>
      <Icon size={20} />
    </span>
  );
}
const tools: [string, LucideIcon][] = [
  ["Tasks", ListChecks],
  ["Threads", MessagesSquare],
  ["Pull requests", GitPullRequest],
];
const owners = [
  ["JD", "Jamie Davis", "bg-amber-100 text-amber-900"],
  ["MC", "Maya Chen", "bg-indigo-100 text-indigo-800"],
  ["SR", "Sam Rivera", "bg-rose-100 text-rose-800"],
  ["AK", "Ada Kim", "bg-teal-100 text-teal-800"],
];
const due = ["Today", "Dec 28", "Tomorrow", "Jan 4"];
const prefixes = ["OS", "MOB", "WEB", "DEV", "DOC", "ORB", "ST", "LAB"];
function ProjectMark({ index }: { index: number }) {
  const { icon: Icon, color } = projects[index];
  return (
    <span className={cn("relative grid size-[15px] shrink-0 place-items-center", color)}>
      <span className="absolute inset-0 rounded-[4px] bg-current" />
      <Icon className="relative text-white" size={12} strokeWidth={1.8} />
    </span>
  );
}
const all = "All projects";
export default function PersonalInbox() {
  const [compact, setCompact] = useState(false);
  const [dark, setDark] = useState(false);
  const [branches, setBranches] = useState([0, 2, 5]);
  const [sections, setSections] = useState<string[]>([]);
  const [org, setOrg] = useState(0);
  const [views, setViews] = useState(orgs.map(() => ({ project: -1, work: "Projects" })));
  const { project, work } = views[org];
  const [destination, setDestination] = useState("Work");
  const [agent, setAgent] = useState("Atlas");
  const agents = messages.filter((m, i) => !m.sender && messages.findIndex((n) => n.source === m.source) === i);
  const page = destination === "Work" ? work : destination;
  const [expanded, setExpanded] = useState([0, 1, 5]);
  const [completed, setCompleted] = useState(["0-1", "2-0", "4-1", "5-0"]);
  const [drawer, setDrawer] = useState(false);
  const [reading, setReading] = useState(false);
  const [filter, setFilter] = useState("All");
  const [search, setSearch] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const [archived, setArchived] = useState<number[]>([]);
  const [seen, setSeen] = useState([0, 4, 5, 6, 7]);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [choices, setChoices] = useState<Record<number, number>>({});
  const [sent, setSent] = useState<Record<number, string[]>>({});
  const [assistant, setAssistant] = useState("");
  const inbox = page === "Inbox";
  const personal = inbox || page === "Assistants";
  const overview = !personal && project < 0;
  const current = projects[project];
  const jump = useRef<HTMLDialogElement>(null);
  const jumpInput = useRef<HTMLInputElement>(null);
  function showJump() {
    jump.current?.showModal();
    jumpInput.current?.focus();
  }
  const [taskFilter, setTaskFilter] = useState("All tasks");
  const [query, setQuery] = useState("");
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (jump.current?.open) jump.current.close();
        else showJump();
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);
  const taskView = page === "Projects" || (!personal && current && (page === "Tasks" || current.lists.includes(page)));
  const quick = (
    <button
      onClick={showJump}
      className="mb-2 flex h-8 w-full items-center gap-3 rounded-lg border bg-sidebar px-2 text-[13px] text-muted-foreground shadow-xs hover:border-ring"
    >
      <CommandIcon size={14} /> Jump to… <kbd className="ml-auto text-[11px]">⌘ K</kbd>
    </button>
  );
  const scoped = projects.map((_, i) => i).filter((i) => orgOf(i) === org);
  const visible = messages
    .map((_, i) => i)
    .filter((i) => {
      const m = messages[i];
      return (
        archived.includes(i) === (filter === "Archived") &&
        (filter !== "Needs reply" || (!m.done && !sent[i])) &&
        (!assistant || m.source === assistant) &&
        [m.sender, m.source, m.title, m.body, projects[m.project].name, orgs[orgOf(m.project)]]
          .join(" ")
          .toLowerCase()
          .includes(search?.toLowerCase() ?? "")
      );
    });
  const id = visible.includes(selected) ? selected : visible[0];
  const item = messages[id];
  const draft = drafts[id] ?? "";
  const answer = item?.choices?.[choices[id]]?.[0];
  function navigate(name: string, nextOrg = org, nextProject = project) {
    jump.current?.close();
    setTaskFilter("All tasks");
    setOrg(nextOrg);
    if (name === "Inbox" || name === "Assistants" || name === "Work") setDestination(name);
    else {
      setDestination("Work");
      setViews(views.map((old, i) => (i === nextOrg ? { project: nextProject, work: name } : old)));
    }
    setDrawer(false);
  }
  function openProject(index: number) {
    navigate("Tasks", orgOf(index), index);
  }
  function open(index: number) {
    setSelected(index);
    setSeen([...seen, index]);
    setReading(true);
  }
  function row(name: string, Icon: LucideIcon) {
    return (
      <button
        key={name}
        onClick={() => navigate(name)}
        className={cn(
          "flex h-9 w-full items-center gap-3 rounded-lg px-2.5 hover:bg-muted",
          page === name && "bg-muted font-medium text-foreground"
        )}
      >
        <Icon size={16} />
        {name === "Projects" ? all : name}
      </button>
    );
  }
  function matches(i: number, j: number) {
    const done = completed.includes(i + "-" + j);
    return (
      (taskFilter === "All tasks" || (taskFilter === "Open" && !done) || (taskFilter === "Mine" && (i * 3 + j) % owners.length === 0)) &&
      (!current?.lists.includes(page) || projects[i].lists[j] === page)
    );
  }
  const filtered = scoped.filter((i) => projects[i].lists.some((_, j) => matches(i, j)));
  function taskRows(i: number) {
    return projects[i].lists.map((list, j) => {
      if (!matches(i, j)) return null;
      const [initials, fullName, tint] = owners[(i * 3 + j) % owners.length];
      const key = i + "-" + j;
      const done = completed.includes(key);
      const title = j === 0 ? tasks[i] : followUps[i][j - 1];
      return (
        <button
          key={key}
          aria-pressed={done}
          className="flex w-full items-center gap-3 border-b border-border/60 px-3 py-3 text-left last:border-0 hover:bg-muted/60"
          onClick={() => setCompleted(done ? completed.filter((k) => k !== key) : [...completed, key])}
        >
          {done ? (
            <CircleCheck className="shrink-0 text-success" size={16} />
          ) : (
            <CircleDashed className="shrink-0 text-muted-foreground" size={16} />
          )}
          <span className="hidden w-16 shrink-0 font-mono text-[11px] text-muted-foreground xl:block">
            {prefixes[i]}-{i === 0 ? 3241 - j : 182 - i * 9 - j}
          </span>
          <span className={cn("min-w-0 flex-1", done && "text-muted-foreground line-through")}>{title}</span>
          <span className="hidden rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground sm:block">{list}</span>
          <span className="hidden w-24 items-center justify-end gap-1.5 text-xs text-muted-foreground md:flex">
            {!done && (
              <>
                <CalendarDays size={13} />
                {due[(i + j) % due.length]}
              </>
            )}
          </span>
          <span
            title={fullName}
            className={cn("ml-1 grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-semibold", tint)}
          >
            {initials}
          </span>
        </button>
      );
    });
  }
  const destinations: [string, LucideIcon][] = [
    ["Inbox", Inbox],
    ["Assistants", Bot],
  ];
  const tabs: [string, LucideIcon][] = [
    ["Projects", Folder],
    ["Watchtower", RadioTower],
    ["Notifications", Bell],
  ];
  const menu = (
    <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="Open navigation" onClick={() => setDrawer(true)}>
      <Menu />
    </Button>
  );
  function section(name: string, children: React.ReactNode) {
    const closed = sections.includes(name);
    return (
      <div className="-mx-4 mt-4 border-t px-4 pt-3">
        <button
          aria-expanded={!closed}
          className="mb-1 flex h-8 w-full items-center gap-1.5 px-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
          onClick={() => setSections(closed ? sections.filter((s) => s !== name) : [...sections, name])}
        >
          <ChevronDown size={13} className={closed ? "-rotate-90" : ""} />
          {name}
        </button>
        {!closed && children}
      </div>
    );
  }
  const rail = "relative grid size-[34px] shrink-0 place-items-center rounded-lg hover:bg-accent aria-[current=page]:bg-accent";
  const panel = "hidden lg:grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted";
  const header = "flex h-14 shrink-0 items-center gap-2 border-b px-5 font-semibold";
  return (
    <div
      className={cn(
        "flex h-dvh bg-background text-sm text-foreground [&_button]:cursor-pointer [&_svg]:stroke-[1.55]",
        dark
          ? "dark [--background:#1d1e20] [--sidebar:#191a1c] [--muted:#2a2b2e] [--accent:#313236] [--border:#343538]"
          : "[--background:#fff] [--sidebar:#f9f9fa] [--foreground:#202124] [--muted:#f0f0f1] [--accent:#eaeaec] [--border:#e9e9eb] [--muted-foreground:#808187] [--primary:#171719] [--primary-foreground:#fff]"
      )}
    >
      <dialog
        ref={jump}
        aria-label="Jump to"
        onClose={() => setQuery("")}
        onClick={(e) => {
          if (e.target === e.currentTarget) jump.current?.close();
        }}
        className="fixed inset-0 mx-auto mt-[14vh] w-[min(520px,94vw)] rounded-2xl border bg-background text-foreground shadow-2xl backdrop:bg-black/30"
      >
        <Command
          key={org}
          loop
          label="Choose destination"
          className="[&_[cmdk-item]]:flex [&_[cmdk-item]]:cursor-pointer [&_[cmdk-item]]:items-center [&_[cmdk-item]]:gap-3 [&_[cmdk-item]]:rounded-lg [&_[cmdk-item]]:px-3 [&_[cmdk-item]]:py-2 [&_[cmdk-item][aria-selected=true]]:bg-muted [&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-2 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground"
        >
          <div className="flex items-center gap-3 border-b px-5 py-4">
            <Search size={18} />
            <Command.Input
              ref={jumpInput}
              aria-label="Find destination"
              value={query}
              onValueChange={setQuery}
              placeholder="Find a project, list or organization…"
              className="w-full outline-none"
            />
            <button onClick={() => jump.current?.close()} aria-label="Close">
              <X size={16} />
            </button>
          </div>
          <Command.List className="max-h-[52vh] overflow-auto p-2">
            <Command.Empty className="p-5 text-muted-foreground">No matches</Command.Empty>
            {orgs.map((name, n) => (
              <Command.Group heading={name} key={name}>
                <Command.Item value={name + " All projects"} onSelect={() => navigate("Projects", n, -1)}>
                  <Box size={18} />
                  {name} · All projects
                </Command.Item>
                {projects.map(
                  (p, i) =>
                    orgOf(i) === n && (
                      <Command.Item key={i} value={name + " " + p.name} onSelect={() => openProject(i)}>
                        <ProjectMark index={i} />
                        {p.name}
                        {project === i && !personal && <Check size={15} className="ml-auto" />}
                      </Command.Item>
                    )
                )}
              </Command.Group>
            ))}
            <Command.Group heading="Lists">
              {projects.flatMap((p, i) =>
                p.lists.map((list) => (
                  <Command.Item
                    key={i + list}
                    value={orgs[orgOf(i)] + " " + p.name + " " + list}
                    onSelect={() => navigate(list, orgOf(i), i)}
                  >
                    <Hash size={15} />
                    {list}
                    <span className="ml-auto text-xs text-muted-foreground">{p.name}</span>
                  </Command.Item>
                ))
              )}
            </Command.Group>
          </Command.List>
          <div className="flex items-center justify-end gap-2 border-t px-5 py-3 text-xs text-muted-foreground">
            ↑ ↓ Navigate <CornerDownLeft size={13} /> Open
          </div>
        </Command>
      </dialog>
      {drawer && (
        <button aria-label="Close navigation" className="fixed inset-0 z-10 bg-black/40 lg:hidden" onClick={() => setDrawer(false)} />
      )}
      <div className={cn("fixed inset-y-0 left-0 z-20 flex max-w-[92vw] lg:static lg:flex", !drawer && "hidden")}>
        <nav aria-label="Destinations" className="flex w-14 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r bg-sidebar pb-4">
          <button
            className="mb-2 grid h-14 w-full shrink-0 place-items-center border-b"
            title={compact ? "Expand sidebar" : "All projects"}
            aria-label={compact ? "Expand sidebar" : "Organization home"}
            onClick={() => {
              if (compact && !inbox) setCompact(false);
              else navigate("Projects", org, -1);
            }}
          >
            {compact && !inbox ? (
              <PanelLeft size={18} />
            ) : (
              <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                <path d="M2 7 12 2 22 7 12 12Z" />
                <path d="m3 12 9 4.5 9-4.5M3 17l9 4.5 9-4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            )}
          </button>
          <button
            title="All projects"
            aria-label="All projects"
            className={rail}
            aria-current={page === "Projects" ? "page" : undefined}
            onClick={() => navigate("Projects", org, -1)}
          >
            <House size={17} />
          </button>
          <button title="Jump to" aria-label="Jump to" className={rail} onClick={showJump}>
            <Search size={17} />
          </button>
          {destinations.map(([name, Icon]) => (
            <button
              key={name}
              title={name}
              aria-label={name}
              className={rail}
              aria-current={destination === name ? "page" : undefined}
              onClick={() => {
                navigate(name);
                if (name === "Inbox") {
                  setAssistant("");
                  setReading(false);
                }
              }}
            >
              <Icon size={17} />
              {name === "Inbox" && messages.some((_, i) => !seen.includes(i) && !archived.includes(i)) && (
                <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-info ring-2 ring-sidebar" />
              )}
            </button>
          ))}
          <div className="my-2 w-full border-t" />
          {tabs.slice(1).map(([name, Icon]) => (
            <button
              key={name}
              title={orgs[org] + " · " + name}
              aria-label={name}
              className={rail}
              aria-current={page === name ? "page" : undefined}
              onClick={() => navigate(name, org, -1)}
            >
              <Icon size={17} />
            </button>
          ))}
          <div className="my-2 w-full border-t" />
          {scoped.map((i) => (
            <button
              key={i}
              className={rail}
              title={projects[i].name}
              aria-label={"Open " + projects[i].name}
              aria-current={!personal && project === i ? "page" : undefined}
              onClick={() => openProject(i)}
            >
              <ProjectMark index={i} />
            </button>
          ))}
          <div className="mt-auto pt-5" />
          <button className={rail} title="Switch theme" aria-label="Switch theme" onClick={() => setDark(!dark)}>
            {dark ? <Moon size={17} /> : <Sun size={17} />}
          </button>
          <label className={cn(rail, "focus-within:ring-1")} title="Switch organization">
            <Layers size={17} />
            <select
              className="absolute inset-0 w-full cursor-pointer opacity-0"
              value={org}
              aria-label="Switch organization"
              onChange={(e) => navigate("Work", Number(e.target.value))}
            >
              {orgs.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <span
            title="Jamie Davis"
            className="mt-2 grid size-7 shrink-0 place-items-center rounded-lg bg-linear-to-br from-indigo-600 via-violet-400 to-rose-300 text-[10px] font-semibold text-white"
          >
            JD
          </span>
        </nav>
        {!inbox && (
          <aside className={cn("w-[232px] overflow-y-auto border-r bg-background px-4 pb-5 text-[14px]", compact && "lg:hidden")}>
            <div className="-mx-4 mb-3 flex h-14 items-center gap-2 border-b px-4">
              {personal ? (
                <span className="flex flex-1 items-center gap-2 font-medium">
                  <Bot size={18} />
                  Assistants
                </span>
              ) : (
                <label className="relative flex flex-1 items-center gap-2.5 font-medium focus-within:ring-1">
                  <span
                    className={cn(
                      "size-5 rounded-md shadow-inner",
                      org === 0
                        ? "bg-[radial-gradient(circle_at_75%_70%,#ff468e,#9728ff_45%,#2345ff_80%)]"
                        : "bg-linear-to-br from-cyan-300 to-teal-600"
                    )}
                  />
                  {orgs[org]}
                  <ChevronDown size={13} />
                  <select
                    className="absolute inset-0 w-full cursor-pointer opacity-0"
                    aria-label="Organization"
                    value={org}
                    onChange={(e) => navigate("Work", Number(e.target.value))}
                  >
                    {orgs.map((name, i) => (
                      <option key={name} value={i}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button className={panel} title="Collapse sidebar" aria-label="Collapse sidebar" onClick={() => setCompact(true)}>
                <PanelLeft size={17} />
              </button>
            </div>
            {quick}
            {overview ? (
              <>
                {tabs.map(([name, Icon]) => row(name, Icon))}
                {section(
                  "Projects",
                  scoped.map((i) => {
                    const active = branches.includes(i);
                    return (
                      <div key={i}>
                        <div className="flex h-9 items-center gap-1 rounded-lg px-2.5 hover:bg-muted">
                          <button className="flex h-full flex-1 items-center gap-3 text-left" onClick={() => openProject(i)}>
                            <ProjectMark index={i} />
                            {projects[i].name}
                          </button>
                          <button
                            aria-label={"Show lists for " + projects[i].name}
                            aria-expanded={active}
                            onClick={() => setBranches(active ? branches.filter((k) => k !== i) : [...branches, i])}
                            className="grid size-5 place-items-center rounded hover:bg-accent"
                          >
                            <ChevronDown size={13} className={active ? "rotate-180" : ""} />
                          </button>
                        </div>
                        {active &&
                          projects[i].lists.map((name, j) => (
                            <button
                              key={name}
                              className="flex h-8 w-full items-center justify-between rounded-lg pl-[37px] pr-3 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground"
                              onClick={() => navigate(name, org, i)}
                            >
                              {name}
                              <span className="text-[11px] tabular-nums">{completed.includes(i + "-" + j) ? 0 : 1}</span>
                            </button>
                          ))}
                      </div>
                    );
                  })
                )}
              </>
            ) : current && !personal ? (
              <>
                <button
                  className="flex h-9 w-full items-center gap-3 rounded-lg px-2.5 hover:bg-muted"
                  onClick={() => navigate("Projects", org, -1)}
                >
                  <ArrowLeft size={16} />
                  {all}
                </button>
                {section(
                  current.name,
                  tools.map(([name, Icon]) => row(name, Icon))
                )}
                {section(
                  "Pinned lists",
                  current.lists.map((list) => row(list, Hash))
                )}
              </>
            ) : (
              <>
                {agents.map((m) => (
                  <button
                    key={m.source}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-lg p-2 hover:bg-accent",
                      agent === m.source && "bg-sidebar-accent font-semibold"
                    )}
                    onClick={() => {
                      setAgent(m.source);
                      setDrawer(false);
                    }}
                  >
                    <Sender item={m} />
                    {m.source}
                  </button>
                ))}
              </>
            )}
          </aside>
        )}
      </div>
      <div className="flex min-w-0 flex-1">
        {inbox ? (
          <div className="flex min-w-0 flex-1">
            <section
              className={cn("w-full shrink-0 flex-col border-r bg-sidebar md:flex md:w-[320px] xl:w-[360px]", reading ? "hidden" : "flex")}
            >
              <div className={header}>
                {menu}
                <h1 className="text-base">Inbox</h1>
                <span className="text-xs font-normal text-muted-foreground">All organizations</span>
                <Button
                  className="ml-auto"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Toggle search"
                  onClick={() => setSearch(search === null ? "" : null)}
                >
                  {search === null ? <Search /> : <X />}
                </Button>
              </div>
              {search !== null && (
                <input
                  autoFocus
                  className="m-3 rounded-md border p-2"
                  placeholder="Search inbox"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              )}
              <div className="flex gap-2 border-b px-4 py-3">
                {["All", "Needs reply", "Archived"].map((f) => (
                  <button
                    key={f}
                    className={cn(
                      "rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-accent",
                      f === filter && "bg-muted text-foreground"
                    )}
                    onClick={() => setFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
              {assistant && (
                <button className="flex items-center gap-2 p-3" onClick={() => setAssistant("")}>
                  {assistant}
                  <X size={14} />
                </button>
              )}
              <div className="overflow-auto p-2">
                {visible.map((i) => {
                  const m = messages[i];
                  return (
                    <button
                      key={i}
                      onClick={() => open(i)}
                      className={cn("flex w-full gap-3 rounded-xl p-3 text-left hover:bg-muted", i === id && "bg-accent hover:bg-accent")}
                    >
                      <Sender item={m} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2 font-semibold">
                          {m.sender ?? m.source}
                          {!seen.includes(i) && <span className="size-1.5 rounded-full bg-info" />}
                          <span className="ml-auto text-[11px] font-normal text-muted-foreground">{m.time}</span>
                        </span>
                        <span className="my-0.5 block truncate text-[13px]">{m.title}</span>
                        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          {m.done && <CircleCheck size={13} className="text-success" />}
                          {sent[i] && <Check size={13} />}
                          {projects[m.project].name} · {m.sender ? m.source : m.context}
                        </span>
                      </span>
                    </button>
                  );
                })}
                {!visible.length && <p className="p-5 text-muted-foreground">No messages here.</p>}
              </div>
            </section>
            <main className={cn("min-w-0 flex-1 flex-col md:flex", reading ? "flex" : "hidden")}>
              {item ? (
                <>
                  <div className={header}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="md:hidden"
                      aria-label="Back to inbox"
                      onClick={() => setReading(false)}
                    >
                      <ArrowLeft />
                    </Button>
                    <button
                      className="truncate text-xs font-medium text-muted-foreground hover:underline"
                      onClick={() => openProject(item.project)}
                    >
                      {orgs[orgOf(item.project)]} / {projects[item.project].name}
                    </button>
                    <Button
                      className="ml-auto"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setArchived(archived.includes(id) ? archived.filter((i) => i !== id) : [...archived, id]);
                        setReading(false);
                      }}
                    >
                      {archived.includes(id) ? (
                        <>
                          <ArchiveRestore />
                          Restore
                        </>
                      ) : (
                        <>
                          <Archive />
                          Archive
                        </>
                      )}
                    </Button>
                    {[ChevronLeft, ChevronRight].map((Icon, i) => {
                      const next = visible[visible.indexOf(id) + (i ? 1 : -1)];
                      return (
                        <Button
                          key={i}
                          aria-label={i ? "Next" : "Previous"}
                          variant="ghost"
                          size="icon-sm"
                          disabled={next === undefined}
                          onClick={() => open(next)}
                        >
                          <Icon />
                        </Button>
                      );
                    })}
                  </div>
                  <div className="overflow-auto">
                    <article className="mx-auto max-w-[720px] px-6 py-9 xl:px-12">
                      <h2 className="mb-6 text-2xl font-semibold tracking-tight">{item.title}</h2>
                      <div className="flex items-center gap-3">
                        <Sender item={item} />
                        <div>
                          <strong className="font-semibold">{item.sender ?? item.source}</strong>
                          <p className="text-xs text-muted-foreground">
                            {item.sender ? item.source : "AI assistant"} · {item.context}
                          </p>
                        </div>
                        <span className="ml-auto text-xs text-muted-foreground">{item.time}</span>
                      </div>
                      <p className="my-6 text-[15px] leading-6">{item.body}</p>
                      {!sent[id] &&
                        item.choices?.map(([title, desc], i) => (
                          <button
                            key={title}
                            aria-pressed={choices[id] === i}
                            onClick={() => setChoices({ ...choices, [id]: choices[id] === i ? -1 : i })}
                            className={cn(
                              "mb-2 flex w-full items-center gap-4 rounded-xl border px-4 py-3 text-left hover:bg-muted",
                              choices[id] === i && "border-indigo-500 bg-indigo-500/5"
                            )}
                          >
                            <span
                              className={cn(
                                "grid size-7 shrink-0 place-items-center rounded-md border text-xs font-semibold",
                                choices[id] === i && "bg-indigo-500 text-white"
                              )}
                            >
                              {"ABC"[i]}
                            </span>
                            <span>
                              <span className="block font-medium">{title}</span>
                              <span className="text-[13px] text-muted-foreground">{desc}</span>
                            </span>
                          </button>
                        ))}
                      {sent[id]?.map((reply, i) => (
                        <div key={i} className="my-4 whitespace-pre-wrap break-words rounded-xl bg-muted p-4">
                          <p className="mb-1 text-xs text-muted-foreground">You · Sent</p>
                          {reply}
                        </div>
                      ))}
                      <div className="mt-6 rounded-xl border p-3 shadow-sm focus-within:border-ring">
                        <textarea
                          className="min-h-16 w-full resize-none p-1 outline-none"
                          value={draft}
                          onChange={(e) => setDrafts({ ...drafts, [id]: e.target.value })}
                          placeholder={answer ? "Add a note (optional)" : "Reply to " + (item.sender ?? item.source) + "…"}
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="pl-1 text-xs text-muted-foreground">{answer ?? (item.sender ? "via " + item.source : "")}</span>
                          <Button
                            size="sm"
                            disabled={!answer && !draft.trim()}
                            onClick={() => {
                              setSent({ ...sent, [id]: [...(sent[id] ?? []), [answer, draft.trim()].filter(Boolean).join("\n")] });
                              setDrafts({ ...drafts, [id]: "" });
                              setChoices({ ...choices, [id]: -1 });
                            }}
                          >
                            Send reply
                            <ArrowUp />
                          </Button>
                        </div>
                      </div>
                    </article>
                  </div>
                </>
              ) : (
                <p className="m-auto text-muted-foreground">No message selected</p>
              )}
            </main>
          </div>
        ) : (
          <main className="min-w-0 flex-1 overflow-auto">
            <div className="mx-auto max-w-6xl px-4 py-6 sm:px-9 sm:py-8">
              <h1 className="mb-6 flex items-center gap-3 text-xl font-semibold tracking-tight">
                {menu}
                {personal ? agent : page === "Projects" ? all : page}
              </h1>
              {taskView && (
                <div className="mb-5 flex items-center gap-5 border-b">
                  {["All tasks", "Open", "Mine"].map((label) => (
                    <button
                      key={label}
                      onClick={() => setTaskFilter(label)}
                      className={cn(
                        "-mb-px border-b-2 border-transparent pb-3 text-[13px] font-medium text-muted-foreground hover:text-foreground",
                        label === taskFilter && "border-foreground text-foreground"
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {taskView && !(overview ? filtered.length : filtered.includes(project)) && (
                <p className="mb-4 text-muted-foreground">No matching tasks.</p>
              )}
              {personal ? (
                <>
                  <p className="mb-3 text-xs font-medium text-muted-foreground">Recent messages</p>
                  {messages.map(
                    (m, i) =>
                      m.source === agent && (
                        <button
                          key={i}
                          onClick={() => {
                            navigate("Inbox");
                            setFilter(archived.includes(i) ? "Archived" : "All");
                            setSearch(null);
                            setAssistant(agent);
                            open(i);
                          }}
                          className="flex w-full items-center gap-3 border-b py-4 text-left hover:bg-muted"
                        >
                          <Sender item={m} />
                          <span>
                            <span className="block font-medium">{m.title}</span>
                            <span className="text-xs text-muted-foreground">
                              {projects[m.project].name} · {m.context}
                            </span>
                          </span>
                          <ChevronRight className="ml-auto" size={16} />
                        </button>
                      )
                  )}
                </>
              ) : page === "Projects" ? (
                <>
                  <div className="mb-3 flex justify-between text-xs text-muted-foreground">
                    <span>
                      {filtered.length} {filtered.length === 1 ? "project" : "projects"}
                    </span>
                    <button
                      className="hover:text-foreground"
                      onClick={() =>
                        setExpanded(
                          filtered.every((i) => expanded.includes(i))
                            ? expanded.filter((i) => !filtered.includes(i))
                            : [...expanded.filter((i) => !filtered.includes(i)), ...filtered]
                        )
                      }
                    >
                      {filtered.every((i) => expanded.includes(i)) ? "Collapse all" : "Expand all"}
                    </button>
                  </div>
                  <div className="divide-y overflow-hidden rounded-xl border">
                    {filtered.map((i) => {
                      const p = projects[i];
                      const active = expanded.includes(i);
                      const count = p.lists.filter((_, j) => completed.includes(i + "-" + j)).length;
                      return (
                        <section key={i}>
                          <div className="flex items-center gap-2 bg-muted/50 px-2 py-2 sm:gap-3 sm:px-4">
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={"Toggle " + p.name}
                              aria-expanded={active}
                              onClick={() => setExpanded(active ? expanded.filter((n) => n !== i) : [...expanded, i])}
                            >
                              <ChevronRight className={cn(active && "rotate-90")} />
                            </Button>
                            <button
                              className="group flex flex-1 items-center gap-3 text-left font-semibold hover:underline"
                              onClick={() => openProject(i)}
                            >
                              <ProjectMark index={i} />
                              {p.name}
                              <ArrowUpRight
                                size={15}
                                className="text-muted-foreground opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
                              />
                            </button>
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {count} / {p.lists.length} tasks
                            </span>
                            <div className="hidden h-1.5 w-20 overflow-hidden rounded-full bg-muted sm:block">
                              <div className="h-full bg-foreground/65" style={{ width: (100 * count) / p.lists.length + "%" }} />
                            </div>
                          </div>
                          {active && <div className="px-1 sm:px-4">{taskRows(i)}</div>}
                        </section>
                      );
                    })}
                  </div>
                </>
              ) : overview ? (
                scoped.map((i) => (
                  <button key={i} onClick={() => openProject(i)} className="flex w-full gap-3 border-b py-4 text-left hover:bg-muted">
                    {page === "Watchtower" ? <CircleCheck className="text-success" size={18} /> : <Bell size={18} />}
                    {projects[i].name} · {page === "Watchtower" ? "Checks passed" : "New comment"} · {tasks[i]}
                  </button>
                ))
              ) : page === "Threads" || page === "Pull requests" ? (
                <div className="flex items-center gap-3 border-y py-4">
                  {page === "Threads" ? <MessagesSquare size={17} /> : <GitPullRequest size={17} />}
                  {page === "Threads" ? "Discuss" : "Review changes for"} {tasks[project].toLowerCase()}
                </div>
              ) : (
                taskRows(project)
              )}
            </div>
          </main>
        )}
      </div>
    </div>
  );
}
