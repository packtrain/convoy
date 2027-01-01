"use client";

import {
  ArrowLeft,
  BatteryFull,
  BotMessageSquare,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Ellipsis,
  Bell,
  Pin,
  PinOff,
  CheckCircle,
  Undo2,
  ListChecks,
  Moon,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Signal,
  Sun,
  Wifi,
  FileText,
  GitPullRequest,
  Settings,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useRef, useState, type ReactNode } from "react";
import { TaskDetail } from "./detail";
import { LogoText } from "@/components/custom/logo/logo-text";
import { ProjectScreen, ProjectMark, type Tool } from "./project";
import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { cn } from "@/lib/utils";
import { AssistantAvatar } from "../assistants/assistant-avatar";
import { Composer, ConversationBody } from "./conversation";
import { Notifications, TaskList, ThreadList, Sender, row, scrollArea, section, tabScrollArea } from "./directory";
import {
  tasks as initialTasks,
  threads as initialThreads,
  updates as initialUpdates,
  labels,
  people,
  projects,
  sampleTask,
  type Agent,
  type Conversation,
  type Detail,
  projectLists,
  type ListSelection,
  type Project,
  type SampleTask,
} from "./fixtures";
import { Choice, CreatePicker, Picker } from "./pickers";

const toolbar = [
  { name: "Tasks", icon: ListChecks },
  { name: "Threads", icon: BotMessageSquare },
  { name: "Create", icon: Plus },
  { name: "Search", icon: Search },
  { name: "More", icon: Ellipsis },
] as const;
type Tab = Exclude<(typeof toolbar)[number]["name"], "Create">;
type Panel = "Projects" | "Create" | "Thread actions";
type Screen = Detail | Tool | { kind: "Notifications" };
const controls = "grid size-11 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-muted";

function useDemo() {
  const [tasks, setTasks] = useState(initialTasks);
  const [threads, setThreads] = useState(initialThreads);
  const [updates, setUpdates] = useState(initialUpdates);
  function read(project: Project, id?: string) {
    setUpdates((items) =>
      items.map((item) => (item.project === project && (!id || id === item.id) ? { ...item, unread: false } : item))
    );
  }
  function save(task: SampleTask) {
    setTasks((items) => items.map((item) => (item.id === task.id ? task : item)));
  }
  function saveThread(thread: Conversation) {
    setThreads((items) => items.map((item) => (item.id === thread.id ? thread : item)));
  }
  function reply(thread: Conversation, text: string) {
    saveThread({ ...thread, replies: [...thread.replies, text], isDone: false, status: "completed", time: "Now" });
    setUpdates((items) =>
      items.map((item) =>
        item.id === thread.id ? { ...item, action: "received your reply", message: text, unread: false } : item
      )
    );
  }
  return { tasks, threads, updates, read, save, saveThread, reply, setTasks, setThreads };
}

export default function MobileNavigationPage() {
  const [version, reset] = useState(0);
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-muted text-sm text-foreground">
      <header className="hidden h-15 shrink-0 items-center gap-4 border-b bg-background px-7 min-[600px]:flex">
        <LogoText className="h-5 w-auto" />
        <span className="text-lg font-light text-muted-foreground/50">/</span>
        <h1 className="text-[15px] font-medium">Mobile navigation</h1>
        <Button variant="outline" className="ml-auto" onClick={() => reset(version + 1)}>
          <RotateCcw /> Reset
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Switch theme"
          onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
        >
          <Sun className="hidden dark:block" />
          <Moon className="dark:hidden" />
        </Button>
      </header>
      <Preview key={version} />
    </main>
  );
}

function Preview() {
  const demo = useDemo();
  const wide = useMediaQuery("(min-width: 1080px)");
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-[2.6vw] min-[600px]:bg-[radial-gradient(var(--border)_0.85px,transparent_0.85px)] min-[600px]:bg-size-[17px_17px] min-[600px]:p-5">
      <Phone demo={demo} start="Tasks" />
      {wide && (
        <>
          <Phone demo={demo} start="Threads" />
          <Phone demo={demo} start="Threads" conversation />
        </>
      )}
    </div>
  );
}

function Device({ children }: { children: ReactNode }) {
  return (
    <section className="relative isolate flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background min-[600px]:max-h-[842px] min-[1080px]:[@media(max-height:850px)]:[zoom:0.88] min-[1080px]:[@media(max-height:750px)]:[zoom:0.8] min-[600px]:max-w-[390px] min-[600px]:rounded-[44px] min-[600px]:border-[7px] min-[600px]:border-primary min-[600px]:shadow-xl min-[600px]:ring-1 min-[600px]:ring-border dark:min-[600px]:border-accent">
      <div aria-hidden className="hidden h-10 shrink-0 items-center gap-1 px-7 text-sm font-semibold min-[600px]:flex">
        9:41 <Signal className="ml-auto" size={16} strokeWidth={3} />
        <Wifi size={16} strokeWidth={2.5} />
        <BatteryFull size={21} />
      </div>
      {children}
      <div
        aria-hidden
        className="mx-auto mt-1 mb-2 hidden h-1 w-28 shrink-0 rounded-full bg-foreground min-[600px]:block"
      />
    </section>
  );
}

