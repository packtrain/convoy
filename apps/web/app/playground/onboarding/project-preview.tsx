import {
  Bell,
  BotMessageSquare,
  ChevronsUpDown,
  Github,
  GitPullRequest,
  Hash,
  Keyboard,
  PanelLeft,
  Plus,
  Settings,
  TowerControl,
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
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarSeparator,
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

const projectLinks: [LucideIcon, string][] = [
  [BotMessageSquare, "Threads"],
  [TowerControl, "Watch Tower"],
  [GitPullRequest, "Pull Requests"],
  [Github, "Issues"],
];

// Mirrors the sub-item classes in components/blocks/sidebar/nav-projects.tsx.
const subItemButtonClass =
  "relative w-full bg-transparent hover:bg-transparent data-active:bg-transparent data-active:font-semibold data-active:text-sidebar-foreground";
const activeRuleClass =
  "before:absolute before:-left-2.75 before:top-1 before:bottom-1 before:w-0.5 before:bg-sidebar-foreground/50 before:content-['']";

type PreviewProps = { organization: string; project: string; prefix: string };

function PreviewSidebar({ organization, project }: Omit<PreviewProps, "prefix">) {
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
          <SidebarMenu className="[&>li]:flex [&>li]:h-8 [&>li]:items-center [&>li]:gap-2 [&>li]:px-2">
            <SidebarMenuItem className="font-medium">
              <Plus />
              Add task
            </SidebarMenuItem>
            <SidebarMenuItem>
              <TowerControl />
              Watch Tower
            </SidebarMenuItem>
            <SidebarMenuItem>
              <Bell />
              Notifications
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel className="justify-between">
            Projects
            <Plus />
          </SidebarGroupLabel>
          <SidebarMenu>
            <SidebarMenuItem className="flex h-8 items-center gap-2 rounded-md bg-sidebar-accent px-2">
              <Hash strokeWidth={1} className="shrink-0 text-blue-500" />
              <span className="truncate">{project}</span>
            </SidebarMenuItem>
            <SidebarMenuItem>
              <SidebarMenuSub className="mt-1 mr-1 ml-3.5 pr-0">
                {projectLinks.map(([Icon, label]) => (
                  <SidebarMenuSubItem key={label}>
                    <SidebarMenuSubButton asChild className={subItemButtonClass}>
                      <span>
                        <Icon className="!size-3.5 shrink-0 text-muted-foreground" />
                        {label}
                      </span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
                {sampleLists.map((list, index) => (
                  <SidebarMenuSubItem key={list.name} className={index === 0 ? activeRuleClass : undefined}>
                    <SidebarMenuSubButton asChild isActive={index === 0} className={subItemButtonClass}>
                      <span>
                        <TaskListIdentity list={list} size="compact" />
                      </span>
                    </SidebarMenuSubButton>
                  </SidebarMenuSubItem>
                ))}
              </SidebarMenuSub>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <div className="flex h-7 items-center gap-2 px-2 text-xs">
          <Settings />
          Organization settings
        </div>
        {/* Same inset as the real footer in app-sidebar.tsx. */}
        <SidebarSeparator className="my-0" style={{ width: "calc(100% - 1rem)" }} />
        <div className="flex h-7 items-center gap-2 px-2 text-xs">
          <Keyboard />
          Keyboard shortcuts
        </div>
        <div className="flex h-12 items-center gap-2 p-2">
          <Avatar className="size-8 rounded-lg">
            <AvatarFallback className="rounded-lg text-xs">AM</AvatarFallback>
          </Avatar>
          <div className="grid min-w-0 flex-1 leading-tight">
            <span className="font-medium">Alex Morgan</span>
            <span className="truncate text-xs text-muted-foreground">{organization}</span>
          </div>
          <ChevronsUpDown />
        </div>
      </SidebarFooter>
    </aside>
  );
}

const previewPath = href(appRoute.playgroundOnboarding());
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

function sampleTaskRows(prefix: string, empty: boolean) {
  const tasks: Task[] = (empty ? [] : sampleTasks).map((item) => {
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

export default function ProjectPreview({ organization, project, prefix, empty = false }: PreviewProps & { empty?: boolean }) {
  const { tree, rows } = sampleTaskRows(prefix, empty);
  return (
    <section className="hidden min-h-[650px] min-w-0 flex-col overflow-hidden border-l border-border/50 pt-[clamp(40px,8vh,70px)] pl-12 lg:flex">
      <div className="mb-10 max-w-lg pr-8">
        {empty ? <h2 className="text-xl font-semibold tracking-tight">Your Inbox</h2> : <>
        <h2 className="text-xl font-semibold tracking-tight">What goes in a project?</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Start with something you’re building, like a mobile app. Its tasks, agent threads, and pull requests stay together in one project.
        </p></>}
      </div>
      <div className="relative flex-1">
        <div
          inert
          className="absolute inset-0 flex overflow-hidden rounded-tl-xl border bg-background shadow-xl [zoom:0.7] xl:[zoom:0.85] [&_[data-slot=table]]:min-w-0 [&_[data-slot=table-head]:last-child]:hidden [&_[data-column-id=agentWork]]:hidden"
        >
          <PreviewSidebar organization={organization} project={project} />
          {/* The preview has no project, so header controls render disabled; show them at full strength. */}
          <div className="flex min-w-0 flex-1 flex-col [&>header]:min-w-[900px] [&_button:disabled]:opacity-100">
            <ProjectHeader
              projectName={project}
              statusFilter="all"
              assigneeFilter={null}
              archiveFilter="active"
              viewMode="list"
              defaultListId={inboxListId}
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
