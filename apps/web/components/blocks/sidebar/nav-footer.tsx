"use client";

import { useQuery } from "convex/react";
import { Bell, Settings } from "lucide-react";
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import { appRoute, useNavigationLocation } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { deriveProjectSettingsSidebarState } from "./app-sidebar-route-state";
import { NavLink } from "./nav-section";

interface NavFooterProps {
  project: NavProject;
  organizationSlug: string;
  notificationsActive: boolean;
  onToggleNotifications: () => void;
}

/** Notifications and Settings in the mobile menu. */
export function NavFooter({ project, organizationSlug, notificationsActive, onToggleNotifications }: NavFooterProps) {
  const { pathname } = useNavigationLocation();
  const unreadCount = useQuery(api.notifications.core.unreadCount, { organizationId: project.organizationId, projectId: project._id }) ?? 0;
  const { projectAlias, section } = deriveProjectSettingsSidebarState(pathname, organizationSlug);
  const openSection = projectAlias === project.alias ? section : null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip="Notifications"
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
      <NavLink
        icon={Settings}
        label="Settings"
        href={appRoute.projectSettings(organizationSlug, project.alias, "general")}
        isActive={openSection !== null}
      />
    </SidebarMenu>
  );
}
