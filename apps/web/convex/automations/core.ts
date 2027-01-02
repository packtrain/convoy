import { compareValues, v, type Infer, type Value } from "convex/values";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { EMPTY_PAGE } from "../lib/shared/pagination";
import { updateProject } from "../projects/lib/projectsRepo";
import { clearAutomationRequests } from "../integrations/lib/connectorAutomationRequestsRepo";
import { clearAutomationTools, listAutomationTools } from "../integrations/lib/connectorAutomationToolsRepo";
import { listNewestPullRequests } from "../integrations/github/lib/integrationPullRequestsRepo";
import { listNewestIssues } from "../integrations/github/lib/integrationIssuesRepo";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess, hasAuthorizedProjectPermission, hasProjectAccess, requireAuthorizedProject, type AuthenticatedAccess } from "../lib/access/permissions";
import { attributionTokenArgs } from "../lib/access/threadContext";
import { ProjectPermission } from "../../lib/authz/permissions";
import { ensure } from "../lib/shared/ensure";
import { canApprovePrecheck } from "../lib/prechecks";
import { DEFAULT_PRECHECK_SECONDS, validPrecheckTimeout } from "../../lib/threads/prechecks";
import {
  DEFAULT_RUNS_PER_HOUR,
  MAX_RUNS_PER_HOUR,
  TRIGGER_CATALOG,
  sentActionValidator,
  automationChange,
  automationRunAsValidator,
  automationTriggerValidator,
  canBeAllowed,
  usesIntegrations,
  type AutomationAction,
  type SentAction,
  type AutomationRunAs,
  type AutomationTrigger,
} from "../lib/contracts/automations";
import { eventVariables, unknownVariables as findUnknownVariables, type EventVariable } from "../lib/contracts/eventVariables";
import type { VariableSource } from "../lib/contracts/integrations";
import { chosenTool, eventOperation } from "../lib/contracts/integrations";
import { projectAgentAutomationWorkspaceValidator } from "../lib/contracts/projectAgentAutomation";
import { getUsersByIds } from "../users/lib/usersRepo";
import { listActiveRepositoryLinksForProject } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { errors } from "./errors";
import { ACTIVE_LISTS_READ, MAX_AUTOMATIONS_PER_PROJECT } from "./lib/constants";
import { normalizeAutomationName } from "./lib/naming";
import {
  changedBy,
  mentions,
  namedVariables,
  readsOf,
  textsOf,
  findListUse,
  findProjectSpace,
  isMemberComposer,
  listActiveListKeys,
  requireOwnThreadAction,
  requestProjectSpaceFor,
  requireProjectRun,
  requireStoredSize,
  requireTaskAction,
  requireValidRule,
  swapDefaultPrompts,
} from "./lib/lifecycle";
import { findRepositoryCheckout, getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getRepositoryById } from "../integrations/github/lib/integrationRepositoriesRepo";
import { listActiveTaskLists } from "../tasks/lib/taskListsRepo";
import { listLabelsByProject } from "../tasks/lib/taskLabelsRepo";
import { createPersistedTaskListKey } from "../lib/contracts/taskListKeys";
import { BACKLOG_SYSTEM_LIST } from "../../lib/task-lists/system-lists";
import {
  automationReturnValidator,
  automationRunReturnValidator,
  conditionOptionsValidator,
  connectedRepositoryValidator,
  taskConditionOptionsValidator,
  toAutomation,
  toAutomationRun,
  type AutomationReturn,
} from "./lib/validators";
import {
  deleteAutomation,
  getAutomationById,
  insertAutomation,
  listAutomationsByProject,
  normalizeAutomationId,
  patchAutomation,
  pauseByHand,
  takeAutomationsByProject,
  type AutomationInsert,
  type AutomationPatch,
} from "./lib/automationsRepo";
import { deleteAutomationRuns, paginateAutomationRuns } from "./lib/automationRunsRepo";

// Callables the settings section and `convoy automations` use (docs/specs/automations.md#permissions).

