"use client";

import { Skeleton } from "@/components/ui/skeleton";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { PinnedProjects } from "./pinned-projects";
import { NavItemsSkeleton, NavListsSkeleton } from "./nav-section";

/** Org layout placeholder: the sidebar's brand, project switcher, nav, List and footer rows beside an empty inset. */
export function AppShellSkeleton() {
  return (
    <SidebarProvider aria-label="Loading workspace">
      <Sidebar collapsible="icon">
        <SidebarHeader className="gap-3 pt-3.5">
          <div className="flex h-7 items-center px-2">
            <Skeleton className="h-4.5 w-24 rounded-sm" />
          </div>
          <div className="flex h-8 items-center gap-2 rounded-md bg-sidebar-accent/60 px-2 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:px-1.5">
            <Skeleton className="size-5 shrink-0 rounded-[5px]" />
            <Skeleton className="h-4 w-24 rounded-sm group-data-[collapsible=icon]:hidden" />
          </div>
        </SidebarHeader>
        <SidebarContent>
          <PinnedProjects currentProjectId={undefined} isLoading />
          <SidebarGroup>
            <NavItemsSkeleton count={5} />
          </SidebarGroup>
          <NavListsSkeleton />
        </SidebarContent>
        <SidebarFooter>
          <div className="flex h-12 items-center gap-2 px-2">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <Skeleton className="h-4 w-28 rounded-sm group-data-[collapsible=icon]:hidden" />
          </div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset />
    </SidebarProvider>
  );
}
