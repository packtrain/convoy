"use client";

import type { DragEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { BotMessageSquare, FileCode, FileText, Github, GitPullRequest, PinOff, Plus, Settings, TowerControl, UserPlus, Zap } from "lucide-react";
import { useArtifactMoveDrop } from "@/components/blocks/artifacts/artifact-move";
import type { CreateTaskTarget } from "@/components/blocks/tasks/create-task-dialog-context";
import {
  useSidebar,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ARTIFACT_UNPINNED_TOAST } from "@/lib/artifacts/hooks/use-artifact-pin";
import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, useNavigationLocation } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { setResourceDragPayload } from "@/lib/tasks/resource-drag";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { deriveProjectSettingsSidebarState } from "./app-sidebar-route-state";
import { deriveProjectRouteState } from "./nav-projects-route-state";
import { NavItemsSkeleton, NavLink } from "./nav-section";

/** A sidebar row a drag can drop on: Lists take tasks, Artifacts takes task artifacts. */
export const NAV_DROP_TARGET_CLASS = "bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-sidebar-ring";

interface NavMainProps {
  compact?: boolean;
  /** Undefined while loading, null without projects. */
  project: NavProject | null | undefined;
  organizationSlug: string;
  onAddTask: (target: CreateTaskTarget) => void;
}

/** The current project's pages, and its Developer group (docs/specs/app-sidebar.md#project-navigation). */
export function NavMain({ compact = false, project, organizationSlug, onAddTask }: NavMainProps) {
  const { pathname } = useNavigationLocation();
  if (project === undefined) {
    return (
      <SidebarGroup>
        <NavItemsSkeleton count={compact ? 4 : 5} />
      </SidebarGroup>
    );
  }
  if (project === null) return null;

  const { alias } = project;
  const route = deriveProjectRouteState(pathname, organizationSlug);
  const activeSection = route.activeProjectAlias === alias ? route.activeSection : null;
  const canUseThreads = hasProjectPermission(project.myRole, ProjectPermission.CLI_THREAD);

  return (
    <>
      <SidebarGroup>
        <SidebarMenu>
          {hasProjectPermission(project.myRole, ProjectPermission.TASK_CREATE) ? (
            <SidebarMenuItem>
              <SidebarMenuButton className="font-medium" tooltip="Add task" onClick={() => onAddTask({ projectAlias: alias })}>
                <Plus className="size-4" />
                <span>Add task</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}
          {canUseThreads ? (
            <>
              <NavLink icon={TowerControl} label="Watch Tower" href={appRoute.projectWatchTower(organizationSlug, alias)} isActive={activeSection === "watch-tower"} />
              <NavLink icon={BotMessageSquare} label="Threads" href={appRoute.projectThreads(organizationSlug, alias)} isActive={activeSection === "threads"} />
            </>
          ) : null}
          <NavArtifacts
            project={project}
            organizationSlug={organizationSlug}
            isArtifactsSection={activeSection === "artifacts"}
            openArtifactId={route.activeArtifactId ?? null}
          />
          {!compact && <SettingsRow project={project} organizationSlug={organizationSlug} />}
        </SidebarMenu>
      </SidebarGroup>
      {project.hasActiveRepository || project.showIssues ? (
        <SidebarGroup>
          <SidebarGroupLabel>Developer</SidebarGroupLabel>
          <SidebarMenu>
            {/* Every member reads PRs, viewers included (docs/specs/github-integration.md). */}
            {project.hasActiveRepository ? (
              <NavLink icon={GitPullRequest} label="Pull Requests" href={appRoute.projectPullRequests(organizationSlug, alias)} isActive={activeSection === "pull-requests"} />
            ) : null}
            {/* Off until an admin turns Issues on (docs/specs/github-issues.md#turning-issues-on). */}
            {project.showIssues ? (
              <NavLink icon={Github} label="Issues" href={appRoute.projectIssues(organizationSlug, alias)} isActive={activeSection === "issues"} />
            ) : null}
          </SidebarMenu>
        </SidebarGroup>
      ) : null}
    </>
  );
}

function SettingsRow({ project, organizationSlug }: { project: NavProject; organizationSlug: string }) {
  const { state } = useSidebar();
  const { pathname } = useNavigationLocation();
  const { projectAlias, section } = deriveProjectSettingsSidebarState(pathname, organizationSlug);
  const active = projectAlias === project.alias && section !== null;
  const expanded = state === "expanded";
  const shortcutClass = "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/72 hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring";

  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip="Settings" isActive={active} className="pr-16">
        <AppLink href={appRoute.projectSettings(organizationSlug, project.alias, "general")} aria-current={active ? "page" : undefined}>
          <Settings className="size-4" />
          <span>Settings</span>
        </AppLink>
      </SidebarMenuButton>
      {expanded && (
        <div className="absolute top-0.5 right-1 flex">
          {hasProjectPermission(project.myRole, ProjectPermission.CLI_THREAD) && (
            <AppLink href={appRoute.projectSettings(organizationSlug, project.alias, "automations")} aria-label="Automations" title="Automations" className={shortcutClass}>
              <Zap className="size-4" />
            </AppLink>
          )}
          {hasProjectPermission(project.myRole, ProjectPermission.PROJECT_MEMBERS_ADD) && (
            <AppLink href={appRoute.projectSettings(organizationSlug, project.alias, "members")} aria-label="Invite members" title="Invite members" className={shortcutClass}>
              <UserPlus className="size-4" />
            </AppLink>
          )}
        </div>
      )}
    </SidebarMenuItem>
  );
}