function Phone({
  demo,
  start,
  conversation,
}: {
  demo: ReturnType<typeof useDemo>;
  start: Tab;
  conversation?: boolean;
}) {
  const [project, select] = useState<Project>("OS");
  const [tab, go] = useState<Tab>(start);
  const [stack, setStack] = useState<Screen[]>(conversation ? [{ kind: "Thread", id: "filters" }] : []);
  const [panel, show] = useState<Panel>();
  const [list, setList] = useState<ListSelection>("All");
  const [query, search] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const tasks = demo.tasks.filter((item) => item.project === project);
  const threads = demo.threads.filter((item) => item.project === project);
  const updates = demo.updates.filter((item) => item.project === project);
  const unread = updates.filter((item) => item.unread).length;
  const lists = projectLists[project];
  const screen = stack.at(-1);
  const current = screen?.kind === "Task" ? tasks.find((item) => item.id === screen.id) : undefined;
  const thread = screen?.kind === "Thread" ? threads.find((item) => item.id === screen.id) : undefined;

  const close = () => show(undefined);

  function open(next: Screen) {
    close();
    if ("id" in next) demo.read(project, next.id);
    setStack([...stack, next]);
  }
  function pickList(next: typeof list) {
    setList(next);
    go("Tasks");
    close();
  }
  function updateThread(changes: Pick<Conversation, "isPinned" | "isDone">) {
    if (!thread) return;
    demo.saveThread({ ...thread, ...changes });
    close();
  }
  function create(title: string, agent?: Agent) {
    if (agent) {
      const id = "thread-" + demo.threads.length;
      demo.setThreads([
        {
          project,
          id,
          task: current?.id,
          agent,
          title,
          prompt: title,
          response: "Message queued in this preview.",
          status: "pending",
          time: "Now",
          replies: [],
        },
        ...demo.threads,
      ]);
      open({ kind: "Thread", id });
    } else {
      const number = Math.max(...tasks.map((item) => item.task.refNumber)) + 1;
      const entry = sampleTask(project, number, title, list === "All" ? lists[0] : list);
      demo.setTasks([entry, ...demo.tasks]);
      pickList(entry.list);
      open({ kind: "Task", id: entry.id });
    }
  }
  function send(text: string) {
    if (current) demo.save({ ...current, comments: [...current.comments, text] });
    if (thread) demo.reply(thread, text);
    requestAnimationFrame(() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight }));
  }
  return (
    <Device>
      <div
        hidden={!!screen}
        key={project}
        className="relative flex min-h-0 flex-1 flex-col [--nav-inset:max(0.875rem,env(safe-area-inset-bottom))]"
      >
        <header className="flex items-center gap-1 px-4 pt-2">
          <button
            onClick={() => show("Projects")}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-1 text-sm font-semibold hover:bg-muted"
          >
            <ProjectMark project={project} />
            {projects[project]}
            <ChevronDown className="text-muted-foreground" size={15} />
          </button>
          <button
            className={cn(controls, "ml-auto")}
            aria-label="Your profile and project tools"
            onClick={() => go("More")}
          >
            <AssistantAvatar portrait="Avery" className="size-8" />
          </button>
        </header>
        {tab !== "Tasks" && <h2 className="px-5 pt-2 pb-2 text-[29px] leading-9 font-bold">{tab}</h2>}
        {tab === "Tasks" && <TaskList {...{ tasks, open, lists, list, pickList }} />}
        {tab === "Search" && (
          <div className={tabScrollArea}>
            <ProjectScreen screen={{ kind: "Search" }} {...{ project, threads, tasks, query, search, open }} />
          </div>
        )}
        {tab === "Threads" && <ThreadList {...{ threads, open }} />}
        {tab === "More" && (
          <div className={cn(tabScrollArea, "[&>button]:min-h-11 [&>h3]:pt-3")}>
            <div className={cn(row, "min-h-11 cursor-default hover:bg-transparent")}>
              <Sender author="Avery" />
              {people.Avery}
            </div>
            <Choice choose={() => open({ kind: "Notifications" })}>
              <Bell size={20} />
              Notifications
              {unread > 0 && (
                <span className="rounded-full bg-secondary px-2 text-xs leading-5 font-medium">{unread}</span>
              )}
            </Choice>
            <h3 className={section}>Project</h3>
            <Choice choose={() => show("Projects")}>
              <ProjectMark project={project} />
              {projects[project]}
            </Choice>
            <Choice choose={() => open({ kind: "Watch Tower" })}>
              <Radio size={20} />
              Watch Tower
            </Choice>
            <Choice choose={() => open({ kind: "Artifacts" })}>
              <FileText size={20} />
              Artifacts
            </Choice>
            <Choice choose={() => open({ kind: "Project settings" })}>
              <Settings size={20} />
              Project settings
            </Choice>
            <h3 className={section}>Developer</h3>
            <Choice choose={() => open({ kind: "Pull requests" })}>
              <GitPullRequest size={20} />
              Pull requests
            </Choice>
            <Choice choose={() => open({ kind: "Issues" })}>
              <CircleDot size={20} />
              Issues
            </Choice>
            <h3 className={section}>Lists</h3>
            {lists.map((name) => (
              <Choice key={name} choose={() => pickList(name)}>
                <span className="size-3 rounded-full" style={{ backgroundColor: labels[name] }} />
                {name}
              </Choice>
            ))}
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-background via-background/75 to-transparent px-5 pt-6 pb-(--nav-inset)">
          <nav
            aria-label="Project navigation"
            className="pointer-events-auto mx-auto grid max-w-80 grid-cols-5 rounded-full border border-foreground/10 bg-popover/85 p-1.5 shadow-lg shadow-foreground/10 backdrop-blur-xl dark:shadow-background/80"
          >
            {toolbar.map(({ name, icon: Icon }) => (
              <button
                key={name}
                aria-label={name}
                aria-description={name === "More" && unread > 0 ? "Unread notifications" : undefined}
                title={name}
                aria-current={tab === name ? "page" : undefined}
                aria-haspopup={name === "Create" ? "dialog" : undefined}
                onClick={() => (name === "Create" ? show("Create") : go(name))}
                className={cn(
                  "relative grid h-11 cursor-pointer place-items-center rounded-full transition-colors",
                  tab === name
                    ? "bg-foreground/10 text-foreground"
                    : "text-foreground/75 hover:bg-foreground/5 hover:text-foreground"
                )}
              >
                <Icon size={name === "Create" ? 25 : 21} strokeWidth={tab === name ? 2.5 : 2} />
                {name === "More" && unread > 0 && (
                  <span className="absolute top-2 left-[calc(50%+0.5rem)] size-1.5 rounded-full bg-foreground" />
                )}
              </button>
            ))}
          </nav>
        </div>
      </div>

      {screen && (
        <div key={stack.length} className="flex min-h-0 flex-1 flex-col">
          <header className="flex min-h-14 shrink-0 items-center gap-1 border-b px-2">
            <button className={controls} aria-label="Back" onClick={() => setStack(stack.slice(0, -1))}>
              <ArrowLeft size={21} />
            </button>
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold">
              {current?.id ?? thread?.title ?? screen.kind}
            </h2>
            {thread?.task && (
              <button
                className="flex min-h-11 shrink-0 cursor-pointer items-center gap-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                onClick={() => thread.task && open({ kind: "Task", id: thread.task })}
              >
                {thread.task}
                <ChevronRight size={14} />
              </button>
            )}
            {thread && (
              <button className={controls} aria-label="Thread actions" onClick={() => show("Thread actions")}>
                <Ellipsis size={19} />
              </button>
            )}
          </header>
          {screen.kind === "Notifications" ? (
            <Notifications {...{ updates, tasks, threads, open }} markRead={() => demo.read(project)} />
          ) : (
            <div ref={scroller} className={scrollArea}>
              {!("id" in screen) && <ProjectScreen {...{ screen, project, threads, tasks, query, search, open }} />}
              {thread && <ConversationBody thread={thread} send={send} />}
              {current && <TaskDetail {...{ current, threads, updates, open }} save={demo.save} />}
            </div>
          )}
          {"id" in screen && (
            <Composer
              draft={drafts[screen.id] ?? ""}
              setDraft={(value) => setDrafts({ ...drafts, [screen.id]: value })}
              startThread={current ? () => show("Create") : undefined}
              placeholder={thread ? "Message " + thread.agent : "Add a comment"}
              send={send}
            />
          )}
        </div>
      )}
      {panel === "Create" && <CreatePicker close={close} create={create} task={current?.id} />}
      {panel && panel !== "Create" && (
        <Picker title={panel} close={close}>
          {panel === "Projects" &&
            (Object.keys(projects) as Project[]).map((key) => (
              <Choice
                key={key}
                selected={project === key}
                choose={() => {
                  select(key);
                  setList("All");
                  close();
                }}
              >
                <ProjectMark project={key} />
                {projects[key]}
              </Choice>
            ))}
          {panel === "Thread actions" && thread && (
            <>
              <Choice choose={() => updateThread({ isPinned: !thread.isPinned })}>
                {thread.isPinned ? <PinOff size={18} /> : <Pin size={18} />}
                {thread.isPinned ? "Unpin" : "Pin"}
              </Choice>
              <Choice choose={() => updateThread({ isDone: !thread.isDone })}>
                {thread.isDone ? <Undo2 size={18} /> : <CheckCircle size={18} />}
                {thread.isDone ? "Mark as not done" : "Mark as done"}
              </Choice>
            </>
          )}
        </Picker>
      )}
    </Device>
  );
}