async function toAutomations(ctx: QueryCtx, viewerId: Id<"users">, rows: Doc<"automations">[], canUpdateProject: boolean): Promise<AutomationReturn[]> {
  const users = await getUsersByIds(ctx, [...new Set(rows.map((row) => row.actingUserId))]);
  const activeLists = rows.length > 0 ? await listActiveListKeys(ctx, rows[0].projectId) : new Set<string>();
  const people = new Map(
    users.flatMap((user) =>
      user ? [[user._id, { name: user.name ?? user.email ?? "Unknown", ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}) }] as const] : []
    )
  );
  const onEvents = rows.filter((row) => row.trigger.source).map(({ _id }) => _id);
  const blocks = new Map(onEvents.length > 0 ? (await ctx.runQuery(internal.integrations.events.blocked, { automationIds: onEvents })).map(({ automationId, ...why }) => [automationId, why]) : []);
  return Promise.all(rows.map(async (row) =>
    toAutomation(row, {
      startBlock: blocks.get(row._id)?.block,
      eventError: blocks.get(row._id)?.error,
      // Whatever was on the list may be gone by now, and then there is nothing to confirm.
      toolsPaused: row.tools?.paused !== undefined && (await listAutomationTools(ctx, row._id)).length > 0,
      actingUser: people.get(row.actingUserId) ?? { name: "Unknown" },
      // A project run is a project admin's to change (docs/specs/automations.md#run-as-project).
      canManage: canUpdateProject || (row.runAs === "member" && row.actingUserId === viewerId),
      goneList: findListUse(row, (listKey) => !activeLists.has(listKey)),
    })
  ));
}

/** The project's Automations, oldest first. Empty without `PROJECT_VIEW`. */
export const list = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.array(automationReturnValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth) return [];
    const access = await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW);
    if (!access) return [];
    const rows = await listAutomationsByProject(ctx, args.projectId);
    return toAutomations(ctx, auth.user._id, rows, hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE));
  },
});

/**
 * What the composer's `@` menu shows of each Automation. Kept subscribed in every open tab, so it leaves out what a run
 * writes: unlike `list`, its answer changes only when an Automation does (docs/specs/cli-composer-file-mentions.md#reads).
 */
export const listNames = query({
  args: { projectId: v.id("projects") },
  returns: v.array(v.object({ _id: v.id("automations"), name: v.string(), paused: v.boolean(), triggerKind: automationTriggerValidator.fields.kind, createdAt: v.number() })),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx);
    const access = auth && (await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW));
    if (!access) return [];
    const rows = await listAutomationsByProject(ctx, args.projectId);
    return rows.map((row) => ({ _id: row._id, name: row.name, paused: row.paused, triggerKind: row.trigger.kind, createdAt: row._creationTime }));
  },
});

const usedByValidator = v.object({ id: v.id("automations"), name: v.string() });

/** The Automations that use a List, by how, for the archive and delete dialogs to name and link. Null without `PROJECT_VIEW`. */
export const listUsingList = query({
  args: { projectId: v.id("projects"), listKey: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(v.null(), v.object({ projectAlias: v.string(), createTask: v.array(usedByValidator), condition: v.array(usedByValidator) })),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const access = auth && (await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW));
    if (!access) return null;
    const used = { projectAlias: access.project.alias, createTask: [] as Array<Infer<typeof usedByValidator>>, condition: [] as Array<Infer<typeof usedByValidator>> };
    const wanted = args.listKey.toLowerCase();
    for (const row of await listAutomationsByProject(ctx, args.projectId)) {
      const use = findListUse(row, (listKey) => listKey === wanted);
      if (use) (use === "create_task" ? used.createTask : used.condition).push({ id: row._id, name: row.name });
    }
    return used;
  },
});

/** One Automation, or null when it is gone or the caller cannot view its project. */
export const get = query({
  args: { automationId: v.string(), apiKey: v.optional(v.string()) },
  returns: v.union(automationReturnValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const automationId = normalizeAutomationId(ctx, args.automationId);
    if (!auth || !automationId) return null;
    const row = await getAutomationById(ctx, automationId);
    if (!row) return null;
    const access = await authorizeProjectAccess(ctx, auth.principal, row.projectId, ProjectPermission.PROJECT_VIEW);
    if (!access) return null;
    const [automation] = await toAutomations(ctx, auth.user._id, [row], hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE));
    return automation;
  },
});

/** Whether the project has a Connected repository, which pull request Triggers need. False without `PROJECT_VIEW`. */
export const hasConnectedRepository = query({
  args: { projectId: v.id("projects") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx);
    if (!auth) return false;
    const access = await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW);
    return access !== null && (await listActiveRepositoryLinksForProject(ctx, args.projectId)).length > 0;
  },
});

/**
 * Each Connected repository and the checkout on the profile its pull requests run in, null for none
 * (docs/specs/automations.md#which-checkout). Only the owner sees absolute paths.
 */
export const checkouts = query({
  args: { projectId: v.id("projects"), profileId: v.id("cliProfiles"), pathId: v.string(), workspace: v.optional(projectAgentAutomationWorkspaceValidator) },
  returns: v.array(v.object({ repository: v.string(), checkout: v.union(v.string(), v.null()), path: v.optional(v.string()) })),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW))) return [];
    const profile = await getCliProfileById(ctx, args.profileId);
    if (!profile || profile.isDeleted || profile.projectId !== args.projectId) return [];
    const links = await listActiveRepositoryLinksForProject(ctx, args.projectId);
    const repositories = await Promise.all(links.map((link) => getRepositoryById(ctx, link.repositoryId)));
    return repositories.flatMap((repository) => {
      if (!repository) return [];
      const name = `${repository.owner}/${repository.name}`;
      const checkout = findRepositoryCheckout(profile.paths, args, name);
      return [{ repository: name, checkout: checkout?.label ?? null, path: profile.userId === auth.principal.userId ? checkout?.path : undefined }];
    });
  },
});

