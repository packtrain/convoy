"use client";

import { useState, type ReactNode } from "react";
import {
  ArrowUpRight,
  Bell,
  BookOpen,
  Bot,
  BotMessageSquare,
  Check,
  ChevronsUpDown,
  CircleHelp,
  Compass,
  FileText,
  GitPullRequest,
  Github,
  HardDrive,
  Hash,
  Inbox,
  Key,
  Keyboard,
  LogOut,
  Megaphone,
  MessageSquare,
  Palette,
  Plus,
  Server,
  Settings,
  UserCog,
  Wrench,
  Zap,
} from "lucide-react";
import { TaskListIdentity } from "@/components/blocks/project/task-lists/task-list-identity";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { SidebarBrand } from "@/components/blocks/sidebar/sidebar-brand";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { externalRoutes } from "@/lib/navigation/routes";

interface PinnedList {
  id: string;
  name: string;
  color: string;
}

interface Project {
  id: string;
  name: string;
  alias: string;
  color: string;
  notifications: number;
  unreadThreads: number;
  lists: PinnedList[];
}

interface Organization {
  id: string;
  name: string;
  color: string;
  projects: Project[];
}

const OPENSANA_PROJECTS: Project[] = [
  {
    id: "os",
    name: "Convoy",
    alias: "OS",
    color: "#6366f1",
    notifications: 2,
    unreadThreads: 0,
    lists: [
      { id: "m2", name: "Milestone 2", color: "#f59e0b" },
      { id: "bugs", name: "Bugs", color: "#ef4444" },
      { id: "landing", name: "Landing", color: "#10b981" },
    ],
  },
  {
    id: "web",
    name: "Marketing site",
    alias: "WEB",
    color: "#0ea5e9",
    notifications: 5,
    unreadThreads: 3,
    lists: [{ id: "launch", name: "Launch", color: "#8b5cf6" }],
  },
  { id: "ops", name: "Infrastructure", alias: "OPS", color: "#f97316", notifications: 0, unreadThreads: 1, lists: [] },
  {
    id: "mob",
    name: "Mobile app",
    alias: "MOB",
    color: "#14b8a6",
    notifications: 0,
    unreadThreads: 0,
    lists: [
      { id: "ios", name: "iOS", color: "#64748b" },
      { id: "android", name: "Android", color: "#22c55e" },
    ],
  },
];

const ORGANIZATIONS: Organization[] = [
  { id: "opensana", name: "Opensana", color: "#6366f1", projects: OPENSANA_PROJECTS },
  {
    id: "acme",
    name: "Acme",
    color: "#ef4444",
    projects: [
      { id: "shop", name: "Storefront", alias: "SHOP", color: "#ec4899", notifications: 1, unreadThreads: 0, lists: [] },
      {
        id: "api",
        name: "Public API",
        alias: "API",
        color: "#84cc16",
        notifications: 0,
        unreadThreads: 2,
        lists: [{ id: "v2", name: "v2", color: "#0ea5e9" }],
      },
    ],
  },
];

const ALL_PROJECTS = ORGANIZATIONS.flatMap((organization) => organization.projects);

// Every page is per project and exists in every project, so switching keeps you on the same page.
const PROJECT_PAGES = [
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "assistants", label: "Assistants", icon: Bot },
  { id: "threads", label: "Threads", icon: BotMessageSquare },
  { id: "artifacts", label: "Artifacts", icon: FileText },
] as const;

const DEVELOPER_PAGES = [
  { id: "pulls", label: "Pull Requests", icon: GitPullRequest },
  { id: "issues", label: "Issues", icon: Github },
] as const;

// Lists that every project has, shown above its own.
const BUILT_IN_LISTS = [
  { id: "list-inbox", label: "Inbox", type: "list" },
  { id: "list-backlog", label: "Backlog", type: "system" },
] as const;

const ORG_PAGES = [
  { id: "org-settings", label: "Organization settings" },
];

