import { NEW_THREAD_QUERY_PARAM } from "../threads/constants";
import { routeTarget, type RouteTarget } from "./target";

export const DOCS_BASE_URL = "https://docs.convoy.build";

export const externalRoutes = {
  docs: DOCS_BASE_URL,
  feedback: "https://github.com/packtrain/convoy/issues/new/choose",
  changelog: "https://convoy.build/changelog",
  docsCliSetupAndConnect: `${DOCS_BASE_URL}/docs/cli/setup-and-connect`,
  docsTeamEnvironmentsServerSettings: `${DOCS_BASE_URL}/docs/cli/team-environments#server-settings`,
  docsChecks: `${DOCS_BASE_URL}/docs/using/checks`,
} as const;

export interface ProjectThreadAgentContextParams {
  profileId?: string | null;
  pathId?: string | null;
}

export interface ProjectThreadPreselectionParams
  extends ProjectThreadAgentContextParams {
  openComposer?: boolean;
  task?: string | null;
  attachedTask?: string | null;
  /** `owner/name#number`: the new-thread composer starts with this PR attached (OS-2193). */
  attachedPr?: string | null;
  /** `owner/name#number`: the new-thread composer starts with this Issue attached (docs/specs/github-issues.md#attached-issues). */
  attachedIssue?: string | null;
  /** Opens the worktree page for the path instead of the composer: its Changes (OS-2036) or History (OS-2534) tab. */
  view?: WorktreeView | null;
  /** History tab: the open commit's full hash. */
  commit?: string | null;
  /** Multi-repo folder (`pathId`): the repo entry the page shows. */
  repo?: string | null;
}

export type WorktreeView = "changes" | "history";

export interface WorktreeChangesTarget {
  profileId: string;
  pathId: string;
  view: WorktreeView;
  commit: string | null;
  repo: string | null;
}

/** `?view=changes|history&profileId&pathId[&repo][&commit]` on the threads page (OS-2036); null for every other search. */
export function parseWorktreeChangesTarget(search: string): WorktreeChangesTarget | null {
  const query = new URLSearchParams(search);
  const profileId = query.get("profileId");
  const pathId = query.get("pathId");
  const view = query.get("view");
  if ((view !== "changes" && view !== "history") || !profileId || !pathId) {
    return null;
  }
  return { profileId, pathId, view, commit: view === "history" ? query.get("commit") : null, repo: query.get("repo") };
}

const THREAD_SIDEBAR_VIEW_KINDS = ["shared", "background"] as const;
export type ThreadSidebarView = (typeof THREAD_SIDEBAR_VIEW_KINDS)[number];

/** `?sidebar=shared|background` opens that thread list view (docs/specs/cli-thread-list.md); null otherwise. */
export function parseThreadSidebarView(search: string): ThreadSidebarView | null {
  const view = new URLSearchParams(search).get("sidebar");
  return THREAD_SIDEBAR_VIEW_KINDS.find((known) => known === view) ?? null;
}

/** `?new=1`, or an agent preselection that is not the changes view: on mobile both open the composer full-screen. */
export function isNewThreadComposerTarget(search: string): boolean {
  const query = new URLSearchParams(search);
  return query.has(NEW_THREAD_QUERY_PARAM) || (query.has("profileId") && !parseWorktreeChangesTarget(search));
}

export const ORGANIZATION_SETTINGS_SECTIONS = [
  "general",
  "members",
  "projects",
  "prompts",
  "agents",
  "skills",
  "environments",
  "connections",
  "gateways",
] as const;

export type OrganizationSettingsSection =
  (typeof ORGANIZATION_SETTINGS_SECTIONS)[number];

export const ORGANIZATION_SETTINGS_SECTION_LABELS = {
  general: "General",
  members: "Members",
  projects: "Workspaces",
  prompts: "Prompts",
  agents: "Agents",
  skills: "Skills",
  environments: "Environments",
  connections: "Connections",
  gateways: "Gateway accounts",
} satisfies Record<OrganizationSettingsSection, string>;