/** The name a message badge shows; null once the Automation is deleted. */
export const getName = query({
  args: { automationId: v.id("automations") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx);
    if (!auth) return null;
    const row = await getAutomationById(ctx, args.automationId);
    if (!row) return null;
    const access = await authorizeProjectAccess(ctx, auth.principal, row.projectId, ProjectPermission.PROJECT_VIEW);
    return access ? row.name : null;
  },
});

/** The Automation's runs, newest first, a page at a time. Empty without `PROJECT_VIEW`. */
export const runs = query({
  args: { automationId: v.string(), paginationOpts: paginationOptsValidator, apiKey: v.optional(v.string()) },
  returns: paginationResultValidator(automationRunReturnValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const automationId = normalizeAutomationId(ctx, args.automationId);
    const row = auth && automationId ? await getAutomationById(ctx, automationId) : null;
    const access = auth && row ? await authorizeProjectAccess(ctx, auth.principal, row.projectId, ProjectPermission.PROJECT_VIEW) : null;
    if (!auth || !row || !access) return EMPTY_PAGE;
    // A setup error may name the machine's folders, so only those who may retry read it (docs/specs/automations.md#run-as-project).
    const readsSetupError = hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE);
    const page = await paginateAutomationRuns(ctx, row._id, args.paginationOpts);
    // Each run names the member it ran as, who may no longer be the Acting user.
    const ids = [...new Set(page.page.flatMap((run) => (run.actingUserId ? [run.actingUserId] : [])))];
    const names = new Map((await getUsersByIds(ctx, ids)).flatMap((user) => (user ? [[user._id, user.name ?? user.email ?? "Unknown"] as const] : [])));
    return { ...page, page: page.page.map((run) => toAutomationRun(run, auth.user._id, run.actingUserId ? names.get(run.actingUserId) : undefined, readsSetupError)) };
  },
});

/** The project's Runs per hour, for each Automation on its own; null without `PROJECT_VIEW`. */
export const runLimit = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.union(v.object({ runsPerHour: v.number(), canChange: v.boolean() }), v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const access = auth && (await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW));
    if (!access) return null;
    return {
      runsPerHour: access.project.automations?.runsPerHour ?? DEFAULT_RUNS_PER_HOUR,
      canChange: hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE),
    };
  },
});

export const setRunLimit = mutation({
  args: { projectId: v.id("projects"), runsPerHour: v.number(), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.PROJECT_UPDATE);
    ensure(Number.isInteger(args.runsPerHour) && args.runsPerHour >= 1 && args.runsPerHour <= MAX_RUNS_PER_HOUR).isTrue(errors.RUNS_PER_HOUR_INVALID);
    await updateProject(ctx, args.projectId, { automations: { runsPerHour: args.runsPerHour } });
    return null;
  },
});

/** Repositories whose recent pull requests offer condition values: each stored row carries its whole description. */
const OPTION_REPOSITORIES = 5;
const OPTION_PULL_REQUESTS = 20;

/** The project's Connected repositories, for naming a repository condition and resolving `owner/name`. Empty without `PROJECT_VIEW`. */
export const repositories = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.array(connectedRepositoryValidator),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW))) return [];
    return (await listConnectedRepositories(ctx, args.projectId)).map((repository) => ({ id: repository._id, name: `${repository.owner}/${repository.name}` }));
  },
});

async function listConnectedRepositories(ctx: QueryCtx | MutationCtx, projectId: Id<"projects">) {
  const links = await listActiveRepositoryLinksForProject(ctx, projectId);
  return (await Promise.all(links.map((link) => getRepositoryById(ctx, link.repositoryId)))).flatMap((row) => (row ? [row] : []));
}

/**
 * The values the condition pickers offer (docs/specs/automations.md#conditions). Read once when the form opens, not
 * subscribed: a sync rewrites pull request rows often. Null without `PROJECT_VIEW`.
 */
// ponytail: values come from the 20 newest stored PRs of the first 5 repositories; the picker takes typed values for the rest.
export const conditionOptions = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.union(conditionOptionsValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW))) return null;
    // The links carry the repository ids, so no repository row is read here.
    const links = (await listActiveRepositoryLinksForProject(ctx, args.projectId)).slice(0, OPTION_REPOSITORIES);
    const pullRequests = (await Promise.all(links.map((link) => listNewestPullRequests(ctx, link.repositoryId, OPTION_PULL_REQUESTS)))).flat();
    const distinct = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b));
    return {
      targetBranches: distinct(pullRequests.map((pullRequest) => pullRequest.baseRef)),
      labels: distinct(pullRequests.flatMap((pullRequest) => pullRequest.labels)),
      authors: distinct(pullRequests.map((pullRequest) => pullRequest.author)),
    };
  },
});