/** Artifacts with its pinned artifacts; a task artifact dropped on it moves to the project (docs/specs/project-artifacts.md#pins). */
function NavArtifacts({
  project,
  organizationSlug,
  isArtifactsSection,
  openArtifactId,
}: {
  project: NavProject;
  organizationSlug: string;
  isArtifactsSection: boolean;
  openArtifactId: string | null;
}) {
  const entries = useQuery(api.artifacts.artifacts.listPinnedArtifactsForOrganization, { organizationId: project.organizationId });
  const unpin = useMutation(api.artifacts.artifacts.unpinArtifact);
  // Read-only members get an inert item (docs/specs/read-only-viewer-ux.md).
  const canMove = hasProjectPermission(project.myRole, ProjectPermission.TASK_UPDATE);
  const drop = useArtifactMoveDrop({ projectId: canMove ? project._id : undefined, to: "project" });
  const pinned = entries?.find((entry) => entry.projectId === project._id)?.artifacts ?? [];
  // A pinned artifact open on its page takes the highlight. While pins load, neither row has it.
  const isActive =
    isArtifactsSection && (openArtifactId === null || (entries !== undefined && !pinned.some((artifact) => artifact._id === openArtifactId)));

  const handleUnpin = (artifactId: Id<"artifacts">) => {
    unpin({ artifactId })
      .then(() => toast.success(ARTIFACT_UNPINNED_TOAST))
      .catch((error) => showConvexErrorToast(error, "Could not unpin the artifact"));
  };

  return (
    <>
      <SidebarMenuItem {...drop.dropProps}>
        {drop.dialog}
        <SidebarMenuButton asChild tooltip="Artifacts" isActive={isActive} className={cn(drop.isOver && NAV_DROP_TARGET_CLASS)}>
          <AppLink href={appRoute.projectArtifacts(organizationSlug, project.alias)} aria-current={isActive ? "page" : undefined}>
            <FileText className="size-4" />
            <span>Artifacts</span>
          </AppLink>
        </SidebarMenuButton>
      </SidebarMenuItem>
      {pinned.length > 0 ? (
        // Its own item, so hovering a pin leaves the Artifacts row alone.
        <SidebarMenuItem>
          <SidebarMenuSub className="mr-0 pr-0">
            {pinned.map((artifact) => {
              const isOpen = isArtifactsSection && artifact._id === openArtifactId;
              const Icon = artifact.contentType === "html" ? FileCode : FileText;
              return (
                <SidebarMenuSubItem key={artifact._id}>
                  <SidebarMenuSubButton
                    asChild
                    isActive={isOpen}
                    className={cn(canMove && "[@media(hover:none)]:pr-6 group-hover/menu-sub-item:pr-6 group-focus-within/menu-sub-item:pr-6")}
                  >
                    <AppLink
                      href={appRoute.projectArtifact(organizationSlug, project.alias, artifact._id)}
                      aria-current={isOpen ? "page" : undefined}
                      {...(canMove && {
                        draggable: true,
                        onDragStart: (event: DragEvent<HTMLElement>) => {
                          setResourceDragPayload(event.dataTransfer, { kind: "artifact", projectId: project._id, resourceId: artifact._id, name: artifact.name, isPinned: true });
                          event.dataTransfer.effectAllowed = "move";
                        },
                      })}
                    >
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate">{artifact.name}</span>
                    </AppLink>
                  </SidebarMenuSubButton>
                  {canMove ? (
                    // Hidden until hover only where the input can hover.
                    <SidebarMenuAction
                      aria-label={`Unpin ${artifact.name} from sidebar`}
                      title="Unpin from sidebar"
                      className="top-1 right-1 [@media(hover:hover)]:opacity-0 group-hover/menu-sub-item:opacity-100 group-focus-within/menu-sub-item:opacity-100 [&>svg]:!size-3"
                      onClick={() => handleUnpin(artifact._id)}
                    >
                      <PinOff />
                    </SidebarMenuAction>
                  ) : null}
                </SidebarMenuSubItem>
              );
            })}
          </SidebarMenuSub>
        </SidebarMenuItem>
      ) : null}
    </>
  );
}
