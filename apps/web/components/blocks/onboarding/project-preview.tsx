import {
  Bell,
  BotMessageSquare,
  ChevronsUpDown,
  FileText,
  Github,
  GitPullRequest,
  PanelLeft,
  Plus,
  Settings,
  TowerControl,
  UserPlus,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { ProjectHeader } from "@/components/blocks/project/project-header";
import { TaskListIdentity } from "@/components/blocks/project/task-lists/task-list-identity";
import type { TaskListResultsController } from "@/components/blocks/project/task-lists/use-task-list-results";
import type { TaskListItem } from "@/components/blocks/project/task-lists/task-list-types";
import { TaskTable } from "@/components/blocks/tasks/task-table";
import { LogoText } from "@/components/custom/logo/logo-text";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import type { Id } from "@/convex/_generated/dataModel";
import { DEFAULT_COLOR_PALETTE } from "@/lib/colors/palette";
import { appRoute, href } from "@/lib/navigation";
import { createDefaultTask } from "@/lib/tasks/defaults";
import { Status } from "@/lib/tasks/status";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import { buildTaskTree, flattenTree } from "@/lib/tasks/tree";
import type { Task } from "@/lib/tasks/types";
import { CONFIGURABLE_TASK_TABLE_COLUMNS } from "@/lib/tasks/task-table-columns";
import { cn } from "@/lib/utils";

type SampleTask = { number: number; name: string; type: string; status: Status };

const sampleTasks: SampleTask[] = [
  { number: 1, name: "Set up the repository", type: "task", status: Status.IN_REVIEW },
  { number: 2, name: "Build the welcome screen", type: "feature", status: Status.IN_PROGRESS },
  { number: 3, name: "Write release notes", type: "task", status: Status.TODO },
  { number: 4, name: "Fix the sign-in redirect", type: "bug", status: Status.TODO },
  { number: 5, name: "Test offline mode", type: "task", status: Status.TODO },
  { number: 6, name: "Add push notifications", type: "feature", status: Status.TODO },
];

// Onboarding pre-creates the Inbox plus a few colored Lists.
const [red, , yellow, , green, , , blue] = DEFAULT_COLOR_PALETTE;
const sampleLists = [
  { type: "list", name: "Inbox", color: null },
  { type: "list", name: "Sprint 1", color: blue },
  { type: "list", name: "Bugs", color: red },
  { type: "list", name: "Ideas", color: yellow },
  { type: "list", name: "Launch", color: green },
] as const;

const pageLinks: [LucideIcon, string][] = [
  [Plus, "Add task"],
  [TowerControl, "Watch Tower"],
  [BotMessageSquare, "Threads"],
  [FileText, "Artifacts"],
];
const developerLinks: [LucideIcon, string][] = [
  [GitPullRequest, "Pull Requests"],
  [Github, "Issues"],
];
const footerLinks: [LucideIcon, string][] = [
  [Bell, "Notifications"],
  [Zap, "Automations"],
  [UserPlus, "Invite members"],
  [Settings, "Settings"],
];

function PreviewLinks({ links }: { links: [LucideIcon, string][] }) {
  return (
    <SidebarMenu>
      {links.map(([Icon, label]) => (
        <SidebarMenuItem key={label} className="flex h-8 items-center gap-2 px-2">
          <Icon />
          {label}
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}

type PreviewProps = { project: string; prefix: string };

function PreviewSidebar({ project }: Pick<PreviewProps, "project">) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-sidebar text-sm text-sidebar-foreground [&_svg:not([role=img])]:size-4">
      <SidebarHeader className="py-3.5">
        <div className="flex h-7 items-center justify-between px-2">
          <LogoText className="h-4.5 w-auto" />
          <PanelLeft className="mr-1.5 opacity-70" />
        </div>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <PreviewLinks links={pageLinks} />
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Developer</SidebarGroupLabel>
          <PreviewLinks links={developerLinks} />
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel className="justify-between">
            Lists
            <Plus />
          </SidebarGroupLabel>
          <SidebarMenu>
            {sampleLists.map((list, index) => (
              <SidebarMenuItem
                key={list.name}
                className={cn("flex h-8 items-center gap-2 rounded-md px-2", index === 0 && "bg-sidebar-accent font-medium")}
              >
                <TaskListIdentity list={list} size="compact" />
              </SidebarMenuItem>
            ))}
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <PreviewLinks links={footerLinks} />
        <div className="flex h-12 items-center gap-2 p-2">
          <Avatar className="size-8 rounded-lg">
            <AvatarFallback className="rounded-lg text-xs">AM</AvatarFallback>
          </Avatar>
          <div className="grid min-w-0 flex-1 leading-tight">
            <span className="truncate font-medium">Alex Morgan</span>
            <span className="truncate text-xs text-muted-foreground">{project}</span>
          </div>
          <ChevronsUpDown />
        </div>
      </SidebarFooter>
    </aside>
  );
}

const previewPath = href(appRoute.onboarding());
const noop = () => {};
// The header resolves the Inbox label from a List query; the preview has no project to query.
const inboxListId = "inbox" as Id<"taskLists">;
const listResults: TaskListResultsController = {
  query: "",
  setQuery: noop,
  resetQuery: noop,
  results: [{ _id: inboxListId, type: "list", name: "Inbox", color: null } as unknown as TaskListItem],
  isLoading: false,
  isLoadingMore: false,
  activeListLimitReached: false,
  hasMore: false,
  loadMore: noop,
};
// Fewer columns so task names fit the preview's width.
const hiddenColumns = CONFIGURABLE_TASK_TABLE_COLUMNS;
const noRow = () => null;
const emptySet = new Set<string>();

function sampleTaskRows(prefix: string) {
  const tasks: Task[] = sampleTasks.map((item) => {
    const refId = `${prefix}-${item.number}`;
    return {
      _id: refId as Id<"tasks">,
      clientId: refId,
      ...createDefaultTask({
        refNumber: item.number,
        refId,
        name: item.name,
        priority: item.type === "bug" ? "High" : "Medium",
        status: item.status,
        taskType: resolveTaskTypeSummary(item.type),
      }),
    };
  });
  const tree = buildTaskTree(tasks);
  return { tree, rows: flattenTree(tree, emptySet, false) };
}

export default function ProjectPreview({ project, prefix }: PreviewProps) {
  const { tree, rows } = sampleTaskRows(prefix);
  return (
    <section className="hidden min-h-[650px] min-w-0 flex-col overflow-hidden border-l border-border/50 bg-black/[0.01] dark:bg-black/10 pt-[clamp(40px,8vh,70px)] pl-12 lg:flex">
      <div className="mb-10 max-w-lg pr-8">
        <h2 className="text-xl font-semibold tracking-tight">What goes in a workspace?</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Start with something you’re building, like a mobile app. Its tasks, agent threads, and pull requests stay together in one workspace.
        </p>
      </div>
      <div className="relative flex-1">
        <div
          inert
          className="absolute inset-0 flex overflow-hidden rounded-tl-xl border-t border-l bg-background shadow-xl [zoom:0.7] xl:[zoom:0.85] [&_[data-slot=table]]:min-w-0 [&_[data-slot=table-head]:last-child]:hidden [&_[data-column-id=agentWork]]:hidden"
        >
          <PreviewSidebar project={project} />
          {/* The preview has no project, so header controls render disabled; show them at full strength. */}
          <div className="flex min-w-0 flex-1 flex-col [&>header]:min-w-[900px] [&_button:disabled]:opacity-100">
            <ProjectHeader
              projectName={project}
              statusFilter="all"
              assigneeFilter={null}
              archiveFilter="active"
              viewMode="list"
              defaultViewListId={inboxListId}
              taskListResultsController={listResults}
              hiddenTaskTableColumns={hiddenColumns}
              listPath={previewPath}
              boardPath={previewPath}
              onStatusFilterChange={noop}
              onAssigneeFilterChange={noop}
              onArchiveFilterChange={noop}
              onSearchTaskSelect={noop}
              getSearchTaskHref={() => previewPath}
              onAddTask={noop}
            />
            <TaskTable
              tasks={rows}
              taskTree={tree}
              maxHeight="100%"
              allowAddTask={false}
              hiddenTaskTableColumns={hiddenColumns}
              inputRefs={{ current: null }}
              registerRow={noop}
              rowSelection={{}}
              onRowSelectionChange={noop}
              sorting={[]}
              onSortingChange={noop}
              statusFilter="all"
              assigneeFilter={null}
              selectedIds={emptySet}
              onRowClick={noop}
              onSelectRow={noop}
              onContextMenuSelectRow={noop}
              isDndEnabled={false}
              reorderTasks={noop}
              reorderMultiple={noop}
              setParent={noop}
              setParentMultiple={noop}
              addTaskValue=""
              onAddTaskChange={noop}
              onAddTaskKeyDown={noop}
              onAddTaskBlur={noop}
              onInlineDraftChange={noop}
              onInlineDraftCommit={noop}
              onInlineDraftCancel={noop}
              updateTask={noop}
              deleteTask={noop}
              addTask={noRow}
              beginInlineTaskDraft={noop}
              focusInput={noop}
              getAdjacentId={noRow}
              getPreviousTaskId={noRow}
              onDuplicate={noop}
              onUpdateStatus={noop}
              onOpenDetails={noop}
              archiveTask={noop}
              unarchiveTask={noop}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
