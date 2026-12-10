"use client";

import { useState, type DragEvent, type ReactNode } from "react";
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  Bot,
  ChevronDown,
  Download,
  FileCode,
  FileText,
  History,
  LayoutGrid,
  List,
  Lock,
  Link2,
  MessageSquare,
  MessageSquarePlus,
  MoreHorizontal,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  SendHorizontal,
  Users,
  X,
} from "lucide-react";
import { MessageResponse } from "@/components/ai-elements/message";
import { SearchInput } from "@/components/custom/search-input";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList } from "@/components/ui/command";
import { TitledDialog } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { Textarea } from "@/components/ui/textarea";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import {
  COMMENTS,
  CURRENT_USER,
  INITIAL_ARTIFACTS,
  INITIAL_PINS,
  TASKS,
  THREAD_MESSAGES,
  type Artifact,
  type ArtifactVisibility,
  type TaskSummary,
} from "./fixtures";

const VIEWS = {
  page: {
    label: "Artifacts page",
    note: "Open a task chip to get its panel, then drag artifacts between the list, the sidebar's Artifacts item, and the task's Resources.",
  },
  reader: {
    label: "Artifact",
    note: "Full-page artifact: pin, linked tasks, Send to thread, comments rail, version history with restore.",
  },
  thread: {
    label: "Thread composer",
    note: "Type @ in the composer: artifacts of the attached task first, then your pins, then project artifacts and files.",
  },
} as const;
type View = keyof typeof VIEWS;

type MoveDirection = "toProject" | "toTask";
interface PendingMove {
  artifactId: string;
  direction: MoveDirection;
  task: TaskSummary;
}

const SUB_ITEM_BUTTON_CLASS = "relative w-full bg-transparent hover:bg-transparent data-active:bg-transparent data-active:font-semibold";
const DROP_TARGET_CLASS = "bg-sidebar-accent ring-1 ring-sidebar-ring";

export default function ProjectArtifactsPlayground() {
  const [view, setView] = useState<View>("page");
  const [artifacts, setArtifacts] = useState<Artifact[]>(INITIAL_ARTIFACTS);
  const [pins, setPins] = useState<string[]>(INITIAL_PINS);
  const [openId, setOpenId] = useState("architecture");
  const [taskRef, setTaskRef] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ id: string; from: "project" | "task" } | null>(null);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [seedMention, setSeedMention] = useState<string | null>(null);

  const update = (id: string, change: (artifact: Artifact) => Artifact) =>
    setArtifacts((current) => current.map((artifact) => (artifact.id === id ? change(artifact) : artifact)));
  const togglePin = (id: string) => setPins((current) => (current.includes(id) ? current.filter((pin) => pin !== id) : [...current, id]));
  const open = (id: string) => {
    setOpenId(id);
    setView("reader");
  };
  const sendToThread = (id: string) => {
    setSeedMention(id);
    setView("thread");
  };

  const applyMove = (link: boolean) => {
    if (!pendingMove) return;
    const { artifactId, direction, task } = pendingMove;
    update(artifactId, (artifact) => {
      const linked = artifact.linkedTasks.filter((candidate) => candidate.ref !== task.ref);
      if (direction === "toProject") return { ...artifact, ownerTask: undefined, linkedTasks: link ? [...linked, task] : linked };
      return link ? { ...artifact, linkedTasks: [...linked, task] } : { ...artifact, ownerTask: task, linkedTasks: linked };
    });
    setPendingMove(null);
  };

  // A task artifact dropped on the project (list or sidebar item).
  const dropOnProject = () => {
    const source = dragging && artifacts.find((artifact) => artifact.id === dragging.id);
    if (dragging?.from === "task" && source?.ownerTask)
      setPendingMove({ artifactId: source.id, direction: "toProject", task: source.ownerTask });
    setDragging(null);
  };
  const dropOnTask = (task: TaskSummary) => {
    if (dragging?.from === "project") setPendingMove({ artifactId: dragging.id, direction: "toTask", task });
    setDragging(null);
  };

  const drag = { dragging, setDragging, dropOnProject, dropOnTask };
  // Other members' private artifacts never reach lists, the sidebar, or mentions.
  const visible = artifacts.filter(canSee);
  const current = visible.find((artifact) => artifact.id === openId) ?? visible[0];

  return (
    <div className="flex h-svh flex-col bg-background text-foreground">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <Button variant="ghost" size="icon-sm" aria-label="Back to playground" asChild>
          <AppLink href={routeTarget("/playground")}>
            <ArrowLeft />
          </AppLink>
        </Button>
        <span className="text-sm font-medium">Project artifacts</span>
        <div className="ml-2 flex gap-1" role="group" aria-label="View">
          {(Object.keys(VIEWS) as View[]).map((key) => (
            <Button
              key={key}
              size="sm"
              variant={view === key ? "secondary" : "ghost"}
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {VIEWS[key].label}
            </Button>
          ))}
        </div>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{VIEWS[view].note}</span>
      </div>
      <SidebarProvider className="min-h-0 flex-1">
        <ProjectSidebar
          artifacts={visible}
          pins={pins}
          active={view === "reader" ? current.id : view === "page" ? "artifacts" : "threads"}
          onNavigate={(target) => (target === "artifacts" ? setView("page") : target === "threads" ? setView("thread") : open(target))}
          onUnpin={togglePin}
          drag={drag}
        />
        <div className="flex min-w-0 flex-1">
          {view === "page" ? (
            <>
              <ArtifactsPage
                artifacts={visible}
                pins={pins}
                onOpen={open}
                onTogglePin={togglePin}
                onOpenTask={setTaskRef}
                onSendToThread={sendToThread}
                drag={drag}
              />
              {taskRef ? (
                <TaskPanel
                  task={TASKS[taskRef]}
                  artifacts={artifacts}
                  onClose={() => setTaskRef(null)}
                  onOpen={open}
                  onUnlink={(id) =>
                    update(id, (artifact) => ({ ...artifact, linkedTasks: artifact.linkedTasks.filter((task) => task.ref !== taskRef) }))
                  }
                  drag={drag}
                />
              ) : null}
            </>
          ) : null}
          {view === "reader" ? (
            <ArtifactReader
              key={current.id}
              artifact={current}
              pinned={pins.includes(current.id)}
              onTogglePin={() => togglePin(current.id)}
              onBack={() => setView("page")}
              onSendToThread={() => sendToThread(current.id)}
              onVisibilityChange={(visibility) => update(current.id, (artifact) => ({ ...artifact, visibility }))}
              onRestore={(content, at) =>
                update(current.id, (artifact) => ({
                  ...artifact,
                  updatedAt: Date.now(),
                  versions: [
                    {
                      id: `restore-${Date.now()}`,
                      author: "You",
                      source: "user",
                      at: Date.now(),
                      note: `Restored the version from ${formatCompactRelativeTime(at)} ago`,
                      content,
                    },
                    ...artifact.versions,
                  ],
                }))
              }
            />
          ) : null}
          {view === "thread" ? (
            <ThreadView key={seedMention ?? "none"} artifacts={visible} pins={pins} seed={seedMention} onOpen={open} />
          ) : null}
        </div>
      </SidebarProvider>
      <MoveOrLinkDialog pending={pendingMove} artifacts={artifacts} onCancel={() => setPendingMove(null)} onChoose={applyMove} />
    </div>
  );
}

