import {
  AlertTriangle,
  Bot,
  Coins,
  Download,
  FileText,
  FolderGit2,
  GitPullRequest,
  HardDrive,
  List,
  ListChecks,
  Plug,
  Repeat,
  Settings,
  Sliders,
  Sparkles,
  Tag,
  Users,
  Workflow,
  Zap,
  type LucideIcon,
} from "lucide-react";
import {
  getAvailableDevSettingItemId,
  isDevSettingItemAvailable,
  type DevSettingControlledItem,
} from "@/lib/dev-mode/selection";
import type { DevSettingsSnapshot } from "@/lib/dev-mode/use-dev-mode";
import type { ProjectSettingsSection } from "@/lib/navigation";
import {
  hasOrgPermission,
  hasProjectPermission,
  OrgPermission,
  ProjectPermission,
} from "@/lib/authz/permissions";
import type { OrgRole, ProjectRole } from "@/lib/authz/roles";
import { APP_ENVIRONMENT } from "@/lib/environment/config";

// SectionId is the routed project settings section union. It is kept in sync
// with the route-layer ProjectSettingsSection via the assignment below.
export type SectionId = ProjectSettingsSection;

export type CustomizationTabId =
  | "statuses"
  | "task-types"
  | "columns"
  | "filters";

export interface SettingsSectionConfig
  extends DevSettingControlledItem<SectionId> {
  icon: LucideIcon;
  label: string;
  /** Shown under the page title by the settings shell. */
  description?: string;
  destructive?: boolean;
}

export interface CustomizationTabConfig
  extends DevSettingControlledItem<CustomizationTabId> {
  label: string;
}

const PROJECT_SETTINGS_PRIMARY_SECTION_CONFIG: readonly SettingsSectionConfig[] = [
  { id: "general", icon: Settings, label: "General", description: "Basic project information and settings." },
  { id: "members", icon: Users, label: "Members", description: "Manage who has access to this project." },
  {
    id: "agents",
    icon: Bot,
    label: "Agents",
    description: "Manage project-local agents that can later be assigned to tasks.",
  },
  {
    id: "prompts",
    icon: FileText,
    label: "Prompts",
    description: "Reusable prompts you insert in chat with a slash command.",
  },
  {
    id: "skills",
    icon: Sparkles,
    label: "Skills",
    description: "Instruction bundles that agents in this project load on demand.",
  },
  {
    id: "workflows",
    icon: Workflow,
    label: "Workflows",
    description: "Orchestrate multi-step agent runs across stages and lanes.",
  },
  {
    id: "lists",
    icon: List,
    label: "Lists",
    description:
      "Lists group project work into separate backlogs, milestones, or workflows so teams can organize tasks by context.",
  },
  {
    id: "labels",
    icon: Tag,
    label: "Labels",
    description:
      "Each task can have one label. Label order defines the Board column order when grouping by label.",
  },
  {
    id: "checks",
    icon: ListChecks,
    label: "Checks",
    description: "Checks are claims agents prove with evidence. A checklist groups them and can be a task type's default.",
  },
  {
    id: "worktrees",
    icon: FolderGit2,
    label: "Worktrees",
    description: "Setup scripts that run in every worktree a CLI creates for a repo.",
  },
  {
    id: "environments",
    icon: HardDrive,
    label: "Environments",
    description: "Team environments the organization allows here. Connect one, and members with thread access see it in the composer; each gets a private workspace on it the first time they use it.",
    devSettingId: "teamEnvironments",
  },
  {
    id: "customization",
    icon: Sliders,
    label: "Customization",
    description: "Customize statuses, task types, columns, and filters.",
  },
  {
    id: "templates",
    icon: FileText,
    label: "Templates",
    description: "Create reusable task templates with predefined subtasks.",
    devSettingId: "extraProjectSettings",
  },
  {
    id: "recurring",
    icon: Repeat,
    label: "Recurring tasks",
    description: "Create tasks that repeat on a schedule.",
    devSettingId: "extraProjectSettings",
  },
  {
    id: "automations",
    icon: Zap,
    label: "Automations",
    description: "Rules that start a thread, create a task, or write a PR Guide when a pull request, issue, task, or check changes.",
  },
  {
    id: "pull-requests",
    icon: GitPullRequest,
    label: "Pull requests",
    description: "How Convoy checks pull requests and writes their Guides.",
  },
  {
    id: "connectors",
    icon: Plug,
    label: "Connections",
    description: "Choose which sites to view in Convoy and which accounts agents can read.",
  },
  {
    id: "integrations",
    icon: Plug,
    label: "Integrations",
    description: "Connect the tools your project works with.",
  },
  {
    id: "import-export",
    icon: Download,
    label: "Import & export",
    description: "Import tasks from other tools or export your data.",
    devSettingId: "extraProjectSettings",
  },
  {
    id: "usage",
    icon: Coins,
    label: "Usage",
    description: "Agent token spend recorded from CLI threads.",
  },
];