/** As `conditionOptions`, for the issue Triggers: the labels and authors of the 20 newest stored issues of the first 5 repositories. */
export const issueConditionOptions = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.union(conditionOptionsValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW))) return null;
    const links = (await listActiveRepositoryLinksForProject(ctx, args.projectId)).slice(0, OPTION_REPOSITORIES);
    const issues = (await Promise.all(links.map((link) => listNewestIssues(ctx, link.repositoryId, OPTION_PULL_REQUESTS)))).flat();
    const distinct = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b));
    return { targetBranches: [], labels: distinct(issues.flatMap((issue) => issue.labels.map((label) => label.name))), authors: distinct(issues.map((issue) => issue.author)) };
  },
});

/**
 * The values the task conditions' pickers offer, and what `--where list=` and `task-label=` resolve with: the project's
 * active Lists, Backlog, and its labels. Read once, as `conditionOptions` is. Null without `PROJECT_VIEW`.
 */
export const taskConditionOptions = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.union(taskConditionOptionsValidator, v.null()),
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW))) return null;
    // The row warning's read, so a List past the cap a restore leaves still picks (docs/specs/automations.md#create-a-task).
    const lists = await listActiveTaskLists(ctx, args.projectId, ACTIVE_LISTS_READ);
    const labels = await listLabelsByProject(ctx, args.projectId);
    return {
      lists: [
        ...lists.map((list) => ({ key: createPersistedTaskListKey(list._id), ref: list.ref, name: list.name, color: list.color })),
        { key: BACKLOG_SYSTEM_LIST.listKey, ref: BACKLOG_SYSTEM_LIST.ref, name: BACKLOG_SYSTEM_LIST.name },
      ],
      labels: labels.map((label) => ({ id: label._id, name: label.name, color: label.color })),
    };
  },
});

/** What a Trigger's event has to put into a text, in the menu's order (docs/specs/automations.md#variables). Empty without `PROJECT_VIEW`. */
export const variables = query({
  args: { projectId: v.id("projects"), kind: automationTriggerValidator.fields.kind, source: v.optional(v.object({ connectionId: v.id("connectorConnections"), event: v.string() })), apiKey: v.optional(v.string()) },
  returns: v.array(v.object({ name: v.string(), label: v.string() })),
  handler: async (ctx, { projectId, kind, source, apiKey }): Promise<Pick<EventVariable, "name" | "label">[]> => {
    const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
    if (!auth || !(await authorizeProjectAccess(ctx, auth.principal, projectId, ProjectPermission.PROJECT_VIEW))) return [];
    const event: VariableSource | null = source ? await ctx.runQuery(internal.integrations.events.fieldsOfEvent, { projectId, ...source }) : null;
    return eventVariables(kind, event ?? undefined).filter(({ repeats }) => !repeats).map(({ name, label }) => ({ name, label }));
  },
});

/** The names in an Automation's texts that its Trigger doesn't have, so the agent reads them as empty. Empty without `PROJECT_VIEW`. */
export const unknownVariables = query({
  args: { automationId: v.string(), apiKey: v.optional(v.string()) },
  returns: v.array(v.string()),
  handler: async (ctx, { automationId, apiKey }): Promise<string[]> => {
    const auth = await getOptionalAuthenticatedAccess(ctx, apiKey);
    const id = normalizeAutomationId(ctx, automationId);
    const automation = id && (await getAutomationById(ctx, id));
    if (!auth || !automation || !(await authorizeProjectAccess(ctx, auth.principal, automation.projectId, ProjectPermission.PROJECT_VIEW))) return [];
    const names = await namedVariables(ctx, automation.projectId, automation.actions);
    const { kind, source } = automation.trigger;
    if (names.length === 0) return [];
    const event: VariableSource | undefined = source ? ((await ctx.runQuery(internal.integrations.events.fieldsOfEvent, { projectId: automation.projectId, connectionId: source.connectionId, event: source.event })) ?? { ...source, fields: [] }) : undefined;
    return findUnknownVariables(names, eventVariables(kind, event), event);
  },
});

/** The Actions to store, from what a client sent and what was there before. */
function toStoredActions(sent: SentAction[], before: AutomationAction[] = []): AutomationAction[] {
  const kept = before.find((action) => action.kind === "create_task");
  return sent.map((action) => {
    if (action.kind !== "create_task") return action;
    const { title = kept?.title, description = kept?.description, ...task } = action;
    return { ...task, ...(title != null ? { title } : {}), ...(description != null ? { description } : {}) };
  });
}