/** Shown under the page title by the settings shell. */
export const ORGANIZATION_SETTINGS_SECTION_DESCRIPTIONS = {
  general: "Basic organization information and settings.",
  members: "Manage who has access to this organization.",
  projects: "Create and manage the workspaces in this organization.",
  prompts: "Reusable slash-command prompts available in every workspace.",
  agents: "Agent templates you can copy into any workspace in this organization.",
  skills: "Skill templates to install into workspaces. Agents only see installed skills.",
  environments: "Machines the organization owns, where the team's agents run when laptops are offline.",
  connections: "Every workspace’s connections, read-only. Workspace admins manage them in workspace settings.",
  gateways: "Accounts that workspaces can connect services through.",
} satisfies Record<OrganizationSettingsSection, string>;

const ORGANIZATION_SETTINGS_SECTION_SET = new Set<string>(
  ORGANIZATION_SETTINGS_SECTIONS
);

export function isOrganizationSettingsSection(
  value: string | undefined
): value is OrganizationSettingsSection {
  return value !== undefined && ORGANIZATION_SETTINGS_SECTION_SET.has(value);
}

// Canonical list of project settings section slugs. The catalog (icons, labels, dev-mode gating)
// lives in the project settings config, but the slug list and route guard live here so routing
// has no dependency on component modules. Gated sections are still valid routes; availability is
// client-side (see resolveAvailableSectionId).
export const PROJECT_SETTINGS_SECTIONS = [
  "general",
  "members",
  "agents",
  "prompts",
  "skills",
  "workflows",
  "lists",
  "labels",
  "checks",
  "worktrees",
  "environments",
  "customization",
  "templates",
  "recurring",
  "automations",
  "pull-requests",
  "integrations",
  "connectors",
  "import-export",
  "usage",
  "danger",
] as const;

export type ProjectSettingsSection = (typeof PROJECT_SETTINGS_SECTIONS)[number];

const PROJECT_SETTINGS_SECTION_SET = new Set<string>(PROJECT_SETTINGS_SECTIONS);

export function isProjectSettingsSection(
  value: string | undefined
): value is ProjectSettingsSection {
  return value !== undefined && PROJECT_SETTINGS_SECTION_SET.has(value);
}

/** The PR reader's tabs; the first is the default and stays out of the URL. */
export const PULL_REQUEST_TABS = ["overview", "guide", "commits", "diff"] as const;

export type PullRequestTab = (typeof PULL_REQUEST_TABS)[number];

function withQuery(
  pathname: string,
  params: Record<string, string | null | undefined>
): RouteTarget {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      query.set(key, value);
    }
  }
  return routeTarget(pathname, { query });
}

function projectTaskPage(organizationSlug: string, projectAlias: string, taskRef: string, artifactId?: string | null) {
  return withQuery(`/o/${organizationSlug}/${projectAlias}/tasks/${taskRef}`, { artifact: artifactId });
}