const PROJECT_SETTINGS_DANGER_SECTION_CONFIG = {
  id: "danger",
  icon: AlertTriangle,
  label: "Danger zone",
  description: "Actions that cannot be undone.",
  destructive: true,
} satisfies SettingsSectionConfig;

export const PROJECT_SETTINGS_SECTION_CONFIG: readonly SettingsSectionConfig[] = [
  ...PROJECT_SETTINGS_PRIMARY_SECTION_CONFIG,
  PROJECT_SETTINGS_DANGER_SECTION_CONFIG,
];

export const PROJECT_SETTINGS_SECTION_LABELS = Object.fromEntries(
  PROJECT_SETTINGS_SECTION_CONFIG.map((section) => [section.id, section.label])
) as Record<SectionId, string>;

/** Element after the Usage description; the dashboard portals its cost details (i) into it. */
export const PROJECT_USAGE_INFO_SLOT_ID = "project-usage-info-slot";

export const PROJECT_SETTINGS_SECTION_DESCRIPTIONS = Object.fromEntries(
  PROJECT_SETTINGS_SECTION_CONFIG.map((section) => [section.id, section.description])
) as Record<SectionId, string | undefined>;

export const PROJECT_SETTINGS_NAV_ITEM_CONFIG: readonly SettingsSectionConfig[] =
  PROJECT_SETTINGS_SECTION_CONFIG.filter((section) => section.id !== "connectors");

export const PROJECT_SETTINGS_CUSTOMIZATION_TAB_CONFIG: readonly CustomizationTabConfig[] =
  [
    { id: "statuses", label: "Statuses" },
    { id: "task-types", label: "Task types" },
    { id: "columns", label: "Columns" },
    {
      id: "filters",
      label: "Filters",
      devSettingId: "extraProjectSettings",
    },
  ];

export function isCustomizationTabId(
  value: string
): value is CustomizationTabId {
  return PROJECT_SETTINGS_CUSTOMIZATION_TAB_CONFIG.some(
    (tab) => tab.id === value
  );
}

export function isSectionAvailable(
  section: SettingsSectionConfig,
  devSettings: DevSettingsSnapshot
): boolean {
  return isDevSettingItemAvailable(section, devSettings);
}

// Sections with nothing to read without these are hidden and their routes
// blocked (docs/specs/read-only-viewer-ux.md#settings-sidebar-and-mobile-chrome-slice-6-os-1546).
const SECTION_PERMISSIONS: Partial<Record<SectionId, ProjectPermission>> = {
  connectors: ProjectPermission.PROJECT_UPDATE,
  agents: ProjectPermission.AGENTS_MANAGE,
  prompts: ProjectPermission.SLASH_COMMANDS_MANAGE,
  skills: ProjectPermission.SKILLS_MANAGE,
  workflows: ProjectPermission.TASK_UPDATE,
  lists: ProjectPermission.LIST_MANAGE,
  worktrees: ProjectPermission.CLI_THREAD,
  environments: ProjectPermission.ENVIRONMENTS_MANAGE,
};

/** False while either role loads, so a gated section never flashes in. */
export function isSectionPermitted(
  id: SectionId,
  projectRole: ProjectRole | null | undefined,
  orgRole: OrgRole | null | undefined
): boolean {
  // Delete is an org permission, Archive a project one (docs/specs/project-archive.md).
  if (id === "connectors" && APP_ENVIRONMENT !== "dev") return false;
  if (id === "danger") {
    return (
      hasOrgPermission(orgRole, OrgPermission.PROJECT_DELETE) ||
      hasProjectPermission(projectRole, ProjectPermission.PROJECT_ARCHIVE)
    );
  }
  const permission = SECTION_PERMISSIONS[id];
  return !permission || hasProjectPermission(projectRole, permission);
}

export function resolveAvailableSectionId(
  requestedId: SectionId,
  devSettings: DevSettingsSnapshot
): SectionId {
  return getAvailableDevSettingItemId(
    PROJECT_SETTINGS_SECTION_CONFIG,
    requestedId,
    devSettings,
    "general"
  );
}

export function isCustomizationTabAvailable(
  tab: CustomizationTabConfig,
  devSettings: DevSettingsSnapshot
): boolean {
  return isDevSettingItemAvailable(tab, devSettings);
}

export function resolveAvailableCustomizationTabId(
  requestedId: CustomizationTabId,
  devSettings: DevSettingsSnapshot
): CustomizationTabId {
  return getAvailableDevSettingItemId(
    PROJECT_SETTINGS_CUSTOMIZATION_TAB_CONFIG,
    requestedId,
    devSettings,
    "statuses"
  );
}