/** A thread prompt left empty takes the Trigger's default (docs/specs/automations.md#cli). */
function withDefaultPrompts(actions: AutomationAction[], kind: AutomationTrigger["kind"]): AutomationAction[] {
  return actions.map((action) =>
    action.kind !== "start_thread" || action.composer.prompt.displayContent.trim()
      ? action
      : { ...action, composer: { ...action.composer, prompt: { displayContent: TRIGGER_CATALOG[kind].prompt } } }
  );
}

/**
 * Saving the Trigger or Actions needs `CLI_THREAD` and the caller's own profile, and makes them the Acting user. A project
 * run needs `PROJECT_UPDATE` instead of a profile (docs/specs/automations.md#run-as-project).
 */
async function requireRule(
  ctx: MutationCtx,
  principal: AuthenticatedAccess,
  projectId: Id<"projects">,
  trigger: AutomationTrigger,
  actions: AutomationAction[],
  runAs: AutomationRunAs,
  before?: AutomationTrigger
): Promise<{ trigger: AutomationTrigger; actions: AutomationAction[] }> {
  await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.CLI_THREAD);
  const event = trigger.kind === "connection.event" && trigger.source ? await ctx.runQuery(internal.integrations.events.resolve, { projectId, source: trigger.source, before: before?.source }) : undefined;
  // What was saved for the same event still counts when the catalog loses the field.
  const isSame = event && before?.source?.connectionId === event.source.connectionId && eventOperation(before.source) === eventOperation(event.source);
  const validTrigger = requireValidRule(event ? { ...trigger, source: event.source } : trigger, actions, event && { fields: event.fields, kept: isSame ? before!.conditions : [] });
  if (runAs === "project") return { trigger: validTrigger, actions: await requireProjectRun(ctx, principal, projectId, actions) };
  // Create a task runs as the saver too, so it needs their `TASK_CREATE`.
  if (actions.some((action) => action.kind === "create_task")) await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.TASK_CREATE);
  const checked = async (action: AutomationAction): Promise<AutomationAction> => {
    if (action.kind !== "create_task") return requireOwnThreadAction(ctx, action, { userId: principal.userId, projectId });
    await requireTaskAction(ctx, action, projectId);
    return action;
  };
  return { trigger: validTrigger, actions: await Promise.all(actions.map(checked)) };
}

async function precheckTargets(ctx: MutationCtx, rule: AutomationInsert, args: { authorizePrecheck?: string[]; apiKey?: string }, previous?: Doc<"automations">): Promise<AutomationInsert["precheckTargets"]> {
  const action = rule.actions.find((candidate) => candidate.kind === "start_thread");
  if (!action || (action.checkScript === undefined && action.skipReason === undefined && action.checkTimeoutSeconds === undefined)) return undefined;
  ensure(validPrecheckTimeout(action.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS)).isTrue(errors.AUTOMATION_INVALID_PRECHECK);
  const script = action.checkScript ?? "";
  const valid = !!script.trim() && !script.includes("\0") && new TextEncoder().encode(script).byteLength <= 16 * 1024;
  ensure(valid && (action.skipReason?.length ?? 0) <= 500).isTrue(errors.AUTOMATION_INVALID_PRECHECK);
  const old = previous?.actions.find((candidate) => candidate.kind === "start_thread");
  const { composer } = action;
  // Neither a task nor a connection's event names a repository, so the script runs in the stored path.
  const runsInStoredPath = (trigger: AutomationTrigger) => ["task", "connection_event"].includes(TRIGGER_CATALOG[trigger.kind].about);
  const task = runsInStoredPath(rule.trigger);
  const profile = await ensure(getCliProfileById(ctx, composer.profileId)).notNull(errors.AUTOMATION_PROFILE_NOT_OWNED);
  const targets: NonNullable<AutomationInsert["precheckTargets"]> = task
    ? profile.paths.filter((entry) => entry.id === composer.pathId).map(({ id, path }) => ({ id, path }))
    : (await listConnectedRepositories(ctx, rule.projectId)).flatMap((repo) => {
        const repository = `${repo.owner}/${repo.name}`;
        const entry = findRepositoryCheckout(profile.paths, composer, repository);
        return entry ? [{ id: entry.id, path: entry.path, repository }] : [];
      });
  if (args.authorizePrecheck) {
    const reviewed = new Set(args.authorizePrecheck);
    ensure(await canApprovePrecheck(ctx, args.apiKey) && reviewed.size === targets.length && targets.every(({ path, repository }) =>
      reviewed.has(repository ? `${repository}=${path}` : path))).isTrue(errors.AUTOMATION_AUTHORIZE_PRECHECK);
    return targets;
  }
  const unchanged =
    previous?.actingUserId === rule.actingUserId &&
    old?.checkScript === script &&
    (old.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS) === (action.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS) &&
    old.composer.profileId === composer.profileId &&
    old.composer.pathId === composer.pathId &&
    (old.composer.workspace ?? "local") === (composer.workspace ?? "local") &&
    task === runsInStoredPath(previous.trigger) &&
    targets.every((target) => previous.precheckTargets?.some((saved) => saved.id === target.id && saved.path === target.path && saved.repository === target.repository));
  ensure(unchanged).isTrue(errors.AUTOMATION_AUTHORIZE_PRECHECK);
  return targets;
}

