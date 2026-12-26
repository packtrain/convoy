import type { LucideIcon } from "lucide-react";
import { SidebarGroup, SidebarGroupLabel, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { AppLink, type RouteTarget } from "@/lib/navigation";

/** One page row in the sidebar. */
export function NavLink({ icon: Icon, label, href, isActive }: { icon: LucideIcon; label: string; href: RouteTarget; isActive: boolean }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild tooltip={label} isActive={isActive}>
        <AppLink href={href} aria-current={isActive ? "page" : undefined}>
          <Icon className="size-4" />
          <span>{label}</span>
        </AppLink>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** Placeholder rows with the height and icon slot of `NavLink`. */
export function NavItemsSkeleton({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => (
    <div key={index} data-testid="nav-item-skeleton" className="flex h-8 items-center gap-2 px-2">
      <Skeleton className="size-4 shrink-0 rounded-sm" />
      <Skeleton className="h-4 w-28 rounded-sm group-data-[collapsible=icon]:hidden" />
    </div>
  ));
}

/** Placeholder for the Lists group, its label included. */
export function NavListsSkeleton() {
  return (
    <SidebarGroup>
      <SidebarGroupLabel>
        <Skeleton className="h-3 w-8 rounded-sm" />
      </SidebarGroupLabel>
      <NavItemsSkeleton count={2} />
    </SidebarGroup>
  );
}