type Drag = {
  dragging: { id: string; from: "project" | "task" } | null;
  setDragging: (value: { id: string; from: "project" | "task" } | null) => void;
  dropOnProject: () => void;
  dropOnTask: (task: TaskSummary) => void;
};

function dragSource(drag: Drag, id: string, from: "project" | "task") {
  return {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData("text/plain", id);
      event.dataTransfer.effectAllowed = "move";
      drag.setDragging({ id, from });
    },
    onDragEnd: () => drag.setDragging(null),
  };
}

function useDropTarget(accepts: boolean, onDrop: () => void) {
  const [over, setOver] = useState(false);
  return {
    over: accepts && over,
    props: {
      onDragOver: (event: DragEvent) => {
        if (!accepts) return;
        event.preventDefault();
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setOver(false);
        if (accepts) onDrop();
      },
    },
  };
}

function canSee(artifact: Artifact) {
  return artifact.visibility === "team" || artifact.owner === CURRENT_USER;
}

function ArtifactIcon({ artifact, className }: { artifact: Pick<Artifact, "contentType">; className?: string }) {
  const Icon = artifact.contentType === "html" ? FileCode : FileText;
  return <Icon className={cn("size-4 shrink-0 text-muted-foreground", className)} />;
}

function TaskChip({ task, onClick, owner = false }: { task: TaskSummary; onClick?: () => void; owner?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={`${owner ? "Belongs to" : "Linked from"} ${task.ref}: ${task.name}`}
      className="relative z-10 inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground"
    >
      {owner ? null : <Link2 className="size-3" />}
      {task.ref}
    </button>
  );
}

function AuthorGlyph({ name, source }: { name: string; source: Artifact["source"] }) {
  return (
    <Avatar className="size-5">
      <AvatarFallback className="text-[10px]">{source === "agent" ? <Bot className="size-3" /> : name.slice(0, 1)}</AvatarFallback>
    </Avatar>
  );
}

/* ---------- Sidebar ---------- */