export const create = mutation({
  args: {
    projectId: v.id("projects"),
    name: v.string(),
    trigger: automationTriggerValidator,
    actions: v.array(sentActionValidator),
    runAs: v.optional(automationRunAsValidator),
    authorizePrecheck: v.optional(v.array(v.string())),
    /** What its threads use without asking. Only a project admin in the browser can pass it. */
    tools: v.optional(v.array(chosenTool)),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.id("automations"),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const runAs = args.runAs ?? "member";
    const { trigger, actions } = await requireRule(ctx, principal, args.projectId, args.trigger, withDefaultPrompts(toStoredActions(args.actions), args.trigger.kind), runAs);
    const existing = await listAutomationsByProject(ctx, args.projectId);
    ensure(existing.length).lt(MAX_AUTOMATIONS_PER_PROJECT, errors.automationLimitReached(MAX_AUTOMATIONS_PER_PROJECT));
    const automation: AutomationInsert = {
      projectId: args.projectId,
      name: normalizeAutomationName(args.name),
      paused: false,
      actingUserId: principal.userId,
      runAs,
      trigger,
      actions,
    };
    automation.precheckTargets = await precheckTargets(ctx, automation, args);
    requireStoredSize(automation);
    const automationId = await insertAutomation(ctx, automation);
    // Nothing is there yet that the admin could have missed.
    if (args.tools) await ctx.runMutation(internal.integrations.automationTools.save, { automationId, tools: args.tools, review: "0", apiKey: args.apiKey });
    if (trigger.source) await ctx.runMutation(internal.integrations.automationTools.startOn, { automationId, created: true, apiKey: args.apiKey, attributionToken: args.attributionToken });
    return automationId;
  },
});

/** What an Automation does, and as whom. Its name and whether it's paused don't belong to that. Without the keys that have no value. */
const ruleOf = ({ trigger, actions, runAs, actingUserId, precheckTargets }: AutomationInsert): Value =>
  JSON.parse(JSON.stringify([trigger, actions, runAs, actingUserId, precheckTargets ?? null]));

/** The Automation the caller may manage: its Acting user, or `PROJECT_UPDATE`. A project run needs `PROJECT_UPDATE`. */
async function requireManaged(ctx: MutationCtx, principal: AuthenticatedAccess, automationId: Id<"automations">): Promise<Doc<"automations">> {
  const row = await ensure(getAutomationById(ctx, automationId)).notNull(errors.AUTOMATION_NOT_FOUND);
  const access = await requireAuthorizedProject(ctx, principal, row.projectId, ProjectPermission.PROJECT_VIEW, {
    convexErrorMessage: errors.AUTOMATION_NOT_FOUND,
  });
  const admin = hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE);
  if (row.runAs === "project") ensure(admin).isTrue(errors.AUTOMATION_PROJECT_RUN_ADMIN);
  ensure(admin || row.actingUserId === principal.userId).isTrue(errors.AUTOMATION_NOT_MANAGER);
  return row;
}

