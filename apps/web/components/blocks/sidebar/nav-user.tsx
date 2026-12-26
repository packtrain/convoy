"use client";

import { useRef, useState } from "react";
import { useQuery } from "convex/react";
import {
  Bell,
  Bot,
  Check,
  ChevronsUpDown,
  Github,
  HardDrive,
  Key,
  LogOut,
  Palette,
  Plus,
  Server,
  Settings,
  UserCog,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { GettingStartedDialog, useGettingStartedProject } from "@/components/blocks/getting-started";
import {
  SheetMenu,
  SheetMenuItem,
  SheetMenuLabel,
  SheetMenuPageOnly,
  SheetMenuSeparator,
  SheetMenuSub,
} from "@/components/blocks/mobile/mobile-sheet-menu";
import { OrganizationDialog, type OrganizationDialogData } from "@/components/blocks/organization/organization-dialog";
import { ProjectDialog, type ProjectDialogData } from "@/components/blocks/project/project-dialog";
import { UserSettingsDialog, type UserSettingsSectionId } from "@/components/blocks/user/settings";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useDialogWithData } from "@/hooks/ui/use-dialog";
import { useAppSignOut, useAppUser } from "@/lib/auth/hooks";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { AppLink, appRoute, useNavigation, useNavigationLocation } from "@/lib/navigation";
import type { NavProject } from "@/lib/routing/use-current-project";
import { cn, getInitials } from "@/lib/utils";
import { HelpMenu, PROFILE_SUBMENU_CLASS } from "./help-menu";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import { projectSwitchTarget } from "./nav-projects-route-state";
import { NavItemsSkeleton } from "./nav-section";