function ProjectSidebar({
  artifacts,
  pins,
  active,
  onNavigate,
  onUnpin,
  drag,
}: {
  artifacts: Artifact[];
  pins: string[];
  active: string;
  onNavigate: (target: string) => void;
  onUnpin: (id: string) => void;
  drag: Drag;
}) {
  const drop = useDropTarget(drag.dragging?.from === "task", drag.dropOnProject);
  const pinned = pins
    .map((id) => artifacts.find((artifact) => artifact.id === id))
    .filter((artifact): artifact is Artifact => Boolean(artifact));
  const subItem = (id: string, label: ReactNode, extra?: { className?: string; action?: ReactNode; dropProps?: object }) => (
    <SidebarMenuSubItem
      key={id}
      {...extra?.dropProps}
      className={cn(
        active === id &&
          "before:absolute before:-left-2.75 before:top-1 before:bottom-1 before:w-0.5 before:bg-sidebar-foreground/50 before:content-['']"
      )}
    >
      <SidebarMenuSubButton
        isActive={active === id}
        className={cn(SUB_ITEM_BUTTON_CLASS, "cursor-pointer", extra?.className)}
        onClick={() => onNavigate(id)}
      >
        {label}
      </SidebarMenuSubButton>
      {extra?.action}
    </SidebarMenuSubItem>
  );

  return (
    <Sidebar collapsible="none" className="h-full border-r">
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Projects</SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton>
                <span className="size-2.5 rounded-sm bg-indigo-500" />
                Convoy
              </SidebarMenuButton>
              <SidebarMenuSub>
                {subItem("threads", <span>Threads</span>)}
                {subItem("artifacts", <span>Artifacts</span>, { className: cn(drop.over && DROP_TARGET_CLASS), dropProps: drop.props })}
                {pinned.map((artifact) =>
                  subItem(
                    artifact.id,
                    <span className="flex min-w-0 items-center gap-1.5">
                      <ArtifactIcon artifact={artifact} className="size-3.5" />
                      <span className="truncate">{artifact.name}</span>
                    </span>,
                    {
                      className: "group-hover/menu-sub-item:pr-6",
                      action: (
                        <SidebarMenuAction
                          aria-label={`Unpin ${artifact.name}`}
                          title="Unpin from your sidebar"
                          className="top-1 right-1 md:opacity-0 md:group-hover/menu-sub-item:opacity-100 [&>svg]:size-3!"
                          onClick={() => onUnpin(artifact.id)}
                        >
                          <PinOff />
                        </SidebarMenuAction>
                      ),
                    }
                  )
                )}
                {["Backlog", "Inbox", "Now"].map((list) =>
                  subItem(`list-${list}`, <span className="text-sidebar-foreground/80">{list}</span>)
                )}
              </SidebarMenuSub>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuButton>
                <span className="size-2.5 rounded-sm bg-sky-500" />
                Marketing site
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}

/* ---------- Artifacts page ---------- */

const OWNERSHIP = {
  anyone: "Owned by anyone",
  mine: "Owned by you",
  sharedWithMe: "Shared with you",
  sharedByMe: "Shared by you",
  private: "Private",
} as const;
type Ownership = keyof typeof OWNERSHIP;
const TYPES = { all: "All types", markdown: "Markdown", html: "HTML" } as const;
type TypeFilter = keyof typeof TYPES;
const SORTS = { updated: "Last updated", created: "Date created", name: "Name" } as const;
type Sort = keyof typeof SORTS;

const OWNERSHIP_MATCH: Record<Ownership, (artifact: Artifact) => boolean> = {
  anyone: () => true,
  mine: (artifact) => artifact.owner === CURRENT_USER,
  sharedWithMe: (artifact) => artifact.visibility === "team" && artifact.owner !== CURRENT_USER,
  sharedByMe: (artifact) => artifact.visibility === "team" && artifact.owner === CURRENT_USER,
  private: (artifact) => artifact.visibility === "private",
};

function previewText(markdown: string) {
  return markdown
    .split("\n")
    .slice(1)
    .map((line) => line.replace(/^#+\s*|^\s*(?:[-*]|\d+\.)\s+(?:\[[ x]\]\s*)?|[*_`]/g, "").trim())
    .filter(Boolean)
    .join("\n");
}

function ArtifactsPage({
  artifacts,
  pins,
  onOpen,
  onTogglePin,
  onOpenTask,
  onSendToThread,
  drag,
}: {
  artifacts: Artifact[];
  pins: string[];
  onOpen: (id: string) => void;
  onTogglePin: (id: string) => void;
  onOpenTask: (ref: string) => void;
  onSendToThread: (id: string) => void;
  drag: Drag;
}) {
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [query, setQuery] = useState("");
  const [ownership, setOwnership] = useState<Ownership>("anyone");
  const [type, setType] = useState<TypeFilter>("all");
  const [includeTasks, setIncludeTasks] = useState(false);
  const [sort, setSort] = useState<Sort>("updated");
  const drop = useDropTarget(drag.dragging?.from === "task", drag.dropOnProject);
  const created = (artifact: Artifact) => artifact.versions[artifact.versions.length - 1].at;
  const rows = artifacts
    .filter((artifact) => includeTasks || !artifact.ownerTask)
    .filter((artifact) => type === "all" || artifact.contentType === type)
    .filter(OWNERSHIP_MATCH[ownership])
    .filter((artifact) => !query || artifact.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) =>
      sort === "name" ? a.name.localeCompare(b.name) : sort === "created" ? created(b) - created(a) : b.updatedAt - a.updatedAt
    );
  const rowProps = (artifact: Artifact) => ({
    artifact,
    pinned: pins.includes(artifact.id),
    onOpen: () => onOpen(artifact.id),
    onTogglePin: () => onTogglePin(artifact.id),
    onOpenTask,
    onSendToThread: () => onSendToThread(artifact.id),
    dragProps: dragSource(drag, artifact.id, artifact.ownerTask ? "task" : "project"),
  });

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center border-b px-4">
        <h1 className="min-w-0 truncate text-sm font-medium">Artifacts</h1>
      </header>
      <div className={cn("flex-1 overflow-y-auto", drop.over && "bg-accent/30")} {...drop.props}>
        <div className="mx-auto w-full max-w-6xl px-5 py-6 md:px-8">
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchInput
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search artifacts"
              aria-label="Search artifacts"
              showClearButton={query !== ""}
              onClear={() => setQuery("")}
              className="mr-auto w-64"
            />
            {/* Same toggle as the project header's List/Board switch. */}
            <div role="group" aria-label="Layout" className="flex w-fit items-center gap-0.5">
              {(["grid", "list"] as const).map((key) => {
                const Icon = key === "grid" ? LayoutGrid : List;
                const label = key === "grid" ? "Grid" : "List";
                return (
                  <TooltipExt key={key} content={label} delayDuration={500}>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={label}
                      aria-pressed={layout === key}
                      onClick={() => setLayout(key)}
                      className={cn("rounded-md text-muted-foreground", layout === key && "bg-muted text-foreground hover:bg-muted")}
                    >
                      <Icon />
                    </Button>
                  </TooltipExt>
                );
              })}
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="settings" aria-label="Filter by type">
                  {TYPES[type]}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuRadioGroup value={type} onValueChange={(value) => setType(value as TypeFilter)}>
                  {(Object.keys(TYPES) as TypeFilter[]).map((key) => (
                    <DropdownMenuRadioItem key={key} value={key}>
                      {TYPES[key]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuCheckboxItem checked={includeTasks} onCheckedChange={(checked) => setIncludeTasks(checked === true)}>
                  Include task artifacts
                </DropdownMenuCheckboxItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="settings" aria-label="Filter by owner">
                  {OWNERSHIP[ownership]}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-max">
                <DropdownMenuRadioGroup value={ownership} onValueChange={(value) => setOwnership(value as Ownership)}>
                  {(Object.keys(OWNERSHIP) as Ownership[]).map((key) => (
                    <DropdownMenuRadioItem key={key} value={key}>
                      {OWNERSHIP[key]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="settings" aria-label="Sort">
                  <ArrowDownWideNarrow />
                  {SORTS[sort]}
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuRadioGroup value={sort} onValueChange={(value) => setSort(value as Sort)}>
                  {(Object.keys(SORTS) as Sort[]).map((key) => (
                    <DropdownMenuRadioItem key={key} value={key}>
                      {SORTS[key]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <ButtonGroup className="shrink-0">
              <Button variant="outline" size="settings">
                <Plus />
                New document
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="settings" className="px-2" aria-label="More ways to create an artifact">
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  <DropdownMenuItem>
                    <Lock /> Private document
                  </DropdownMenuItem>
                  <DropdownMenuItem>
                    <FileCode /> Upload .md or .html
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </ButtonGroup>
          </div>
          {layout === "grid" ? (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
              {rows.map((artifact) => (
                <ArtifactCard key={artifact.id} {...rowProps(artifact)} />
              ))}
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {rows.map((artifact) => (
                <ArtifactRow key={artifact.id} {...rowProps(artifact)} />
              ))}
            </div>
          )}
          {rows.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">No artifacts match.</p> : null}
        </div>
      </div>
    </main>
  );
}

interface ArtifactItemProps {
  artifact: Artifact;
  pinned: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
  onOpenTask: (ref: string) => void;
  onSendToThread: () => void;
  dragProps: ReturnType<typeof dragSource>;
}

function VisibilityGlyph({ artifact, className }: { artifact: Artifact; className?: string }) {
  return artifact.visibility === "private" ? (
    <Lock className={cn("size-3 shrink-0 text-muted-foreground", className)} aria-label="Private" />
  ) : null;
}

function ArtifactCard({ artifact, pinned, onOpen, onTogglePin, onSendToThread, dragProps }: ArtifactItemProps) {
  return (
    // The whole card opens the artifact; the title button keeps it reachable by keyboard.
    <div
      {...dragProps}
      onClick={onOpen}
      className="group relative flex h-44 cursor-pointer flex-col rounded-xl border edge-quiet bg-card p-3.5 transition-colors hover:bg-muted/40"
    >
      <span className="flex items-center gap-1.5">
        <ArtifactIcon artifact={artifact} />
        <VisibilityGlyph artifact={artifact} />
        <span
          onClick={(event) => event.stopPropagation()}
          className="relative z-10 ml-auto flex items-center md:opacity-0 md:group-hover:opacity-100 md:has-data-[state=open]:opacity-100"
        >
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
            title={pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
            onClick={onTogglePin}
          >
            {pinned ? <PinOff /> : <Pin />}
          </Button>
          <ArtifactMenu
            onSendToThread={onSendToThread}
            onTogglePin={onTogglePin}
            pinned={pinned}
            trigger={
              <Button variant="ghost" size="icon-xs" aria-label="Artifact actions">
                <MoreHorizontal />
              </Button>
            }
          />
        </span>
        {pinned ? <Pin className="size-3 text-muted-foreground md:group-hover:hidden" aria-label="Pinned" /> : null}
      </span>
      <button
        type="button"
        title={artifact.name}
        className="mt-2.5 line-clamp-2 text-left text-sm font-medium after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring"
      >
        {artifact.name}
      </button>
      <span className="mt-0.5 text-xs text-muted-foreground">Updated {formatCompactRelativeTime(artifact.updatedAt)} ago</span>
      <p className="mt-2.5 min-h-0 flex-1 overflow-hidden text-xs whitespace-pre-line text-muted-foreground/70 mask-b-from-20%">
        {artifact.preview ?? previewText(artifact.versions[0].content)}
      </p>
    </div>
  );
}

function ArtifactRow({ artifact, pinned, onOpen, onTogglePin, onOpenTask, onSendToThread, dragProps }: ArtifactItemProps) {
  return (
    <div
      {...dragProps}
      className="group relative flex items-center gap-3 px-4 py-3 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50"
    >
      <ArtifactIcon artifact={artifact} />
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 truncate text-left text-sm font-medium after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none"
      >
        {artifact.name}
      </button>
      <VisibilityGlyph artifact={artifact} />
      {pinned ? <Pin className="size-3 shrink-0 text-muted-foreground" aria-label="Pinned" /> : null}
      <span className="relative z-10 ml-auto hidden shrink-0 items-center gap-1 sm:flex">
        <TaskChips artifact={artifact} max={2} onOpenTask={onOpenTask} />
      </span>
      <span className="w-20 shrink-0 text-right text-xs text-muted-foreground">{formatCompactRelativeTime(artifact.updatedAt)}</span>
      <ArtifactMenu
        onSendToThread={onSendToThread}
        onTogglePin={onTogglePin}
        pinned={pinned}
        trigger={
          <Button variant="ghost" size="icon-sm" className="relative z-10 shrink-0" aria-label="Artifact actions">
            <MoreHorizontal />
          </Button>
        }
      />
    </div>
  );
}

/** Up to `max` chips; past that, one icon button with a count and a dropdown. */
function TaskChips({ artifact, max, onOpenTask }: { artifact: Artifact; max: number; onOpenTask?: (ref: string) => void }) {
  const all = [
    ...(artifact.ownerTask ? [{ task: artifact.ownerTask, owner: true }] : []),
    ...artifact.linkedTasks.map((task) => ({ task, owner: false })),
  ];
  if (all.length === 0) return null;
  if (all.length <= max)
    return all.map(({ task, owner }) => (
      <TaskChip key={task.ref} task={task} owner={owner} onClick={onOpenTask ? () => onOpenTask(task.ref) : undefined} />
    ));
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="xs" aria-label={`${all.length} tasks`} title={`${all.length} tasks`}>
          <Link2 /> {all.length}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Tasks</DropdownMenuLabel>
        {all.map(({ task, owner }) => (
          <DropdownMenuItem key={task.ref} onSelect={() => onOpenTask?.(task.ref)}>
            <span className="font-mono text-xs text-muted-foreground">{task.ref}</span>
            <span className="min-w-0 flex-1 truncate">{task.name}</span>
            {owner ? <span className="text-xs text-muted-foreground">owner</span> : null}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem>
          <Plus /> Link to task…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ArtifactMenu({
  trigger,
  pinned,
  onTogglePin,
  onSendToThread,
}: {
  trigger: ReactNode;
  pinned: boolean;
  onTogglePin: () => void;
  onSendToThread: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onSelect={onSendToThread}>
          <MessageSquarePlus /> Send to thread
        </DropdownMenuItem>
        <DropdownMenuItem>
          <Link2 /> Link to task…
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onTogglePin}>
          {pinned ? <PinOff /> : <Pin />} {pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem>Copy ID</DropdownMenuItem>
        <DropdownMenuItem variant="destructive">Delete…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/* ---------- Task panel ---------- */

function TaskPanel({
  task,
  artifacts,
  onClose,
  onOpen,
  onUnlink,
  drag,
}: {
  task: TaskSummary;
  artifacts: Artifact[];
  onClose: () => void;
  onOpen: (id: string) => void;
  onUnlink: (id: string) => void;
  drag: Drag;
}) {
  const drop = useDropTarget(drag.dragging?.from === "project", () => drag.dropOnTask(task));
  const owned = artifacts.filter((artifact) => artifact.ownerTask?.ref === task.ref);
  const linked = artifacts.filter((artifact) => artifact.linkedTasks.some((candidate) => candidate.ref === task.ref));

  return (
    <aside className="flex w-80 shrink-0 flex-col border-l">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <span className="font-mono text-xs text-muted-foreground">{task.ref}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{task.name}</span>
        <Button variant="ghost" size="icon-sm" aria-label="Close task" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="flex flex-col gap-2 p-4">
        <span className="text-xs font-medium text-muted-foreground">Resources</span>
        <div
          {...drop.props}
          className={cn(
            "flex min-h-16 flex-wrap content-start gap-1.5 rounded-lg border border-dashed p-2",
            drop.over && "border-ring bg-accent/50"
          )}
        >
          {owned.map((artifact) => (
            <span
              key={artifact.id}
              {...dragSource(drag, artifact.id, "task")}
              className="inline-flex cursor-grab items-center gap-1 rounded-md border bg-background px-2 py-1 text-xs"
            >
              <ArtifactIcon artifact={artifact} className="size-3.5" />
              <button type="button" onClick={() => onOpen(artifact.id)} className="max-w-40 truncate">
                {artifact.name}
              </button>
            </span>
          ))}
          {linked.map((artifact) =>
            canSee(artifact) ? (
              <span
                key={artifact.id}
                title="Linked from project artifacts"
                className="inline-flex items-center gap-1 rounded-md border border-dashed bg-background px-2 py-1 text-xs"
              >
                <Link2 className="size-3.5 text-muted-foreground" />
                <button type="button" onClick={() => onOpen(artifact.id)} className="max-w-36 truncate">
                  {artifact.name}
                </button>
                <button
                  type="button"
                  aria-label={`Unlink ${artifact.name}`}
                  title="Unlink from this task"
                  onClick={() => onUnlink(artifact.id)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </span>
            ) : (
              <span
                key={artifact.id}
                title={`${artifact.owner} has not shared this artifact`}
                className="inline-flex items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-muted-foreground"
              >
                <Lock className="size-3.5" /> Private artifact
              </span>
            )
          )}
          {owned.length + linked.length === 0 ? (
            <span className="self-center text-xs text-muted-foreground">Drop a project artifact here</span>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

/* ---------- Move or link ---------- */

function MoveOrLinkDialog({
  pending,
  artifacts,
  onCancel,
  onChoose,
}: {
  pending: PendingMove | null;
  artifacts: Artifact[];
  onCancel: () => void;
  onChoose: (link: boolean) => void;
}) {
  const artifact = pending && artifacts.find((candidate) => candidate.id === pending.artifactId);
  const toProject = pending?.direction === "toProject";
  const ref = pending?.task.ref ?? "";
  const options = toProject
    ? [
        { link: false, title: "Move", body: `Moves it to project artifacts. ${ref} no longer lists it.` },
        { link: true, title: "Move & link", body: `Moves it to project artifacts and keeps a link in ${ref}'s Resources.` },
      ]
    : [
        { link: false, title: "Move", body: `Moves it into ${ref}. It leaves the project list.` },
        { link: true, title: "Link", body: `Stays in project artifacts. ${ref} lists it under Resources.` },
      ];
  return (
    <TitledDialog
      open={pending !== null}
      onClose={onCancel}
      size="md"
      title={toProject ? `Move “${artifact?.name ?? ""}” to the project?` : `Add “${artifact?.name ?? ""}” to ${ref}?`}
      description={toProject ? `It belongs to ${ref} now.` : "It is a project artifact."}
    >
      <div className="grid gap-2">
        {options.map((option) => (
          <button
            key={option.title}
            type="button"
            onClick={() => onChoose(option.link)}
            className="rounded-lg border p-3 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex items-center gap-1.5 text-sm font-medium">
              {option.link ? <Link2 className="size-4" /> : <FileText className="size-4" />}
              {option.title}
            </span>
            <span className="mt-1 block text-xs text-muted-foreground">{option.body}</span>
          </button>
        ))}
      </div>
    </TitledDialog>
  );
}

/* ---------- Artifact reader ---------- */

function ArtifactReader({
  artifact,
  pinned,
  onTogglePin,
  onBack,
  onSendToThread,
  onRestore,
  onVisibilityChange,
}: {
  artifact: Artifact;
  pinned: boolean;
  onTogglePin: () => void;
  onBack: () => void;
  onSendToThread: () => void;
  onRestore: (content: string, at: number) => void;
  onVisibilityChange: (visibility: ArtifactVisibility) => void;
}) {
  const [rail, setRail] = useState<"comments" | "history" | null>("history");
  const [versionId, setVersionId] = useState(artifact.versions[0].id);
  const version = artifact.versions.find((candidate) => candidate.id === versionId) ?? artifact.versions[0];
  const viewingOld = version.id !== artifact.versions[0].id;

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ArrowLeft /> Artifacts
        </Button>
        <ArtifactIcon artifact={artifact} />
        <h1 className="min-w-0 truncate text-sm font-medium">{artifact.name}</h1>
        <Badge variant="outline">{artifact.contentType === "html" ? "html" : "md"}</Badge>
        <span className="hidden min-w-0 flex-1 items-center gap-1 lg:flex">
          <TaskChips artifact={artifact} max={2} />
        </span>
        <span className="flex flex-1 lg:hidden">
          <TaskChips artifact={artifact} max={0} />
        </span>
        <VisibilityMenu visibility={artifact.visibility} onChange={onVisibilityChange} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
          title={pinned ? "Unpin from your sidebar" : "Pin to your sidebar"}
          onClick={onTogglePin}
        >
          {pinned ? <PinOff /> : <Pin />}
        </Button>
        <Button
          variant={rail === "history" ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label="Version history"
          title="Version history"
          aria-pressed={rail === "history"}
          onClick={() => setRail(rail === "history" ? null : "history")}
        >
          <History />
        </Button>
        <Button
          variant={rail === "comments" ? "secondary" : "ghost"}
          size="icon-sm"
          aria-label="Comments"
          title="Comments"
          aria-pressed={rail === "comments"}
          onClick={() => setRail(rail === "comments" ? null : "comments")}
        >
          <MessageSquare />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Download artifact" title="Download artifact">
          <Download />
        </Button>
        <Button variant="outline" size="sm" onClick={onSendToThread}>
          <MessageSquarePlus /> Send to thread
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto">
          {viewingOld ? (
            <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-muted px-6 py-2 text-xs">
              <span className="min-w-0 flex-1">
                Viewing the version from {formatCompactRelativeTime(version.at)} ago by {version.author}. Read-only.
              </span>
              <Button size="xs" variant="ghost" onClick={() => setVersionId(artifact.versions[0].id)}>
                Back to current
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  onRestore(version.content, version.at);
                }}
              >
                <RotateCcw /> Restore this version
              </Button>
            </div>
          ) : null}
          <article className="mx-auto max-w-3xl px-8 py-8">
            {artifact.contentType === "html" ? (
              <p className="text-sm text-muted-foreground">HTML artifacts render in a sandboxed iframe, as they do today.</p>
            ) : (
              <MessageResponse className="text-sm">{version.content}</MessageResponse>
            )}
          </article>
        </div>
        {rail === "history" ? (
          <aside className="flex w-72 shrink-0 flex-col border-l">
            <div className="flex h-10 items-center border-b px-3 text-xs font-medium">Version history</div>
            <ol className="flex-1 overflow-y-auto p-2">
              {artifact.versions.map((candidate, index) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    onClick={() => setVersionId(candidate.id)}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-md p-2 text-left hover:bg-muted/50",
                      candidate.id === version.id && "bg-accent"
                    )}
                  >
                    <AuthorGlyph name={candidate.author} source={candidate.source} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-xs font-medium">
                        {candidate.author}
                        <span className="font-normal text-muted-foreground">{formatCompactRelativeTime(candidate.at)}</span>
                        {index === 0 ? (
                          <Badge variant="secondary" className="ml-auto h-4 px-1 text-[10px]">
                            Current
                          </Badge>
                        ) : null}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{candidate.note}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </aside>
        ) : null}
        {rail === "comments" ? (
          <aside className="flex w-72 shrink-0 flex-col gap-2 overflow-y-auto border-l p-3">
            {COMMENTS.map((comment) => (
              <div key={comment.id} className="rounded-lg border p-2.5 text-xs">
                <p className="mb-1.5 border-l-2 pl-2 text-muted-foreground italic">{comment.quote}</p>
                <p>
                  <span className="font-medium">{comment.author}</span>{" "}
                  <span className="text-muted-foreground">{formatCompactRelativeTime(comment.at)}</span>
                </p>
                <p className="mt-1">{comment.body}</p>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={onSendToThread}>
              <SendHorizontal /> Send open comments to a thread
            </Button>
          </aside>
        ) : null}
      </div>
    </main>
  );
}

/* ---------- Thread composer ---------- */

const ATTACHED_TASK = TASKS["OS-2850"];
const FILES = ["apps/web/convex/lib/contracts/taskDescription.ts", "docs/specs/task-artifacts.md"];

function ThreadView({
  artifacts,
  pins,
  seed,
  onOpen,
}: {
  artifacts: Artifact[];
  pins: string[];
  seed: string | null;
  onOpen: (id: string) => void;
}) {
  const [messages, setMessages] = useState(THREAD_MESSAGES.map((message) => ({ ...message, mentions: [...message.mentions] })));
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState<string[]>(seed ? [seed] : []);
  const trigger = /(^|\s)@([\w-]*)$/.exec(text);
  const query = trigger?.[2].toLowerCase() ?? "";
  const byId = (id: string) => artifacts.find((artifact) => artifact.id === id);
  const matches = (artifact: Artifact) => !mentions.includes(artifact.id) && artifact.name.toLowerCase().includes(query);
  const taskArtifacts = artifacts.filter(
    (artifact) =>
      (artifact.ownerTask?.ref === ATTACHED_TASK.ref || artifact.linkedTasks.some((task) => task.ref === ATTACHED_TASK.ref)) &&
      matches(artifact)
  );
  const shown = new Set(taskArtifacts.map((artifact) => artifact.id));
  const pinned = artifacts.filter((artifact) => pins.includes(artifact.id) && !shown.has(artifact.id) && matches(artifact));
  pinned.forEach((artifact) => shown.add(artifact.id));
  const project = artifacts.filter((artifact) => !artifact.ownerTask && !shown.has(artifact.id) && matches(artifact));
  const files = FILES.filter((path) => path.toLowerCase().includes(query));

  const pick = (id: string) => {
    setMentions((current) => [...current, id]);
    setText((current) => current.replace(/@[\w-]*$/, ""));
  };
  const send = () => {
    if (!text.trim() && mentions.length === 0) return;
    setMessages((current) => [...current, { id: `m${current.length + 1}`, role: "user", text: text.trim(), mentions }]);
    setText("");
    setMentions([]);
  };
  const artifactItem = (artifact: Artifact) => (
    <CommandItem key={artifact.id} value={artifact.id} onSelect={() => pick(artifact.id)}>
      <ArtifactIcon artifact={artifact} />
      <span className="min-w-0 flex-1 truncate">{artifact.name}</span>
      <VisibilityGlyph artifact={artifact} />
      <span className="text-xs text-muted-foreground">{artifact.ownerTask ? artifact.ownerTask.ref : "project"}</span>
    </CommandItem>
  );

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-4">
        <h1 className="min-w-0 flex-1 truncate text-sm font-medium">Update onboarding docs</h1>
        <TaskChip task={ATTACHED_TASK} owner />
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          {messages.map((message) => (
            <div key={message.id} className={cn("flex flex-col gap-1.5", message.role === "user" && "items-end")}>
              {message.mentions.length ? (
                <div className="flex flex-wrap gap-1">
                  {message.mentions.map((id) => {
                    const artifact = byId(id);
                    return artifact ? <MentionPill key={id} artifact={artifact} onClick={() => onOpen(id)} /> : null;
                  })}
                </div>
              ) : null}
              {message.text ? (
                <p className={cn("max-w-[80%] rounded-lg px-3 py-2 text-sm", message.role === "user" ? "bg-muted" : "")}>{message.text}</p>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      <div className="relative mx-auto w-full max-w-3xl px-6 pb-6">
        {trigger ? (
          <Command shouldFilter={false} className="absolute right-6 bottom-full left-6 mb-2 h-auto max-h-80 border shadow-md">
            <CommandList>
              <CommandEmpty>No artifacts or files match.</CommandEmpty>
              {taskArtifacts.length ? (
                <CommandGroup heading={`Attached task · ${ATTACHED_TASK.ref}`}>{taskArtifacts.map(artifactItem)}</CommandGroup>
              ) : null}
              {pinned.length ? <CommandGroup heading="Pinned by you">{pinned.map(artifactItem)}</CommandGroup> : null}
              {project.length ? <CommandGroup heading="Project artifacts">{project.map(artifactItem)}</CommandGroup> : null}
              {files.length ? (
                <CommandGroup heading="Files">
                  {files.map((path) => (
                    <CommandItem key={path} value={path} onSelect={() => setText((current) => current.replace(/@[\w-]*$/, `@${path} `))}>
                      <FileCode />
                      <span className="truncate font-mono text-xs">{path}</span>
                    </CommandItem>
                  ))}
                </CommandGroup>
              ) : null}
            </CommandList>
          </Command>
        ) : null}
        <div className="rounded-xl border bg-background p-2 shadow-xs">
          {mentions.length ? (
            <div className="flex flex-wrap gap-1 px-1 pb-1.5">
              {mentions.map((id) => {
                const artifact = byId(id);
                return artifact ? (
                  <MentionPill
                    key={id}
                    artifact={artifact}
                    onRemove={() => setMentions((current) => current.filter((mention) => mention !== id))}
                  />
                ) : null;
              })}
            </div>
          ) : null}
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !trigger) {
                event.preventDefault();
                send();
              }
            }}
            placeholder="Message the agent. Type @ to mention an artifact or file."
            className="min-h-16 resize-none border-0 shadow-none focus-visible:ring-0"
          />
          <div className="flex items-center justify-between px-1 pt-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Add context">
                  <Plus />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuLabel>Add to message</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => setText((current) => `${current}${current && !current.endsWith(" ") ? " " : ""}@`)}>
                  <FileText /> Artifact…
                </DropdownMenuItem>
                <DropdownMenuItem>Files from your computer…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="icon-sm" aria-label="Send" onClick={send}>
              <SendHorizontal />
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}

function MentionPill({ artifact, onClick, onRemove }: { artifact: Artifact; onClick?: () => void; onRemove?: () => void }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-xs">
      <ArtifactIcon artifact={artifact} className="size-3.5" />
      <button type="button" onClick={onClick} className="max-w-48 truncate">
        {artifact.name}
      </button>
      {onRemove ? (
        <button
          type="button"
          aria-label={`Remove ${artifact.name}`}
          onClick={onRemove}
          className="text-muted-foreground hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

const VISIBILITY: Record<ArtifactVisibility, { icon: typeof Lock; label: string; body: string }> = {
  private: { icon: Lock, label: "Private", body: "Only you and your agents" },
  team: { icon: Users, label: "Team", body: "Everyone in this project" },
};

function VisibilityMenu({ visibility, onChange }: { visibility: ArtifactVisibility; onChange: (visibility: ArtifactVisibility) => void }) {
  const Icon = VISIBILITY[visibility].icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm">
          <Icon /> {VISIBILITY[visibility].label}
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuRadioGroup value={visibility} onValueChange={(value) => onChange(value as ArtifactVisibility)}>
          {(Object.keys(VISIBILITY) as ArtifactVisibility[]).map((key) => {
            const OptionIcon = VISIBILITY[key].icon;
            return (
              <DropdownMenuRadioItem key={key} value={key} className="items-start">
                <OptionIcon className="mt-0.5" />
                <span>
                  <span className="block">{VISIBILITY[key].label}</span>
                  <span className="block text-xs text-muted-foreground">{VISIBILITY[key].body}</span>
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
