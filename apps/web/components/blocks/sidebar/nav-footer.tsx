"use client";

import { useQuery } from "convex/react";
import { Bell, Settings, UserPlus, Zap } from "lucide-react";
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import { appRoute, useNavigationLocation } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { deriveProjectSettingsSidebarState } from "./app-sidebar-route-state";
import { NavLink } from "./nav-section";

interface NavFooterProps {
  /** Notifications and Settings only, for the mobile menu. */
  compact?: boolean;
  project: NavProject;
  organizationSlug: string;
  notificationsActive: boolean;
  notificationsBoundaryId?: string;
  onToggleNotifications: () => void;
}

/** The current project's notifications, Automations, invites and settings, above the profile menu. */
export function NavFooter({ compact = false, project, organizationSlug, notificationsActive, notificationsBoundaryId, onToggleNotifications }: NavFooterProps) {
  const { pathname } = useNavigationLocation();
  const unreadCount = useQuery(api.notifications.core.unreadCount, { organizationId: project.organizationId, projectId: project._id }) ?? 0;
  const { projectAlias, section } = deriveProjectSettingsSidebarState(pathname, organizationSlug);
  const openSection = projectAlias === project.alias ? section : null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip="Notifications"
          data-notifications-boundary={notificationsBoundaryId}
          isActive={notificationsActive}
          onClick={onToggleNotifications}
        >
          <Bell className="size-4" />
          <span>Notifications</span>
        </SidebarMenuButton>
        {unreadCount > 0 ? (
          <SidebarMenuBadge className="right-2 h-4.5 min-w-4.5 rounded-full bg-destructive px-1 text-[10px] font-medium text-white peer-hover/menu-button:text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </SidebarMenuBadge>
        ) : null}
      </SidebarMenuItem>
      {/* Editing an Automation needs threads access; viewers reach the page from the settings nav. */}
      {!compact && hasProjectPermission(project.myRole, ProjectPermission.CLI_THREAD) ? (
        <NavLink icon={Zap} label="Automations" href={appRoute.projectSettings(organizationSlug, project.alias, "automations")} isActive={openSection === "automations"} />
      ) : null}
      {/* A shortcut into Settings, which keeps the highlight there. */}
      {!compact && hasProjectPermission(project.myRole, ProjectPermission.PROJECT_MEMBERS_ADD) ? (
        <NavLink icon={UserPlus} label="Invite members" href={appRoute.projectSettings(organizationSlug, project.alias, "members")} isActive={false} />
      ) : null}
      <NavLink
        icon={Settings}
        label="Settings"
        href={appRoute.projectSettings(organizationSlug, project.alias, "general")}
        isActive={openSection !== null && (compact || openSection !== "automations")}
      />
    </SidebarMenu>
  );
}