// Project pages that sit in the footer.
const FOOTER_PAGES = [
  { id: "notifications", label: "Notifications", icon: Bell },
  { id: "automations", label: "Automations", icon: Zap },
  { id: "settings", label: "Settings", icon: Settings },
] as const;

const HELP_PAGES = [
  { id: "getting-started", label: "Getting started", icon: Compass },
  { id: "shortcuts", label: "Keyboard shortcuts", icon: Keyboard },
] as const;

const PROFILE_GROUPS = [
  {
    label: "Preferences",
    items: [
      { id: "profile-general", label: "General", icon: Settings },
      { id: "profile-appearance", label: "Appearance", icon: Palette },
      { id: "profile-notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    label: "Agent setup",
    items: [
      { id: "profile-agents", label: "Agent preferences", icon: Bot },
      { id: "profile-cli", label: "CLI profiles", icon: Server },
      { id: "profile-environments", label: "Environments", icon: HardDrive },
    ],
  },
  {
    label: "Connections & development",
    items: [
      { id: "profile-accounts", label: "Connected accounts", icon: Github },
      { id: "profile-keys", label: "API keys", icon: Key },
      { id: "profile-developer", label: "Developer", icon: Wrench },
    ],
  },
];

const PROFILE_PAGES = PROFILE_GROUPS.flatMap((group) => group.items);
const FIXED_PAGES = [
  ...PROJECT_PAGES, ...DEVELOPER_PAGES, ...FOOTER_PAGES, ...BUILT_IN_LISTS,
  ...ORG_PAGES, ...HELP_PAGES, ...PROFILE_PAGES,
];

/** One project in the sidebar at a time, picked from the profile menu (OS-1755). */
export function ProjectSidebar({
  assistants,
}: {
  assistants?: (project: Project) => ReactNode;
}) {
  const [projectId, setProjectId] = useState("os");
  const [page, setPage] = useState(assistants ? "assistants" : "inbox");
  const project = ALL_PROJECTS.find((candidate) => candidate.id === projectId)!;
  const organization = ORGANIZATIONS.find((candidate) => candidate.projects.includes(project))!;

  const switchProject = (id: string) => {
    setProjectId(id);
    // A pinned List exists only in its own project; land on the new project's Inbox.
    if (!FIXED_PAGES.some((candidate) => candidate.id === page)) setPage("inbox");
  };

  const isOrgPage = ORG_PAGES.some((candidate) => candidate.id === page);
  const isProfilePage = PROFILE_PAGES.some((candidate) => candidate.id === page);
  const scope = isProfilePage ? "Profile settings" : isOrgPage ? organization.name : project.name;
  const pageLabel =
    [...FIXED_PAGES, ...project.lists.map((list) => ({ id: list.id, label: list.name }))].find(
      (candidate) => candidate.id === page
    )?.label ?? "Inbox";
  const badges: Record<string, number> = {
    notifications: project.notifications,
    threads: project.unreadThreads,
  };
  const renderPage = (item: (typeof PROJECT_PAGES | typeof DEVELOPER_PAGES | typeof FOOTER_PAGES)[number]) => (
    <SidebarMenuItem key={item.id}>
      <SidebarMenuButton className="cursor-pointer" tooltip={item.label} isActive={page === item.id} onClick={() => setPage(item.id)}>
        <item.icon className="size-4" />
        <span>{item.label}</span>
      </SidebarMenuButton>
      <UnreadBadge count={badges[item.id] ?? 0} />
    </SidebarMenuItem>
  );

  return (
    <SidebarProvider defaultOpen={!assistants}>
      <Sidebar collapsible={assistants ? "icon" : "offExamples"} className="border-r">
        <SidebarHeader className="pt-3">
          <SidebarBrand />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              {PROJECT_PAGES.map(renderPage)}
            </SidebarMenu>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>Developer</SidebarGroupLabel>
            <SidebarMenu>{DEVELOPER_PAGES.map(renderPage)}</SidebarMenu>
          </SidebarGroup>
          <SidebarGroup>
            <SidebarGroupLabel>Lists</SidebarGroupLabel>
            <SidebarGroupAction aria-label="Create list" title="Create list" className="top-2.5 cursor-pointer text-muted-foreground">
              <Plus />
            </SidebarGroupAction>
            <SidebarMenu>
              {[
                ...BUILT_IN_LISTS.map((list) => ({ id: list.id, type: list.type, name: list.label, color: null })),
                ...project.lists.map((list) => ({ ...list, type: "list" as const })),
              ].map((list) => (
                <SidebarMenuItem key={list.id}>
                  <SidebarMenuButton className="cursor-pointer" tooltip={list.name} isActive={page === list.id} onClick={() => setPage(list.id)}>
                    <TaskListIdentity list={list} size="compact" />
                  </SidebarMenuButton>
                  <SidebarMenuAction showOnHover aria-label={`Add task to ${list.name}`} title={`Add task to ${list.name}`}>
                    <Plus />
                  </SidebarMenuAction>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <SidebarMenu>
            {FOOTER_PAGES.map(renderPage)}
          </SidebarMenu>
          <ProjectSelector
            organization={organization}
            project={project}
            onSelect={switchProject}
            onNavigate={setPage}
          />
        </SidebarFooter>
      </Sidebar>
      <main className="flex min-w-0 flex-1 flex-col md:peer-data-[state=expanded]:[&_[data-sidebar=trigger]]:hidden">
        {assistants && page === "assistants" ? assistants(project) : (
          <>
            <header className="flex h-12 items-center gap-1.5 border-b px-4 text-sm">
              <SidebarTrigger className="mr-1 cursor-pointer" />
              {!isOrgPage && !isProfilePage && <Hash className="size-4 shrink-0" style={{ color: project.color }} />}
              <span className="truncate text-muted-foreground">{scope}</span>
              <span className="text-muted-foreground">/</span>
              <span className="truncate font-medium">{pageLabel}</span>
            </header>
            <div className="flex-1 p-6">
              <div className="flex h-full items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                {isProfilePage ? pageLabel : `${pageLabel} for ${scope}`}
              </div>
            </div>
          </>
        )}
      </main>
    </SidebarProvider>
  );
}

const RESOURCES = [
  { label: "Documentation", icon: BookOpen, url: externalRoutes.docs },
  { label: "Send feedback", icon: MessageSquare, url: externalRoutes.feedback },
  { label: "What's new", icon: Megaphone, url: externalRoutes.changelog },
];

function ProfileSettingsMenu({ onNavigate }: { onNavigate: (page: string) => void }) {
  const { isMobile } = useSidebar();

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <UserCog />
        Profile settings
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          sideOffset={isMobile ? -240 : 0}
          className="max-h-[calc(100svh-1rem)] w-60 overflow-y-auto rounded-xl"
        >
          {PROFILE_GROUPS.map(({ label, items }, index) => (
            <DropdownMenuGroup key={label} aria-label={label}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>
              {items.map(({ id, label, icon: Icon }) => (
                <DropdownMenuItem key={id} className="cursor-pointer max-md:min-h-11" onSelect={() => onNavigate(id)}>
                  <Icon />
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function HelpMenu({ onNavigate }: { onNavigate: (page: string) => void }) {
  const { isMobile } = useSidebar();

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <CircleHelp />
        Help &amp; resources
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent sideOffset={isMobile ? -240 : 0} className="w-60 rounded-xl">
          {HELP_PAGES.map(({ id, label, icon: Icon }) => (
            <DropdownMenuItem key={id} className="cursor-pointer max-md:min-h-11" onSelect={() => onNavigate(id)}>
              <Icon />
              {label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          {RESOURCES.map(({ label, icon: Icon, url }) => (
            <DropdownMenuItem key={label} asChild className="cursor-pointer max-md:min-h-11">
              <a href={url} target="_blank" rel="noopener noreferrer">
                <Icon />
                {label}
                <ArrowUpRight className="ml-auto size-3.5 text-muted-foreground" />
              </a>
            </DropdownMenuItem>
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  );
}

function UnreadBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <SidebarMenuBadge className="right-2 h-4.5 min-w-4.5 rounded-full bg-destructive px-1 text-[10px] font-medium text-white peer-hover/menu-button:text-white">
      {count}
    </SidebarMenuBadge>
  );
}

function ProjectSelector({
  organization,
  project,
  onSelect,
  onNavigate,
}: {
  organization: Organization;
  project: Project;
  onSelect: (id: string) => void;
  onNavigate: (page: string) => void;
}) {
  const { isMobile } = useSidebar();

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton size="lg" aria-label={`Pavlo Tkhir, ${project.name}`} className="cursor-pointer data-[state=open]:bg-sidebar-accent">
              <ProfileAvatar />
              <span className="grid min-w-0 flex-1 text-left leading-tight">
                <span className="truncate font-medium">Pavlo Tkhir</span>
                <span className="truncate text-xs text-muted-foreground">{project.name}</span>
              </span>
              <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={isMobile ? "top" : "right"}
            align={isMobile ? "start" : "end"}
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-xl"
          >
            <div className="flex items-center gap-2 px-1.5 py-2">
              <ProfileAvatar />
              <span className="grid min-w-0 flex-1 text-sm leading-tight">
                <span className="truncate font-medium">Pavlo Tkhir</span>
                <span className="truncate text-xs text-muted-foreground">pashatps@gmail.com</span>
              </span>
              <DropdownMenuItem
                aria-label="General profile settings"
                className="size-7 cursor-pointer justify-center p-0"
                onSelect={() => onNavigate("profile-general")}
              >
                <Settings className="size-4" />
              </DropdownMenuItem>
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">{organization.name}</DropdownMenuLabel>
            <DropdownMenuItem className="cursor-pointer gap-2" onSelect={() => onNavigate("org-settings")}>
              <Settings className="size-4" />
              Organization settings
            </DropdownMenuItem>
            <DropdownMenuLabel className="text-xs text-muted-foreground">Projects</DropdownMenuLabel>
            <ProjectItems projects={organization.projects} currentId={project.id} onSelect={onSelect} />
            <DropdownMenuItem className="cursor-pointer gap-2">
              <Plus className="size-4" />
              New project
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Organizations</DropdownMenuLabel>
            {/* The current organization's projects are already listed above. */}
            {ORGANIZATIONS.filter((candidate) => candidate.id !== organization.id).map((candidate) => (
              <DropdownMenuSub key={candidate.id}>
                <DropdownMenuSubTrigger className="cursor-pointer gap-2">
                  <InitialsTile color={candidate.color} initials={candidate.name[0]} />
                  <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="min-w-48 rounded-lg">
                  <ProjectItems projects={candidate.projects} currentId={project.id} onSelect={onSelect} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
            <DropdownMenuItem className="cursor-pointer gap-2">
              <Plus className="size-4" />
              New organization
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <ProfileSettingsMenu onNavigate={onNavigate} />
            <HelpMenu onNavigate={onNavigate} />
            <DropdownMenuItem className="cursor-pointer">
              <LogOut />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function ProjectItems({
  projects,
  currentId,
  onSelect,
}: {
  projects: Project[];
  currentId: string;
  onSelect: (id: string) => void;
}) {
  return projects.map((candidate) => (
    <DropdownMenuItem key={candidate.id} className="cursor-pointer gap-2" onSelect={() => onSelect(candidate.id)}>
      <InitialsTile color={candidate.color} initials={candidate.alias.slice(0, 2)} />
      <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
      {candidate.id === currentId && <Check className="size-4" />}
    </DropdownMenuItem>
  ));
}

function ProfileAvatar() {
  return (
    <Avatar className="size-8">
      <AvatarFallback className="bg-teal-600 text-white">P</AvatarFallback>
    </Avatar>
  );
}

function InitialsTile({ color, initials }: { color: string; initials: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-5 shrink-0 items-center justify-center rounded-[5px] font-semibold leading-none text-white"
      style={{ backgroundColor: color, fontSize: initials.length === 1 ? 10 : 9 }}
    >
      <span className="[text-box:trim-both_cap_alphabetic]">{initials}</span>
    </span>
  );
}