const PROFILE_SETTINGS: { label: string; items: { id: UserSettingsSectionId; label: string; icon: LucideIcon }[] }[] = [
  {
    label: "Preferences",
    items: [
      { id: "general", label: "General", icon: Settings },
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    label: "Agent setup",
    items: [
      { id: "agents", label: "Agent preferences", icon: Bot },
      { id: "profiles", label: "CLI profiles", icon: Server },
      { id: "environments", label: "Environments", icon: HardDrive },
    ],
  },
  {
    label: "Connections & development",
    items: [
      { id: "connected-accounts", label: "Connected accounts", icon: Github },
      { id: "api-keys", label: "API keys", icon: Key },
      { id: "developer", label: "Developer", icon: Wrench },
    ],
  },
];

const ITEM_CLASS = "gap-2 max-md:min-h-11";
/** Lines an icon row's text up with the wider project tiles in the drawer. */
const ICON_ITEM_CLASS = "gap-2 max-md:min-h-11 max-md:gap-3";

interface NavUserProps {
  organizationId: Id<"organizations">;
  organizationSlug: string;
  /** Undefined while loading, null without projects. */
  project: NavProject | null | undefined;
  projects: NavProject[] | undefined;
  /** A phone closes its app menu with the settings opened from it. */
  onSettingsClose?: () => void;
}

/** The profile menu: projects, organizations, profile settings and help (docs/specs/app-sidebar.md#profile-menu). */
export function NavUser({ organizationId, organizationSlug, project, projects, onSettingsClose }: NavUserProps) {
  const { isMobile } = useSidebar();
  const navigation = useNavigation();
  const signOut = useAppSignOut();
  const { user } = useAppUser();
  const organizations = useQuery(api.organizations.core.listForUser, {});
  const organizationDialog = useDialogWithData<OrganizationDialogData>();
  const projectDialog = useDialogWithData<ProjectDialogData>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSectionId>("general");
  const [helpDialog, setHelpDialog] = useState<"getting-started" | "shortcuts" | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Runs once the menu has given focus back to its trigger, so closing the dialog returns it there.
  const openPicked = useRef<(() => void) | null>(null);
  const pick = (open: () => void) => () => {
    openPicked.current = open;
    setMenuOpen(false);
  };
  const onMenuClosed = () => {
    triggerRef.current?.focus();
    openPicked.current?.();
    openPicked.current = null;
  };
  const pickSettings = (section: UserSettingsSectionId) =>
    pick(() => {
      setSettingsSection(section);
      setSettingsOpen(true);
    });

  const name = user?.fullName ?? user?.firstName ?? "User";
  const avatar = (
    <Avatar className="size-8 group-data-[collapsible=icon]:size-7">
      <AvatarImage src={user?.imageUrl ?? ""} alt="" />
      <AvatarFallback className="text-xs">{getInitials(name)}</AvatarFallback>
    </Avatar>
  );
  const organization = organizations?.find((candidate) => candidate._id === organizationId);
  // Projects load with the page; a blank line holds their place.
  const context = project === undefined ? "\u00A0" : (project?.name ?? organization?.name ?? "\u00A0");
  const setupProject = useGettingStartedProject(organizationId, organizationSlug);

  const trigger = (
    <SidebarMenuButton
      ref={triggerRef}
      size="lg"
      className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center"
    >
      {avatar}
      <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
        <span className="truncate font-medium">{name}</span>
        <span className="truncate text-xs text-muted-foreground">{context}</span>
      </span>
      <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground group-data-[collapsible=icon]:hidden" />
    </SidebarMenuButton>
  );
  const menu = (
    <>
      <SheetMenuPageOnly>
        <div className="flex items-center gap-2 px-1.5 py-2">
          {avatar}
          <span className="grid min-w-0 flex-1 text-sm leading-tight">
            <span className="truncate font-medium">{name}</span>
            <span className="truncate text-xs text-muted-foreground">{user?.email}</span>
          </span>
          <SheetMenuItem aria-label="General profile settings" title="Profile settings" className="size-7 justify-center p-0 max-md:size-11" onClick={pickSettings("general")}>
            <Settings />
          </SheetMenuItem>
        </div>
      </SheetMenuPageOnly>
      <SheetMenuSeparator />
      <SheetMenuSub
        subKey="profile-settings"
        title="Profile settings"
        triggerClassName="max-md:min-h-11"
        contentClassName={PROFILE_SUBMENU_CLASS}
        trigger={
          <>
            <UserCog />
            <span className="flex-1">Profile settings</span>
          </>
        }
      >
        {PROFILE_SETTINGS.map((group, index) => (
          <div key={group.label} role="group" aria-label={group.label}>
            {index > 0 ? <SheetMenuSeparator /> : null}
            <SheetMenuLabel>{group.label}</SheetMenuLabel>
            {group.items.map(({ id, label, icon: Icon }) => (
              <SheetMenuItem key={id} className="max-md:min-h-11" onClick={pickSettings(id)}>
                <Icon />
                {label}
              </SheetMenuItem>
            ))}
          </div>
        ))}
      </SheetMenuSub>
      <HelpMenu
        onGettingStarted={setupProject ? pick(() => setHelpDialog("getting-started")) : undefined}
        onShortcuts={pick(() => setHelpDialog("shortcuts"))}
      />
      <SheetMenuSeparator />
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
              contentClassName={PROFILE_SUBMENU_CLASS}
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
      <SheetMenuSeparator />
      <SheetMenuItem className="max-md:min-h-11" onClick={() => void signOut({ redirectUrl: "/" })}>
        <LogOut />
        Log out
      </SheetMenuItem>
    </>
  );

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          {isMobile ? (
            <SheetMenu
              open={menuOpen}
              onOpenChange={setMenuOpen}
              trigger={trigger}
              title="Profile menu"
              description="Switch projects and organizations, and open settings and help"
              onCloseAutoFocus={onMenuClosed}
            >
              {menu}
            </SheetMenu>
          ) : (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="end" className="min-w-60 rounded-xl" onCloseAutoFocus={onMenuClosed}>
                {menu}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </SidebarMenuItem>
      </SidebarMenu>

      <UserSettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) onSettingsClose?.();
        }}
        section={settingsSection}
        onSectionChange={setSettingsSection}
      />
      <OrganizationDialog dialog={organizationDialog} />
      <ProjectDialog
        organizationId={organizationId}
        dialog={projectDialog}
        onSuccess={(alias) => navigation.push(appRoute.project(organizationSlug, alias))}
      />
      {setupProject ? (
        <GettingStartedDialog
          open={helpDialog === "getting-started"}
          onOpenChange={(open) => setHelpDialog(open ? "getting-started" : null)}
          organizationSlug={organizationSlug}
          project={setupProject}
        />
      ) : null}
      <KeyboardShortcutsDialog
        open={helpDialog === "shortcuts"}
        onOpenChange={(open) => setHelpDialog(open ? "shortcuts" : null)}
        organizationId={organizationId}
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