export const appRoute = {
  cliLogin: (challenge: string, desktop = false) => withQuery("/cli-login", { challenge, desktop: desktop ? "1" : undefined }),
  home: () => routeTarget("/"),
  organizations: () => routeTarget("/o/"),
  organization: (organizationSlug: string) => routeTarget(`/o/${organizationSlug}/`),
  organizationSettings: (
    organizationSlug: string,
    section: OrganizationSettingsSection
  ) => routeTarget(`/o/${organizationSlug}/settings/${section}`),
  /** `account` is a gateway account's ID, or `new` (docs/specs/connectors.md#gateway-accounts). */
  organizationGateways: (organizationSlug: string, account?: string) =>
    withQuery(`/o/${organizationSlug}/settings/gateways`, { account }),
  organizationPrompts: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/prompts`),
  organizationPromptNew: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/prompts/new`),
  organizationPromptDetail: (organizationSlug: string, slashCommandId: string) =>
    routeTarget(`/o/${organizationSlug}/settings/prompts/${slashCommandId}`),
  organizationProjects: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/projects`),
  organizationProjectDetail: (organizationSlug: string, projectId: string) =>
    routeTarget(`/o/${organizationSlug}/settings/projects/${projectId}`),
  organizationAgents: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/agents`),
  organizationAgentNew: (organizationSlug: string, starter?: string) =>
    withQuery(`/o/${organizationSlug}/settings/agents/new`, { starter }),
  organizationAgentDetail: (organizationSlug: string, agentId: string) =>
    routeTarget(`/o/${organizationSlug}/settings/agents/${agentId}`),
  organizationSkills: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/skills`),
  organizationSkillNew: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/settings/skills/new`),
  organizationSkillDetail: (organizationSlug: string, skillId: string) =>
    routeTarget(`/o/${organizationSlug}/settings/skills/${skillId}`),
  watchTower: (organizationSlug: string) =>
    routeTarget(`/o/${organizationSlug}/watch-tower`),
  project: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}`),
  /** The List with the task's side panel open; direct links use `task` instead. */
  projectTaskPanel: (organizationSlug: string, projectAlias: string, taskRef: string) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}`, { task: taskRef }),
  /** The task page for a `<project alias>-<number>` ref, for direct links; the alias comes from the ref (docs/specs/task-page.md). */
  task: (organizationSlug: string, taskRef: string, artifactId?: string | null) =>
    projectTaskPage(organizationSlug, taskRef.slice(0, taskRef.lastIndexOf("-")), taskRef, artifactId),
  projectTaskPage,
  projectBoard: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/kanban`),
  projectSettings: (
    organizationSlug: string,
    projectAlias: string,
    section: ProjectSettingsSection
  ) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/${section}`),
  projectAgentNew: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/agents/new`),
  projectAgentDetail: (
    organizationSlug: string,
    projectAlias: string,
    projectAgentId: string
  ) =>
    routeTarget(
      `/o/${organizationSlug}/${projectAlias}/settings/agents/${projectAgentId}`
    ),
  projectPromptNew: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/prompts/new`),
  projectPromptDetail: (organizationSlug: string, projectAlias: string, slashCommandId: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/prompts/${slashCommandId}`),
  projectSkillNew: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/skills/new`),
  projectSkillDetail: (organizationSlug: string, projectAlias: string, skillId: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/skills/${skillId}`),
  projectAutomationNew: (organizationSlug: string, projectAlias: string, template?: string) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/settings/automations/new`, { template }),
  /** Opens at the top, where its tabs are. */
  projectAutomationDetail: (organizationSlug: string, projectAlias: string, automationId: string, tab?: "runs") => ({
    ...withQuery(`/o/${organizationSlug}/${projectAlias}/settings/automations/${automationId}`, { tab }),
    scroll: true,
  }),
  projectWorkflowNew: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/workflows/new`),
  projectWorkflowDetail: (organizationSlug: string, projectAlias: string, workflowId: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/settings/workflows/${workflowId}`),
  /** `setup` reopens a sign-in after its return: GitHub's, or `service`'s (docs/specs/connectors.md#composio). `access` is `write` to start with write access picked. */
  projectConnections: (
    organizationSlug: string,
    projectAlias: string,
    params: { connection?: string; tab?: string; q?: string; setup?: string; state?: string; service?: string; gateway?: string; access?: string } = {}
  ) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/settings/integrations`, params),
  /** One change an agent asked for, for a person to decide on (docs/specs/connectors.md#approvals). */
  connectorApproval: (organizationSlug: string, projectAlias: string, approvalId: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/approvals/${approvalId}`),
  /** The GitHub page under Integrations; `setupId` reopens an in-progress connection (docs/specs/github-integration.md). */
  projectGithubIntegration: (organizationSlug: string, projectAlias: string, setupId?: string) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/settings/integrations/github`, { setup: setupId }),
  projectPullRequests: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/pull-requests`),
  /** The project's GitHub issues; `page` is how many list pages are shown (docs/specs/github-issues.md#page). */
  projectIssues: (organizationSlug: string, projectAlias: string, page?: number) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/issues`, { page: page && page > 1 ? String(page) : undefined }),
  /** The issue reader; `repository` is its ID or `owner/name`, and `page` the list's, for its way back. */
  projectIssue: (organizationSlug: string, projectAlias: string, repository: string, number: number, page?: number) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/issues`, { repo: repository, issue: String(number), page: page && page > 1 ? String(page) : undefined }),
  /** `repository` is its ID or `owner/name`; `tab` reopens a reader tab (docs/specs/github-integration.md). */
  projectPullRequest: (
    organizationSlug: string,
    projectAlias: string,
    repository: string,
    number: number,
    tab?: PullRequestTab
  ) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/pull-requests`, {
      repo: repository,
      pr: String(number),
      tab: tab === "overview" ? undefined : tab,
    }),
  projectUsage: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/usage`),
  projectWatchTower: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/watch-tower`),
  projectThreads: (organizationSlug: string, projectAlias: string) =>
    routeTarget(`/o/${organizationSlug}/${projectAlias}/threads`),
  projectThreadsView: (organizationSlug: string, projectAlias: string, view: ThreadSidebarView) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/threads`, { sidebar: view }),
  projectThreadsWithPreselection: (
    organizationSlug: string,
    projectAlias: string,
    params: ProjectThreadPreselectionParams
  ) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/threads`, {
      [NEW_THREAD_QUERY_PARAM]: params.openComposer ? "1" : undefined,
      profileId: params.profileId,
      pathId: params.pathId,
      repo: params.repo,
      task: params.task,
      attachedTask: params.attachedTask,
      attachedPr: params.attachedPr,
      attachedIssue: params.attachedIssue,
      view: params.view,
      commit: params.commit,
    }),
  projectThreadDetail: (
    organizationSlug: string,
    projectAlias: string,
    threadId: string
  ) => routeTarget(`/o/${organizationSlug}/${projectAlias}/threads/${threadId}`),
  /** The Artifacts page, at its root or in a folder (docs/specs/project-artifacts.md#artifacts-page). */
  projectArtifacts: (organizationSlug: string, projectAlias: string, folderId?: string | null) =>
    withQuery(`/o/${organizationSlug}/${projectAlias}/artifacts`, { folder: folderId }),
  /** `commentId` opens the comments rail on that comment's thread. */
  projectArtifact: (
    organizationSlug: string,
    projectAlias: string,
    artifactId: string,
    commentId?: string | null
  ) => withQuery(`/o/${organizationSlug}/${projectAlias}/artifacts/${artifactId}`, { comment: commentId }),
  /** A project file's stable public link; it redirects to the stored blob (docs/specs/project-files.md). */
  projectFile: (fileId: string) => routeTarget(`/files/${fileId}`),
  authSignIn: (redirectUrl?: string | null) =>
    withQuery("/auth/sign-in", { redirect_url: redirectUrl }),
  authSignUp: (redirectUrl?: string | null) =>
    withQuery("/auth/sign-up", { redirect_url: redirectUrl }),
  authVerifyEmail: () => routeTarget("/auth/verify-email"),
  authForgotPassword: (redirectUrl?: string | null) =>
    withQuery("/auth/forgot-password", { redirect_url: redirectUrl }),
  authResetPassword: () => routeTarget("/auth/reset-password"),
  authInvite: (token: string) => routeTarget(`/auth/invite/${token}`),
  /** A new owner's first-run setup (docs/specs/onboarding.md). */
  onboarding: () => routeTarget("/onboarding"),
  playgroundOnboarding: () => routeTarget("/playground/onboarding"),
  playground: () => routeTarget("/playground"),
  playgroundDemo: (slug: string) => routeTarget(`/playground/${slug}`),
} as const;
