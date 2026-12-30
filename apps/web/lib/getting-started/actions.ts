import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import type { ProjectRole } from "@/lib/authz/roles";
import { appRoute, type RouteTarget } from "@/lib/navigation";

/** What is already set up; it decides the machine and GitHub actions. */
export interface ProjectSetup {
  hasMachine: boolean;
  /** `connect` a repository, `link` the user's own account, or null when neither applies. */
  github: "connect" | "link" | null;
}

export type Walkthrough = "sections" | "board" | "repeat";
export type SetupActionId = "invite" | "machine" | "github" | "agent" | "automation" | Walkthrough;

export interface SetupAction {
  id: SetupActionId;
  title: string;
  description: string;
  target: RouteTarget | "environments" | Walkthrough;
}

export interface SetupGroup {
  title: "Set up" | "Delegate" | "Organize";
  actions: SetupAction[];
}

type GithubStatus = { configured: boolean; canManage: boolean; connections: { status: string }[] } | null;

export function resolveGithubSetup(status: GithubStatus, accountStatus: string | undefined): ProjectSetup["github"] {
  if (!status?.configured) return null;
  if (!status.connections.some((connection) => connection.status === "active")) return status.canManage ? "connect" : null;
  return accountStatus === "active" ? null : "link";
}

/** The popup's groups, without the actions this role can't do (docs/specs/getting-started.md#actions). */
export function buildSetupGroups({
  organizationSlug,
  projectAlias,
  role,
  setup,
}: {
  organizationSlug: string;
  projectAlias: string;
  role: ProjectRole | null;
  setup: ProjectSetup;
}): SetupGroup[] {
  const can = (permission: ProjectPermission) => hasProjectPermission(role, permission);
  const github = appRoute.projectGithubIntegration(organizationSlug, projectAlias);

  const setUp: (SetupAction | false)[] = [
    can(ProjectPermission.PROJECT_MEMBERS_ADD) && {
      id: "invite",
      title: "Invite teammates",
      description: "Share tasks and review work together.",
      target: appRoute.projectSettings(organizationSlug, projectAlias, "members"),
    },
    can(ProjectPermission.CLI_THREAD) &&
      (setup.hasMachine
        ? { id: "machine", title: "Add another machine", description: "Keep agents running when your laptop sleeps.", target: "environments" }
        : {
            id: "machine",
            title: "Connect your machine",
            description: "Run a coding agent in your local repository.",
            target: appRoute.projectThreads(organizationSlug, projectAlias),
          }),
    setup.github === "connect" && {
      id: "github",
      title: "Connect GitHub",
      description: "Link a repository to this workspace.",
      target: github,
    },
    setup.github === "link" && {
      id: "github",
      title: "Link your GitHub account",
      description: "Comment on and review pull requests as yourself.",
      target: github,
    },
  ];
  const delegate: (SetupAction | false)[] = [
    can(ProjectPermission.AGENTS_MANAGE) && {
      id: "agent",
      title: "Workspace agents",
      description: "Set up a code reviewer or bug investigator for the whole team.",
      target: appRoute.projectSettings(organizationSlug, projectAlias, "agents"),
    },
    can(ProjectPermission.CLI_THREAD) && {
      id: "automation",
      title: "Automations",
      description: "Start a thread when a pull request, issue, or task changes.",
      target: appRoute.projectSettings(organizationSlug, projectAlias, "automations"),
    },
  ];
  const organize: (SetupAction | false)[] = [
    can(ProjectPermission.LIST_MANAGE) && {
      id: "sections",
      title: "Task sections",
      description: "Group related tasks in your list.",
      target: "sections",
    },
    {
      id: "board",
      title: "Board view",
      description: "Group tasks into columns and rows.",
      target: "board",
    },
    can(ProjectPermission.TASK_UPDATE) && {
      id: "repeat",
      title: "Recurring tasks",
      description: "Schedule a task and run an agent each time.",
      target: "repeat",
    },
  ];

  const groups: { title: SetupGroup["title"]; actions: (SetupAction | false)[] }[] = [
    { title: "Set up", actions: setUp },
    { title: "Delegate", actions: delegate },
    { title: "Organize", actions: organize },
  ];
  return groups
    .map(({ title, actions }) => ({ title, actions: actions.filter((action) => action !== false) }))
    .filter((group) => group.actions.length > 0);
}
