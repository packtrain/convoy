"use client";

import { useTheme } from "next-themes";
import { type ComponentType, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Bot,
  CircleHelp,
  Compass,
  Megaphone,
  MessageSquare,
  Check,
  ChevronRight,
  ChevronUp,
  Menu,
  Circle,
  CircleDashed,
  CircleCheck,
  Columns3,
  List,
  Inbox,
  Keyboard,
  X,
  Moon,
  Repeat,
  Sun,
  Zap,
} from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { DOCS_BASE_URL } from "@/lib/navigation/routes";
import { Guide, GuideHeader } from "./guide";
import { Harbor } from "./harbor";
import { PaperFilters, Preview } from "./previews";

function HelpMenu({ onStart, onKeys, mobile = false }: { onStart: () => void; onKeys: () => void; mobile?: boolean }) {
  const Chevron = mobile ? ChevronUp : ChevronRight;
  const item = "gap-2.5 px-2.5 py-2 max-sm:min-h-11";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label="Help & resources"
          className="flex w-full items-center gap-2 rounded-md p-2 text-sm font-normal hover:bg-accent data-[state=open]:bg-accent max-sm:min-h-11"
        >
          <CircleHelp size={16} />
          Help &amp; resources
          <Chevron size={14} className="ml-auto text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={mobile ? "top" : "right"}
        align={mobile ? "start" : "end"}
        sideOffset={8}
        className="w-60 p-1.5 shadow-lg max-sm:w-(--radix-dropdown-menu-trigger-width)"
      >
        <DropdownMenuItem className={item} onSelect={onStart}>
          <Compass />
          Getting started
        </DropdownMenuItem>
        <DropdownMenuItem className={item} onSelect={onKeys}>
          <Keyboard />
          Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {(
          [
            ["Documentation", BookOpen, DOCS_BASE_URL],
            ["Send feedback", MessageSquare, "https://github.com/packtrain/convoy/issues/new/choose"],
            ["What's new", Megaphone, "https://convoy.build/changelog"],
          ] as const
        ).map(([label, Icon, url]) => (
          <DropdownMenuItem key={label} asChild className={item}>
            <a href={url} target="_blank" rel="noopener noreferrer">
              <Icon />
              {label}
              <ArrowUpRight className="ml-auto size-3.5 text-muted-foreground" />
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const templates = {
  Agents: [
    ["Code reviewer", "Review the changes on this task. Flag regressions, explain the impact and suggest a test."],
    ["Bug investigator", "Trace the reported behavior through the codebase and propose a minimal fix. Wait for approval before editing."],
  ],
  Automations: [
    ["Triage incoming bugs", "When a bug enters the Inbox, summarize the report and suggest a priority."],
    ["Draft release notes", "Every Friday at 10 AM, collect completed tasks and draft release notes grouped by feature."],
  ],
};
type Area = keyof typeof templates;
type Screen = Area | "Inbox";
const action = buttonVariants({ variant: "outline", size: "sm" });
const field = "w-full rounded-lg border bg-background p-2 text-sm";

export type LauncherProps = {
  cards: string[][];
  launch: (item: string) => void;
  dismiss: () => void;
};

type Design = { Launcher?: ComponentType<LauncherProps> };

export function Playground({ Launcher }: Design) {
  const [guide, setGuide] = useState(true);
  const [scenario, change] = useState("New project");
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <div className="flex h-dvh flex-col bg-background text-sm text-foreground [&_button]:cursor-pointer">
      <div className="flex items-center justify-end gap-1 border-b bg-muted/50 px-2 sm:gap-3 sm:px-4 py-2 text-xs">
        <span className="mr-auto hidden text-muted-foreground sm:inline">Playground / Getting started{Launcher && " · Setup panel"}</span>
        {!Launcher && (
          <div className="mr-auto flex rounded-lg border bg-background p-0.5 sm:mr-2" role="group" aria-label="Design">
            {["Gallery", "Guide"].map((name) => (
              <button
                key={name}
                aria-pressed={guide === (name === "Guide")}
                onClick={() => setGuide(name === "Guide")}
                className="rounded-md px-2 py-1 font-medium text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <span className="hidden md:inline">Developer</span>
        <select
          aria-label="Developer scenario"
          className="min-w-0 cursor-pointer rounded-md border bg-background px-2 py-1"
          value={scenario}
          onChange={(e) => change(e.target.value)}
        >
          {["New project", "Machine connected", "Invited to team"].map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
        <button aria-label="Toggle theme" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
          <Sun className="hidden dark:block" size={16} />
          <Moon className="dark:hidden" size={16} />
        </button>
      </div>
      <Project Launcher={Launcher} guide={guide} key={scenario} scenario={scenario} />
    </div>
  );
}

function Project({ scenario, guide, Launcher }: Design & { scenario: string; guide: boolean }) {
  const [group, setGroup] = useState(0);
  const invited = scenario === "Invited to team";
  const [connected, connect] = useState(scenario === "Machine connected");
  const [repo, link] = useState(invited);
  const [screen, navigate] = useState<Screen>("Inbox");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [open, show] = useState(false);
  const [detail, select] = useState("");
  const [done, save] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Partial<Record<Area, string[]>>>({});
  const [draft, edit] = useState<string[]>();
  const [board, setBoard] = useState(false);
  const [statuses, setStatuses] = useState([1, 2, 0, 0]);
  const columns = [
    ["To Do", Circle, "text-muted-foreground"],
    ["In Progress", CircleDashed, "text-warning"],
    ["Done", CircleCheck, "text-success"],
  ] as const;
  const tasks = ["Build the checkout page", "Fix the sign-in redirect", "Test offline mode", ...(done.repeat ? [done.repeat] : [])].map(
    (name, index) => ({ name, index, status: statuses[index] })
  );
  const [dense, density] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const reduced = useReducedMotion();
  const cards = [
    ...(!invited
      ? [["invite", "Invite teammates", "Bring your team into Alpine to share tasks and review work together.", "Invite people"]]
      : []),
    [
      "machine",
      connected ? "Add a remote machine" : "Connect your machine",
      connected ? "Keep agents running when your laptop sleeps." : "Run a coding agent in your local repository.",
      connected ? "Add machine" : "Connect",
    ],
    [
      "github",
      repo ? "Link your GitHub account" : "Connect GitHub",
      repo ? "See your pull requests in Convoy." : "Link a repository to this project.",
      repo ? "Link account" : "Connect",
    ],
    ["agent", "Project agents", "Review code with a shared agent.", "Browse templates"],
    ["automation", "Automations", "Triage new bugs as they arrive.", "Try an example"],
    ["repeat", "Recurring tasks", "Schedule work that repeats.", "Set a schedule"],
    ["sections", "Task sections", "Group related tasks in your Inbox.", "Try sections"],
    ["board", "Board view", "See your tasks organized by status.", "Try board view"],
  ];
  const pages = {
    invite: "People",
    machine: "Machines",
    github: "GitHub",
    repeat: "Recurring tasks",
    appearance: "Appearance",
    keys: "Keyboard shortcuts",
    sections: "Inbox",
  };
  const items = {
    machine: connected ? "Remote machine" : "Local machine",
    github: repo ? "Personal GitHub" : "Project repository",
    repeat: "Task name",
    invite: "Teammate email",
    appearance: "Task spacing",
    keys: "Keyboard shortcuts",
  };
  const defaults = {
    machine: connected ? "Build server" : "MacBook Pro",
    github: repo ? "@alex" : "alpine/web",
    repeat: "Review open pull requests",
    invite: "",
    appearance: "",
    keys: "",
  };
  const key = detail as keyof typeof pages;
  const id = detail === "machine" && !connected ? "local" : detail === "github" && !repo ? "repo" : detail;
  function launch(item: string) {
    show(false);
    select("");
    edit(undefined);
    if (item === "board") {
      navigate("Inbox");
      setBoard(true);
      return;
    }
    if (item === "agent" || item === "automation") {
      navigate(item === "agent" ? "Agents" : "Automations");
      return;
    }
    navigate("Inbox");
    if (item === "sections") setBoard(false);
    select(item);
  }
  function finish(data: FormData) {
    const value = String(data.get("value") || "Done");
    if (detail === "sections") setBoard(false);
    if (detail === "appearance") density(value === "Compact");
    if (detail === "machine") connect(true);
    if (detail === "github") link(true);
    select("");
    save({ ...done, [id]: value, ...(detail === "repeat" ? { frequency: String(data.get("frequency")) } : {}) });
    show(false);
  }
  const navigation = (mobile: boolean) => (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
      <div className="mb-6 flex items-center gap-2 p-2 font-semibold">
        <span className="grid size-6 place-items-center rounded-md bg-violet-500 text-white">A</span>Alpine
      </div>
      <div className="mb-2 px-2 text-xs text-muted-foreground">Project</div>
      {(
        [
          ["Inbox", Inbox],
          ["Agents", Bot],
          ["Automations", Zap],
        ] as const
      ).map(([name, Icon]) => (
        <button
          key={name}
          onClick={() => {
            select("");
            navigate(name);
            setDrawerOpen(false);
            edit(undefined);
          }}
          className={`flex items-center gap-2 rounded-md p-2 ${screen === name && (!detail || detail === "sections") ? "bg-sidebar-accent" : "hover:bg-muted"}`}
        >
          <Icon size={16} />
          {name}
        </button>
      ))}
      <div className="mt-auto" />
      {!Launcher && (
        <HelpMenu
          mobile={mobile}
          onStart={() => {
            setDrawerOpen(false);
            show(true);
          }}
          onKeys={() => {
            setDrawerOpen(false);
            launch("keys");
          }}
        />
      )}
      <div className="mt-3 flex items-center gap-2 border-t px-2 pt-3">
        <span className="grid size-7 place-items-center rounded-full bg-muted text-xs">AM</span>Alex Morgan
        {Launcher && (
          <button className="ml-auto" aria-label="Shortcuts" onClick={() => launch("keys")}>
            <Keyboard size={16} />
          </button>
        )}
      </div>
    </div>
  );
  return (
    <div className="relative flex min-h-0 flex-1">
      <PaperFilters />
      <aside className="hidden w-60 flex-col border-r bg-sidebar sm:flex">{navigation(false)}</aside>
      {!dismissed && Launcher && <Launcher cards={cards} launch={launch} dismiss={() => setDismissed(true)} />}
      {!dismissed && !Launcher && (
        <div className="absolute bottom-3 left-3 z-10 w-[216px] sm:bottom-28">
          <button
            onClick={() => show(true)}
            aria-haspopup="dialog"
            className="group block w-full overflow-hidden rounded-xl border bg-card text-left shadow-sm transition hover:border-foreground/30 hover:shadow-md"
          >
            {guide ? (
              <Harbor group={group} />
            ) : (
              <div className="h-[72px]">
                <Preview kind="start" />
              </div>
            )}
            <span className="flex items-center justify-between px-3 py-2 font-medium">
              Getting started
              <ArrowUpRight size={15} className="text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </span>
            <span className="block px-3 pb-3 text-xs leading-4 text-muted-foreground">
              {connected ? "Explore agents and board view" : invited ? "Set up your tools" : "Invite your team and set up your tools"}
            </span>
          </button>
          <Button
            variant="ghost"
            size="icon-xs"
            className="absolute right-1.5 top-1.5 bg-background/85 shadow-sm hover:bg-background"
            aria-label="Dismiss Getting started"
            onClick={() => setDismissed(true)}
          >
            <X />
          </Button>
        </div>
      )}
      <main className={`min-w-0 flex-1 overflow-auto ${dismissed ? "pb-8" : "pb-48 sm:pb-8"}`}>
        <div className="flex items-center gap-2 border-b px-5 py-4 font-medium">
          {Launcher ? (
            "Alpine"
          ) : (
            <>
              <span className="hidden sm:inline">Alpine</span>
              <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
                <SheetTrigger asChild>
                  <button className="-my-2 -ml-2 grid size-10 place-items-center sm:hidden" aria-label="Open sidebar">
                    <Menu size={19} />
                  </button>
                </SheetTrigger>
                <SheetContent side="left" aria-describedby={undefined} className="max-w-80 bg-sidebar p-0">
                  <SheetTitle className="sr-only">Project navigation</SheetTitle>
                  {navigation(true)}
                </SheetContent>
              </Sheet>
            </>
          )}
          <ChevronRight className={Launcher ? "" : "hidden sm:block"} size={14} />
          {detail ? pages[key] : screen}
        </div>
        {Launcher && (
          <div className="flex gap-2 p-3 sm:hidden">
            {(["Inbox", "Agents", "Automations"] as const).map((s) => (
              <button
                key={s}
                className={action}
                onClick={() => {
                  select("");
                  navigate(s);
                  edit(undefined);
                }}
              >
                {s}
              </button>
            ))}
          </div>
        )}
        {detail && detail !== "sections" ? (
          <form
            key={detail}
            className="mx-auto max-w-xl space-y-5 px-5 pt-12"
            onSubmit={(e) => {
              e.preventDefault();
              finish(new FormData(e.currentTarget));
            }}
          >
            <button type="button" className="flex items-center gap-1 text-muted-foreground" onClick={() => select("")}>
              <ArrowLeft size={16} />
              Inbox
            </button>
            <h1 className="text-xl font-semibold">{pages[key]}</h1>
            {detail !== "keys" && (
              <label className="block" htmlFor="setting">
                {items[detail as keyof typeof items]}
              </label>
            )}
            {detail === "keys" ? (
              <div className="space-y-3">
                <p>N · New task in a list</p>
                <p>⌘ / Ctrl + B · Toggle sidebar</p>
              </div>
            ) : detail === "appearance" ? (
              <select id="setting" className={field} defaultValue={dense ? "Compact" : "Comfortable"} name="value">
                <option>Comfortable</option>
                <option>Compact</option>
              </select>
            ) : (
              <input
                id="setting"
                type={detail === "invite" ? "email" : "text"}
                required
                name="value"
                defaultValue={done[id] || defaults[detail as keyof typeof defaults]}
                className={field}
              />
            )}
            {detail === "repeat" && (
              <label className="block">
                Repeat
                <select className={field} name="frequency" defaultValue={done.frequency || "Every Monday"}>
                  <option>Every Monday</option>
                  <option>Every weekday</option>
                  <option>First day of each month</option>
                </select>
              </label>
            )}
            <button className={buttonVariants()}>
              {detail === "invite"
                ? "Preview invitation"
                : detail === "github" || detail === "machine"
                  ? "Simulate connection"
                  : detail === "keys"
                    ? "Close"
                    : "Apply"}
            </button>
          </form>
        ) : screen === "Inbox" ? (
          <div className="p-5">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <h1 className="mr-auto text-lg font-semibold">Inbox</h1>
              <div role="group" aria-label="Inbox view" className="flex rounded-lg bg-muted p-0.5">
                {(
                  [
                    ["List", List],
                    ["Board", Columns3],
                  ] as const
                ).map(([label, Icon]) => (
                  <Button
                    key={label}
                    size="sm"
                    variant={board === (label === "Board") ? "outline" : "ghost"}
                    aria-pressed={board === (label === "Board")}
                    onClick={() => {
                      select("");
                      setBoard(label === "Board");
                    }}
                  >
                    <Icon />
                    {label}
                  </Button>
                ))}
              </div>
              <button className={action} onClick={() => launch("appearance")}>
                Appearance
              </button>
            </div>
            {detail === "sections" ? (
              <form
                className="mb-2 flex items-center gap-2 rounded-md bg-muted p-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  finish(new FormData(e.currentTarget));
                }}
              >
                <input
                  className={field + " min-w-0"}
                  name="value"
                  required
                  aria-label="Section name"
                  placeholder="New section"
                  defaultValue={done.sections}
                />
                <Button size="sm" type="submit">
                  Save
                </Button>
                <Button size="icon-sm" type="button" aria-label="Cancel section" variant="ghost" onClick={() => select("")}>
                  <X />
                </Button>
              </form>
            ) : (
              done.sections && <h2 className="mb-2 rounded-md bg-muted px-3 py-2 font-medium">{done.sections}</h2>
            )}
            {board ? (
              <div className="grid grid-cols-[repeat(3,minmax(205px,1fr))] gap-3 overflow-x-auto">
                {columns.map(([title, Icon, color], column) => {
                  const group = tasks.filter((task) => task.status === column);
                  return (
                    <section key={title} className="min-h-52 space-y-2 rounded-xl bg-muted/50 p-2">
                      <h2 className="flex items-center gap-2 p-1 font-medium">
                        <Icon className={color} size={15} />
                        {title}
                        <span className="text-xs text-muted-foreground">{group.length}</span>
                      </h2>
                      {group.map(({ name, index }) => (
                        <article key={index} className={`rounded-lg border bg-card shadow-sm ${dense ? "p-2" : "p-3"}`}>
                          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                            ALP-{index + 1}
                            <select
                              aria-label={`Status of ${name}`}
                              className="cursor-pointer rounded bg-card"
                              value={column}
                              onChange={(event) =>
                                setStatuses(statuses.map((status, i) => (i === index ? Number(event.target.value) : status)))
                              }
                            >
                              {columns.map(([label], i) => (
                                <option key={label} value={i}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </div>
                          <p className="mt-2 font-medium">{name}</p>
                          {index === 3 && (
                            <span className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
                              <Repeat size={14} />
                              {done.frequency}
                            </span>
                          )}
                        </article>
                      ))}
                    </section>
                  );
                })}
              </div>
            ) : (
              tasks.map(({ name, index, status }) => {
                const [label, Icon, color] = columns[status];
                return (
                  <div key={index} className={`flex items-center gap-3 border-b px-2 ${dense ? "py-1" : "py-3"}`}>
                    <span className="text-xs text-muted-foreground">ALP-{index + 1}</span>
                    <Icon size={15} className={color} aria-label={label} />
                    {name}
                    {index === 3 && (
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <Repeat size={14} />
                        {done.frequency}
                      </span>
                    )}
                  </div>
                );
              })
            )}
            {["local", "machine", "repo", "github", "invite"].map(
              (k) =>
                done[k] && (
                  <div key={k} className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                    <Check size={14} />
                    {done[k]} {k === "invite" ? "invited" : "connected"}
                  </div>
                )
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-xl px-5 pt-12">
            {draft ? (
              <form
                className="space-y-5"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSaved({ ...saved, [screen]: draft });
                  edit(undefined);
                }}
              >
                <button type="button" onClick={() => edit(undefined)} className="flex items-center gap-2">
                  <ArrowLeft size={16} />
                  {screen}
                </button>
                <h1 className="text-xl font-semibold">{screen === "Agents" ? "New project agent" : "New automation"}</h1>
                <label className="block">
                  Name
                  <input required className={field} value={draft[0]} onChange={(e) => edit([e.target.value, draft[1]])} />
                </label>
                <label className="block">
                  Instructions
                  <textarea required className={field} rows={5} value={draft[1]} onChange={(e) => edit([draft[0], e.target.value])} />
                </label>
                <button className={action}>Save draft</button>
              </form>
            ) : (
              <>
                <h1 className="mb-4 text-xl font-semibold">
                  {screen === "Agents" ? "Choose an agent template" : "Try an example automation"}
                </h1>
                {saved[screen] && (
                  <button className={action + " mb-4"} onClick={() => edit(saved[screen])}>
                    Edit draft · {saved[screen][0]}
                  </button>
                )}
                {templates[screen].map((t) => (
                  <button key={t[0]} className="mb-3 block w-full rounded-xl border p-4 text-left hover:bg-muted" onClick={() => edit(t)}>
                    <span className="flex items-center justify-between font-medium">
                      {t[0]}
                      <ArrowUpRight size={16} />
                    </span>
                    <span className="mt-2 block text-muted-foreground">{t[1]}</span>
                  </button>
                ))}
              </>
            )}
          </div>
        )}
      </main>
      <AnimatePresence onExitComplete={() => dialog.current?.close()}>
        {open && (
          <motion.dialog
            ref={dialog}
            aria-label="Getting started"
            onAnimationStart={() => {
              if (!dialog.current?.open) dialog.current?.showModal();
            }}
            onCancel={(e) => {
              e.preventDefault();
              show(false);
            }}
            onClick={(e) => {
              if (e.target === dialog.current) show(false);
            }}
            className={
              guide
                ? "fixed inset-auto bottom-3 left-3 m-0 max-h-[calc(100dvh-72px)] w-[min(490px,calc(100vw-24px))] origin-bottom-left overflow-auto rounded-[18px] border bg-[#fffefa] text-foreground shadow-[0_18px_70px_-16px_#121c3070] backdrop:bg-black/20 sm:bottom-16 dark:bg-[#202325]"
                : "fixed inset-0 m-auto max-h-[92dvh] w-[min(960px,94vw)] origin-bottom-left overflow-auto rounded-2xl border bg-card text-card-foreground shadow-2xl backdrop:bg-black/55"
            }
            initial={{
              opacity: 0,
              scale: reduced ? 1 : guide ? 0.75 : 0.23,
              x: reduced || guide ? 0 : "calc(50% - 50vw + 12px)",
              y: reduced || guide ? 0 : "calc(50vh - 50% - 50px)",
            }}
            animate={{ opacity: 1, scale: 1, x: "calc(0% - 0vw + 0px)", y: "calc(0vh - 0% - 0px)" }}
            exit={{
              opacity: 0,
              scale: reduced ? 1 : guide ? 0.75 : 0.23,
              x: reduced || guide ? 0 : "calc(50% - 50vw + 12px)",
              y: reduced || guide ? 0 : "calc(50vh - 50% - 50px)",
              transition: { duration: 0.16 },
            }}
            transition={{ duration: reduced ? 0 : 0.36, ease: [0.18, 0.88, 0.25, 1] }}
          >
            <div>
              {guide ? (
                <GuideHeader group={group} onClose={() => show(false)} />
              ) : (
                <header className="flex items-start justify-between px-5 pt-5">
                  <div>
                    <h2 className="text-lg font-semibold tracking-tight">Getting started</h2>
                    <p className="text-sm text-muted-foreground">
                      {invited ? "Your team has connected GitHub." : "Choose what you want to set up in Alpine."}
                    </p>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={() => show(false)}>
                    <X />
                  </Button>
                </header>
              )}
              {guide ? (
                <Guide cards={cards} group={group} onGroup={setGroup} launch={launch} invited={invited} />
              ) : (
                <div className="mt-5 grid grid-cols-1 gap-px border-t bg-border sm:grid-cols-2 lg:grid-cols-6">
                  {cards.map(([kind, title, description, label], index) => {
                    const wide = index < (invited ? 1 : 2);
                    return (
                      <section
                        key={kind}
                        className={`group relative flex flex-col bg-card transition-colors hover:bg-muted ${wide ? "sm:col-span-2 " + (invited ? "lg:col-span-6 sm:flex-row" : "lg:col-span-3") : "lg:col-span-2"}`}
                      >
                        <div
                          className={`aspect-[3.25] overflow-hidden brightness-85 transition-[filter] duration-200 group-hover:brightness-100 group-focus-within:brightness-100 motion-reduce:transition-none ${wide && invited ? "sm:aspect-[2.45] sm:w-1/2" : ""}`}
                        >
                          <Preview kind={kind} />
                        </div>
                        <div className={`flex flex-1 flex-col items-start p-4 ${wide && invited ? "sm:self-center sm:pl-5" : ""}`}>
                          <h3 className="text-[15px] leading-5 font-semibold tracking-tight">{title}</h3>
                          <p className="mb-4 mt-1 max-w-xs text-[13px] leading-5 text-muted-foreground">{description}</p>
                          <Button
                            size="sm"
                            variant={kind === "invite" ? "default" : "outline"}
                            className="mt-auto after:absolute after:inset-0"
                            onClick={() => launch(kind)}
                          >
                            {done[kind] && kind === "github" ? "Linked" : label}
                          </Button>
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.dialog>
        )}
      </AnimatePresence>
    </div>
  );
}
