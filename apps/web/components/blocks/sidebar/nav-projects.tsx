"use client";

import { useQuery } from "convex/react";
import { Check, ChevronsUpDown, Plus, Settings } from "lucide-react";
import { SheetMenuItem, SheetMenuLabel, SheetMenuSeparator, SheetMenuSub } from "@/components/blocks/mobile/mobile-sheet-menu";
import { OrganizationDialog, type OrganizationDialogData } from "@/components/blocks/organization/organization-dialog";
import { ProjectDialog, type ProjectDialogData } from "@/components/blocks/project/project-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useDialogWithData } from "@/hooks/ui/use-dialog";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { AppLink, appRoute, useNavigation, useNavigationLocation } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { cn, getInitials } from "@/lib/utils";
import { NAV_SUBMENU_CLASS, NavMenu } from "./nav-menu";
import { projectSwitchTarget } from "./nav-projects-route-state";
import { NavItemsSkeleton } from "./nav-section";

const ITEM_CLASS = "gap-2 max-md:min-h-11";
/** Lines an icon row's text up with the wider project tiles in the drawer. */
const ICON_ITEM_CLASS = "gap-2 max-md:min-h-11 max-md:gap-3";

interface NavProjectsProps {
  organizationId: Id<"organizations">;
  organizationSlug: string;
  /** Undefined while loading, null without projects. */
  project: NavProject | null | undefined;
  projects: NavProject[] | undefined;
}

/** Switches projects and organizations (docs/specs/app-sidebar.md#project-switcher). */
export function NavProjects({ organizationId, organizationSlug, project, projects }: NavProjectsProps) {
  const navigation = useNavigation();
  const organizations = useQuery(api.organizations.core.listForUser, {});
  const organizationDialog = useDialogWithData<OrganizationDialogData>();
  const projectDialog = useDialogWithData<ProjectDialogData>();
  const organization = organizations?.find((candidate) => candidate._id === organizationId);
  const current = project
    ? { name: project.name, color: project.color, initials: project.alias.slice(0, 2) }
    : project === null && organization
      ? { name: organization.name, color: organization.color, initials: getInitials(organization.name).slice(0, 1) }
      : null;

  return (
    <>
      <NavMenu
        title="Switch project"
        description="Switch projects and organizations, and open organization settings"
        side="bottom"
        trigger={{
          "aria-label": current ? `Switch project: ${current.name}` : "Switch project",
          title: current?.name,
          className: "bg-sidebar-accent/60 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:p-0!",
          children: (
            <>
              {current ? (
                <>
                  <InitialsTile color={current.color} initials={current.initials} />
                  <span className="min-w-0 flex-1 truncate font-medium group-data-[collapsible=icon]:hidden">{current.name}</span>
                </>
              ) : (
                <>
                  <Skeleton className="size-5 shrink-0 rounded-[5px]" />
                  <span className="flex-1 group-data-[collapsible=icon]:hidden">
                    <Skeleton className="h-4 w-24 rounded-sm" />
                  </span>
                </>
              )}
              <ChevronsUpDown className="text-muted-foreground group-data-[collapsible=icon]:hidden" />
            </>
          ),
        }}
      >
        {(pick) => (
          <>
            <div role="group">
              <SheetMenuLabel className="truncate">{organization?.name}</SheetMenuLabel>
              <SheetMenuItem asChild className={ICON_ITEM_CLASS}>
                <AppLink href={appRoute.organizationSettings(organizationSlug, "general")}>
                  <Settings />
                  Organization settings
                </AppLink>
              </SheetMenuItem>
            </div>
            <div role="group">
              <SheetMenuLabel>Projects</SheetMenuLabel>
              <ProjectItems currentOrganizationSlug={organizationSlug} organizationSlug={organizationSlug} projects={projects ?? []} currentProjectId={project?._id} />
              {hasOrgPermission(organization?.role, OrgPermission.PROJECT_CREATE) ? (
                <SheetMenuItem className={ICON_ITEM_CLASS} onClick={pick(() => projectDialog.open({}))}>
                  <Plus />
                  New project
                </SheetMenuItem>
              ) : null}
            </div>
            <SheetMenuSeparator />
            <div role="group">
              <SheetMenuLabel>Organizations</SheetMenuLabel>
              {/* The current organization's projects are already listed above. */}
              {organizations
                ?.filter((candidate) => candidate._id !== organizationId)
                .map((candidate) => (
                  <SheetMenuSub
                    key={candidate._id}
                    subKey={candidate._id}
                    title={candidate.name}
                    triggerClassName={ITEM_CLASS}
                    contentClassName={NAV_SUBMENU_CLASS}
                    trigger={
                      <>
                        <InitialsTile color={candidate.color} initials={getInitials(candidate.name).slice(0, 1)} />
                        <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
                      </>
                    }
                  >
                    <OtherOrganizationProjects currentOrganizationSlug={organizationSlug} organization={candidate} />
                  </SheetMenuSub>
                ))}
              <SheetMenuItem className={ICON_ITEM_CLASS} onClick={pick(() => organizationDialog.open({}))}>
                <Plus />
                New organization
              </SheetMenuItem>
            </div>
          </>
        )}
      </NavMenu>
      <OrganizationDialog dialog={organizationDialog} />
      <ProjectDialog
        organizationId={organizationId}
        dialog={projectDialog}
        onSuccess={(alias) => navigation.push(appRoute.project(organizationSlug, alias))}
      />
    </>
  );
}

/** Another organization's projects, read only once its submenu opens. */
function OtherOrganizationProjects({
  currentOrganizationSlug,
  organization,
}: {
  currentOrganizationSlug: string;
  organization: { _id: Id<"organizations">; slug: string };
}) {
  const projects = useQuery(api.projects.core.listByOrganization, { organizationId: organization._id })?.filter((project) => !project.isArchived);
  if (!projects) return <NavItemsSkeleton count={3} />;
  if (projects.length > 0) {
    return <ProjectItems currentOrganizationSlug={currentOrganizationSlug} organizationSlug={organization.slug} projects={projects} />;
  }
  // The organization's home explains the empty state and creates the first project.
  return (
    <SheetMenuItem asChild className={cn(ITEM_CLASS, "text-muted-foreground")}>
      <AppLink href={appRoute.organization(organization.slug)}>No projects yet</AppLink>
    </SheetMenuItem>
  );
}

function ProjectItems({
  currentOrganizationSlug,
  organizationSlug,
  projects,
  currentProjectId,
}: {
  currentOrganizationSlug: string;
  organizationSlug: string;
  projects: NavProject[];
  currentProjectId?: Id<"projects">;
}) {
  const { pathname } = useNavigationLocation();
  return projects.map((project) => (
    <SheetMenuItem key={project._id} asChild className={ITEM_CLASS}>
      <AppLink href={projectSwitchTarget({ pathname, organizationSlug: currentOrganizationSlug }, organizationSlug, project)} aria-current={project._id === currentProjectId || undefined}>
        <InitialsTile color={project.color} initials={project.alias.slice(0, 2)} />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        {project._id === currentProjectId ? <Check /> : null}
      </AppLink>
    </SheetMenuItem>
  ));
}

function InitialsTile({ color, initials }: { color: string | null | undefined; initials: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-[5px] font-semibold leading-none",
        initials.length === 1 ? "text-[10px]" : "text-[9px]",
        color ? "text-white!" : "bg-icon-muted text-foreground"
      )}
      style={color ? { backgroundColor: color } : undefined}
    >
      <span className="[text-box:trim-both_cap_alphabetic]">{initials}</span>
    </span>
  );
}