/** Fields left out keep their value. A new Trigger or Actions makes the caller the Acting user. */
export const update = mutation({
  args: {
    automationId: v.id("automations"),
    name: v.optional(v.string()),
    trigger: v.optional(automationTriggerValidator),
    actions: v.optional(v.array(sentActionValidator)),
    runAs: v.optional(automationRunAsValidator),
    authorizePrecheck: v.optional(v.array(v.string())),
    /** As for `create`. */
    tools: v.optional(v.array(chosenTool)),
    /** What the admin saw. Saving allows the tools, and the event it starts on, only for that. */
    review: v.optional(v.string()),
    apiKey: v.optional(v.string()),
    ...attributionTokenArgs,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const row = await ensure(getAutomationById(ctx, args.automationId)).notNull(errors.AUTOMATION_NOT_FOUND);
    // Outside the project, an ID that exists reads like one that does not.
    const access = await requireAuthorizedProject(ctx, principal, row.projectId, ProjectPermission.PROJECT_VIEW, { convexErrorMessage: errors.AUTOMATION_NOT_FOUND });
    // Any change to a project run, a switch back to Me included, is a project admin's.
    if (row.runAs === "project") ensure(hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE)).isTrue(errors.AUTOMATION_PROJECT_RUN_ADMIN);
    const runAs = args.runAs ?? row.runAs;
    const patch: AutomationPatch = { revision: (row.revision ?? 0) + 1, ...(runAs !== row.runAs ? { runAs } : {}) };
    if (args.trigger || args.actions || runAs !== row.runAs) {
      // The stored profile is the Acting user's, so another member passes their own.
      const trigger = args.trigger ?? row.trigger;
      // A thread added to a rule that had none starts as a new one does; an existing thread's prompt cannot be cleared.
      const sent = args.actions && toStoredActions(args.actions, row.actions);
      const added = row.actions.some((action) => action.kind === "start_thread") ? sent : sent && withDefaultPrompts(sent, trigger.kind);
      const actions = swapDefaultPrompts(added ?? row.actions, row.trigger.kind, trigger.kind);
      const rule = await requireRule(ctx, principal, row.projectId, trigger, actions, runAs, row.trigger);
      patch.actions = rule.actions;
      patch.trigger = rule.trigger;
      patch.actingUserId = principal.userId;
      patch.precheckTargets = await precheckTargets(ctx, { ...row, ...patch }, args, row);
      // A new Acting user, profile, path, workspace, agent, List, or kind of Trigger can fix what an `unavailable` skip
      // found gone; a prompt or condition cannot.
      const target = (actions: AutomationAction[]) =>
        actions
          .map((action) =>
            action.kind === "create_task"
              ? action.listKey
              : !isMemberComposer(action.composer)
                ? "project"
                : [action.composer.profileId, action.composer.pathId, action.composer.workspace ?? "local", (action.kind === "start_thread" && action.projectAgentId) || ""].join(" ")
          )
          .join();
      const retargeted =
        row.actingUserId !== principal.userId ||
        target(row.actions) !== target(rule.actions) ||
        TRIGGER_CATALOG[row.trigger.kind].about !== TRIGGER_CATALOG[rule.trigger.kind].about;
      if (row.lastRun?.reason === "unavailable" && retargeted) patch.lastRun = undefined;
      const next = { ...row, ...patch };
      if (compareValues(ruleOf(row), ruleOf(next)) !== 0) {
        const isAdmin = hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE);
        Object.assign(patch, isAdmin ? { ruleNumber: (row.ruleNumber ?? 0) + 1 } : changedBy(row, { by: principal.userId, kind: "automation" }));
      }
      if (!canBeAllowed(next)) patch.tools = undefined;
    } else {
      await requireManaged(ctx, principal, row._id);
    }
    if (args.name !== undefined) patch.name = normalizeAutomationName(args.name);
    requireStoredSize({ ...row, ...patch });
    await patchAutomation(ctx, row._id, patch);
    if (args.tools) await ctx.runMutation(internal.integrations.automationTools.save, { automationId: row._id, tools: args.tools, review: args.review, rule: row.ruleNumber ?? 0, apiKey: args.apiKey });
    if ((patch.trigger || args.tools) && (patch.trigger?.source || row.trigger.source)) await ctx.runMutation(internal.integrations.automationTools.startOn, {
      automationId: row._id, apiKey: args.apiKey, attributionToken: args.attributionToken,
      // `save` compared it already, and changed the list since.
      ...(!args.tools && { seen: { review: args.review, rule: row.ruleNumber ?? 0 } }),
    });
    // Any save tries again what failed at Composio.
    else if (row.trigger.source) await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId: row.projectId });
    // Only now, so a page that didn't show what is on the list can't end it.
    if (!canBeAllowed({ ...row, ...patch })) {
      await clearAutomationTools(ctx, row._id);
      await clearAutomationRequests(ctx, row._id);
    }
    return null;
  },
});

/**
 * Someone edited a Project agent, a saved prompt or a skill. An automation whose threads read it counts as changed, unless a project admin did it
 * (docs/specs/connectors.md#when-the-automation-changes). `names`: what a text can call it, before and after the edit.
 */
export const noteEdit = internalMutation({
  args: { projectId: v.id("projects"), by: v.id("users"), id: v.union(v.id("projectAgents"), v.id("slashCommands"), v.id("skills")), change: automationChange, names: v.optional(v.array(v.string())) },
  returns: v.null(),
  handler: async (ctx, { projectId, by, id, change, names = [] }) => {
    if (await hasProjectAccess(ctx, by, projectId, ProjectPermission.PROJECT_UPDATE)) return null;
    const loaded = new Map<string, Promise<string | undefined>>();
    let stops = false;
    for (const row of await listAutomationsByProject(ctx, projectId)) {
      if (!usesIntegrations(row)) continue;
      const texts = names.length > 0 ? (await Promise.all(row.actions.map((action) => textsOf(ctx, projectId, action, loaded)))).flat() : [];
      const name = names.find((item) => texts.some((text) => mentions(text, item)));
      if (name === undefined && !row.actions.some((action) => readsOf(action).includes(id))) continue;
      await patchAutomation(ctx, row._id, changedBy(row, { ...change, name: name ?? change.name, by }));
      stops ||= row.trigger.source !== undefined;
    }
    if (stops) await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId });
    return null;
  },
});

