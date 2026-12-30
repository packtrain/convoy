"use client";

import { useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { GettingStartedCard } from "@/components/blocks/getting-started";
import { NavFooter } from "@/components/blocks/sidebar/nav-footer";
import { NavLists } from "@/components/blocks/sidebar/nav-lists";
import { NavMain } from "@/components/blocks/sidebar/nav-main";
import { NavProjects } from "@/components/blocks/sidebar/nav-projects";
import { PinnedProjects } from "@/components/blocks/sidebar/pinned-projects";
import { NavUser } from "@/components/blocks/sidebar/nav-user";
import { NotificationsSubpage } from "@/components/blocks/sidebar/notifications-subpage";
import { useCurrentProject } from "@/lib/routing/use-current-project";
import { MobileDrawerPanel } from "./mobile-drawer-panel";

interface MobileMenuPanelProps {
  organizationId: Id<"organizations">;
  organizationSlug: string;
  onAddTask: () => void;
  onClose: () => void;
}

/** The sidebar's navigation in the mobile Menu drawer (docs/specs/mobile-bottom-nav.md). */
export function MobileMenuPanel({
  organizationId,
  organizationSlug,
  onAddTask,
  onClose,
}: MobileMenuPanelProps) {
  const { project, projects } = useCurrentProject(organizationId, organizationSlug);
  const [notificationsDrawerOpen, setNotificationsDrawerOpen] = useState(false);

  return (
    <div className="flex h-full flex-col" onClick={(e) => {
      if ((e.target as HTMLElement).closest("a")) {
        onClose();
      }
    }}>
      <div className="p-2">
        <NavProjects organizationId={organizationId} organizationSlug={organizationSlug} project={project} projects={projects} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
        <PinnedProjects currentProjectId={project?._id} isLoading={project === undefined} />
        <NavMain compact project={project} organizationSlug={organizationSlug} onAddTask={onAddTask} />
        <NavLists project={project} organizationSlug={organizationSlug} />
        {/* At the bottom while the rows fit, after them once they don't. */}
        <div className="mt-auto px-2 pt-6">
          <GettingStartedCard compact organizationId={organizationId} organizationSlug={organizationSlug} />
          {project ? (
            <NavFooter
              project={project}
              organizationSlug={organizationSlug}
              notificationsActive={notificationsDrawerOpen}
              onToggleNotifications={() => setNotificationsDrawerOpen((open) => !open)}
            />
          ) : null}
        </div>
      </div>
      <div className="p-2">
        <NavUser organizationId={organizationId} organizationSlug={organizationSlug} onSettingsClose={onClose} />
      </div>
      {project ? (
        <MobileDrawerPanel open={notificationsDrawerOpen} onClose={() => setNotificationsDrawerOpen(false)}>
          <NotificationsSubpage project={project} onBack={() => setNotificationsDrawerOpen(false)} />
        </MobileDrawerPanel>
      ) : null}
    </div>
  );
}
