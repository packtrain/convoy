"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ListChecks, MoreHorizontal, Plus } from "lucide-react";
import { TaskListActionsMenu } from "@/components/blocks/project/task-lists/task-list-actions-menu";
import { TaskListFormDialog } from "@/components/blocks/project/task-lists/task-list-form-dialog";
import { TaskListIdentity } from "@/components/blocks/project/task-lists/task-list-identity";
import { useTaskListActions } from "@/components/blocks/project/task-lists/use-task-list-actions";
import type { CreateTaskTarget } from "@/components/blocks/tasks/create-task-dialog-context";
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import { AppLink, appRoute, href, parseProjectParams, projectEntryTarget, useNavigation, useNavigationLocation, type DefaultViewSettings } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { cn } from "@/lib/utils";
import { NAV_DROP_TARGET_CLASS } from "./nav-main";
import { deriveProjectRouteState, projectTasksTarget } from "./nav-projects-route-state";
import { NavListsSkeleton } from "./nav-section";
import { useSidebarTaskDrop } from "./use-sidebar-task-drop";

interface NavListsProps {
  /** Undefined while loading, null without projects. */
  project: NavProject | null | undefined;
  organizationSlug: string;
  /** Adds the `+` on each row; left out where the page has its own create button. */
  onAddTask?: (target: CreateTaskTarget) => void;
}

/** The current project's pinned Lists (docs/specs/project-sidebar-pinned-lists.md). */
export function NavLists({ project, ...props }: NavListsProps) {
  if (project === null) return null;
  return project ? <ProjectLists key={project._id} project={project} {...props} /> : <NavListsSkeleton />;
}

function ProjectLists({ project, organizationSlug, onAddTask }: NavListsProps & { project: NavProject }) {
  const { isMobile } = useSidebar();
  const navigation = useNavigation();
  const { pathname, search } = useNavigationLocation();
  const entries = useQuery(api.tasks.lists.listPinnedForOrganization, { organizationId: project.organizationId });
  const { canManageLists, rowActions, dialogs } = useTaskListActions({ projectId: project._id });
  const { dropTargetKey, getDropTargetProps } = useSidebarTaskDrop(project._id);
  const [isCreating, setIsCreating] = useState(false);

  if (entries === undefined) return <NavListsSkeleton />;

  const route = deriveProjectRouteState(pathname, organizationSlug);
  const isTaskView = route.activeProjectAlias === project.alias && (route.activeSection === "list" || route.activeSection === "kanban");
  const openListRef = parseProjectParams(new URLSearchParams(search)).list ?? null;

  const pinned = entries.find((entry) => entry.projectId === project._id)?.lists ?? [];
  const defaultList = pinned.find((list) => list.isDefaultView);
  // The default view list leads; the rest keep the order the server gives them.
  const lists = defaultList ? [defaultList, ...pinned.filter((list) => list !== defaultList)] : pinned;
  const canAddTask = onAddTask && hasProjectPermission(project.myRole, ProjectPermission.TASK_CREATE);

  // A List's own default view wins over the project's; Backlog has none (OS-1566).
  const listTarget = (listRef: string, list: DefaultViewSettings | null) =>
    projectEntryTarget(href(appRoute.project(organizationSlug, project.alias)), project, {
      listRef,
      list,
    });
  // Dragged tasks come from the List on screen, so that row takes no drop.
  const dropProps = (isActive: boolean, target: Parameters<typeof getDropTargetProps>[0]) => (isActive ? undefined : getDropTargetProps(target));

  // The default view list leads even when it isn't pinned, so its tasks are always one click away.
  const isDefaultActive = isTaskView && (openListRef === null || openListRef === project.defaultViewList?.ref);
  const unpinnedDefaultRow = (
    <SidebarMenuItem {...(project.defaultViewList && dropProps(isDefaultActive, { key: "default", listRef: project.defaultViewList.ref }))}>
      <SidebarMenuButton asChild tooltip={project.defaultViewList?.name ?? "Tasks"} isActive={isDefaultActive} className={cn(dropTargetKey === "default" && NAV_DROP_TARGET_CLASS)}>
        <AppLink href={projectTasksTarget(organizationSlug, project)} aria-current={isDefaultActive ? "page" : undefined}>
          {project.defaultViewList ? (
            <TaskListIdentity list={project.defaultViewList} size="compact" />
          ) : (
            <>
              <ListChecks className="size-4" />
              <span>Tasks</span>
            </>
          )}
        </AppLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );

  return (
    <SidebarGroup>
      <SidebarGroupLabel>Lists</SidebarGroupLabel>
      {canManageLists ? (
        <SidebarGroupAction aria-label="Create list" title="Create list" className="top-2.5 text-muted-foreground" onClick={() => setIsCreating(true)}>
          <Plus />
        </SidebarGroupAction>
      ) : null}
      <SidebarMenu>
        {defaultList ? null : unpinnedDefaultRow}
        {lists.map((list) => {
          const isActive = isTaskView && (openListRef === list.ref || (openListRef === null && list.isDefaultView));
          const hasMenu = rowActions !== undefined;
          return (
            <SidebarMenuItem key={list.ref} {...dropProps(isActive, { key: list.ref, listRef: list.ref })}>
              <SidebarMenuButton
                asChild
                tooltip={list.name}
                isActive={isActive}
                reserveActionSpace={false}
                className={cn(
                  hasMenu && "max-md:pr-8",
                  (hasMenu || canAddTask) && "group-hover/menu-item:pr-8 group-focus-within/menu-item:pr-8",
                  hasMenu && canAddTask && "group-hover/menu-item:pr-14 group-focus-within/menu-item:pr-14",
                  dropTargetKey === list.ref && NAV_DROP_TARGET_CLASS
                )}
              >
                <AppLink href={listTarget(list.ref, list.type === "list" ? list : null)} aria-current={isActive ? "page" : undefined}>
                  <TaskListIdentity list={list} size="compact" />
                </AppLink>
              </SidebarMenuButton>
              {canAddTask ? (
                <SidebarMenuAction
                  showOnHover
                  aria-label={`Add task to ${list.name}`}
                  title={`Add task to ${list.name}`}
                  className={cn(hasMenu && "right-7")}
                  onClick={() => onAddTask({ projectAlias: project.alias, listRef: list.ref })}
                >
                  <Plus />
                </SidebarMenuAction>
              ) : null}
              {rowActions ? (
                <TaskListActionsMenu
                  list={list}
                  actions={rowActions}
                  side={isMobile ? "bottom" : "right"}
                  align={isMobile ? "end" : "start"}
                  trigger={
                    <SidebarMenuAction showOnHover aria-label={`Actions for ${list.name}`}>
                      <MoreHorizontal />
                    </SidebarMenuAction>
                  }
                />
              ) : null}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
      {dialogs}
      <TaskListFormDialog
        projectId={project._id}
        open={isCreating && canManageLists}
        onOpenChange={setIsCreating}
        // Opened right away: a member who can't pin would not see it in the sidebar.
        onCreated={(list) => navigation.push(listTarget(list.ref, list))}
      />
    </SidebarGroup>
  );
}