/** An admin's one click that lets a changed automation use its tools again, for the `review` they saw. It takes no API key. */
export const confirmTools = mutation({
  args: { automationId: v.id("automations"), review: v.string() },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => ctx.runMutation(internal.integrations.automationTools.save, args),
});

/** The integrations' side saved the list for what the automation does now, its rule `from`. Threads that started from an earlier rule don't get it. */
export const openTools = internalMutation({
  args: { automationId: v.id("automations"), from: v.union(v.number(), v.null()) },
  returns: v.null(),
  handler: async (ctx, { automationId, from }) => {
    await patchAutomation(ctx, automationId, { tools: from === null ? undefined : { from } });
    const row = await getAutomationById(ctx, automationId);
    if (row?.trigger.source) await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId: row.projectId });
    return null;
  },
});

/** Resume clears the run limit's reason and starts a new hour, so it reacts to the next event. Pausing keeps the Acting user. */
export const setPaused = mutation({
  args: { automationId: v.id("automations"), paused: v.boolean(), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const row = await requireManaged(ctx, principal, args.automationId);
    // A repeated Resume or Pause changes nothing: only a paused Automation's resume starts a new hour.
    const patch = args.paused ? pauseByHand(row) : row.paused ? { paused: false, revision: (row.revision ?? 0) + 1, pauseReason: undefined, runWindow: undefined } : null;
    if (patch) await patchAutomation(ctx, row._id, patch);
    if (row.trigger.source) await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId: row.projectId });
    return null;
  },
});

/** A deleted project's Automations and runs, a batch at a time (docs/specs/automations.md#stopping). Threads stay. */
export const removeProject = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    // 20 Automations of at most 200 runs each (100 kept, 100 queued) stay well inside one mutation's writes.
    const rows = await takeAutomationsByProject(ctx, args.projectId, 20);
    for (const row of rows) {
      await deleteAutomationRuns(ctx, row._id);
      await clearAutomationTools(ctx, row._id);
      await clearAutomationRequests(ctx, row._id);
      await deleteAutomation(ctx, row._id);
    }
    if (rows.length === 20) await ctx.scheduler.runAfter(0, internal.automations.core.removeProject, args);
    return null;
  },
});

/** Removes the Automation and its runs. Threads it started stay. */
export const remove = mutation({
  args: { automationId: v.id("automations"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const row = await requireManaged(ctx, principal, args.automationId);
    await deleteAutomationRuns(ctx, row._id);
    await clearAutomationTools(ctx, row._id);
    await clearAutomationRequests(ctx, row._id);
    await deleteAutomation(ctx, row._id);
    if (row.trigger.source) await ctx.scheduler.runAfter(0, internal.integrations.events.sync, { projectId: row.projectId });
    return null;
  },
});

const projectWorkspaceValidator = v.union(
  v.null(),
  v.object({
    environmentName: v.string(),
    state: v.union(v.literal("ready"), v.literal("setting_up"), v.literal("waiting"), v.literal("failed")),
    error: v.optional(v.string()),
  })
);

/** The project's Space that project runs use, for the Run as section and `convoy automations workspace`. Null before one is asked for. */
export const projectWorkspace = query({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: projectWorkspaceValidator,
  handler: async (ctx, args) => {
    const auth = await getOptionalAuthenticatedAccess(ctx, args.apiKey);
    const access = auth && (await authorizeProjectAccess(ctx, auth.principal, args.projectId, ProjectPermission.PROJECT_VIEW));
    if (!access) return null;
    const space = await findProjectSpace(ctx, access.project);
    if (space.state === "none") return null;
    // The machine's setup report may name its folders: admins only, as in Workspaces.
    const admin = hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE);
    return { environmentName: space.environment.name, state: space.state, ...(admin && space.state === "failed" && space.error ? { error: space.error } : {}) };
  },
});

/** Sets the project's failed or removed Space up again. A project admin's, as every project run change is. */
export const retryProjectWorkspace = mutation({
  args: { projectId: v.id("projects"), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const { project } = await requireAuthorizedProject(ctx, principal, args.projectId, ProjectPermission.PROJECT_UPDATE, { convexErrorMessage: errors.AUTOMATION_PROJECT_RUN_ADMIN });
    const space = await findProjectSpace(ctx, project);
    if (space.state !== "failed" && space.state !== "none") return null;
    await requestProjectSpaceFor(ctx, project);
    return null;
  },
});
