import { v } from "convex/values";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { getAuthenticatedAccess, getOptionalAuthenticatedAccess } from "../lib/access/auth";
import { authorizeProjectAccess, hasAuthorizedProjectPermission, requireAuthorizedProject, type AuthenticatedAccess } from "../lib/access/permissions";
import { ProjectPermission } from "../../lib/authz/permissions";
import { ensure } from "../lib/shared/ensure";
import {
  TRIGGER_CATALOG,
  automationActionValidator,
  automationTriggerValidator,
  type AutomationAction,
  type AutomationTrigger,
} from "../lib/contracts/automations";
import { projectAgentAutomationWorkspaceValidator } from "../lib/contracts/projectAgentAutomation";
import { getUsersByIds } from "../users/lib/usersRepo";
import { listActiveRepositoryLinksForProject } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { errors } from "./errors";
import { MAX_AUTOMATIONS_PER_PROJECT } from "./lib/constants";
import { normalizeAutomationName } from "./lib/naming";
import { requireOwnThreadAction, requireValidRule } from "./lib/lifecycle";
import { findRepositoryCheckout, getCliProfileById } from "../cli/lib/cliProfilesRepo";
import { getRepositoryById } from "../integrations/github/lib/integrationRepositoriesRepo";
import { automationReturnValidator, toAutomation, type AutomationReturn } from "./lib/validators";
import {
  deleteAutomation,
  getAutomationById,
  insertAutomation,
  listAutomationsByProject,
  normalizeAutomationId,
  patchAutomation,
  takeAutomationsByProject,
  type AutomationPatch,
} from "./lib/automationsRepo";
import { deleteAutomationRuns } from "./lib/automationRunsRepo";

// Callables the settings section and `convoy automations` use (docs/specs/automations.md#permissions).

async function toAutomations(ctx: QueryCtx, viewerId: Id<"users">, rows: Doc<"automations">[], canUpdateProject: boolean): Promise<AutomationReturn[]> {
  const users = await getUsersByIds(ctx, [...new Set(rows.map((row) => row.actingUserId))]);
  const people = new Map(
    users.flatMap((user) =>
      user ? [[user._id, { name: user.name ?? user.email ?? "Unknown", ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}) }] as const] : []
    )
  );
  return rows.map((row) =>
    toAutomation(row, { actingUser: people.get(row.actingUserId) ?? { name: "Unknown" }, canManage: canUpdateProject || row.actingUserId === viewerId })
  );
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
 * (docs/specs/automations.md#which-checkout). Labels only: the profile may be another member's.
 */
export const checkouts = query({
  args: { projectId: v.id("projects"), profileId: v.id("cliProfiles"), pathId: v.string(), workspace: v.optional(projectAgentAutomationWorkspaceValidator) },
  returns: v.array(v.object({ repository: v.string(), checkout: v.union(v.string(), v.null()) })),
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
      return [{ repository: name, checkout: findRepositoryCheckout(profile.paths, args, name)?.label ?? null }];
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

/** Saving the Trigger or Actions needs `CLI_THREAD` and the caller's own profile, and makes them the Acting user. */
async function requireRule(
  ctx: MutationCtx,
  principal: AuthenticatedAccess,
  projectId: Id<"projects">,
  trigger: AutomationTrigger,
  actions: AutomationAction[]
): Promise<AutomationAction[]> {
  await requireAuthorizedProject(ctx, principal, projectId, ProjectPermission.CLI_THREAD);
  requireValidRule(trigger, actions);
  return Promise.all(actions.map((action) => requireOwnThreadAction(ctx, action, { userId: principal.userId, projectId })));
}

export const create = mutation({
  args: {
    projectId: v.id("projects"),
    name: v.string(),
    trigger: automationTriggerValidator,
    actions: v.array(automationActionValidator),
    apiKey: v.optional(v.string()),
  },
  returns: v.id("automations"),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    // A prompt left empty takes the Trigger's default (docs/specs/automations.md#cli).
    const prompted = args.actions.map((action) =>
      action.composer.prompt.displayContent.trim() ? action : { ...action, composer: { ...action.composer, prompt: { displayContent: TRIGGER_CATALOG[args.trigger.kind].prompt } } }
    );
    const actions = await requireRule(ctx, principal, args.projectId, args.trigger, prompted);
    const existing = await listAutomationsByProject(ctx, args.projectId);
    ensure(existing.length).lt(MAX_AUTOMATIONS_PER_PROJECT, errors.automationLimitReached(MAX_AUTOMATIONS_PER_PROJECT));
    return insertAutomation(ctx, {
      projectId: args.projectId,
      name: normalizeAutomationName(args.name),
      paused: false,
      actingUserId: principal.userId,
      runAs: "member",
      trigger: args.trigger,
      actions,
    });
  },
});

/** The Automation the caller may manage: its Acting user, or `PROJECT_UPDATE`. */
async function requireManaged(ctx: MutationCtx, principal: AuthenticatedAccess, automationId: Id<"automations">): Promise<Doc<"automations">> {
  const row = await ensure(getAutomationById(ctx, automationId)).notNull(errors.AUTOMATION_NOT_FOUND);
  const access = await requireAuthorizedProject(ctx, principal, row.projectId, ProjectPermission.PROJECT_VIEW, {
    convexErrorMessage: errors.AUTOMATION_NOT_FOUND,
  });
  const manages = row.actingUserId === principal.userId || hasAuthorizedProjectPermission(access, ProjectPermission.PROJECT_UPDATE);
  ensure(manages).isTrue(errors.AUTOMATION_NOT_MANAGER);
  return row;
}

/** Fields left out keep their value. A new Trigger or Actions makes the caller the Acting user. */
export const update = mutation({
  args: {
    automationId: v.id("automations"),
    name: v.optional(v.string()),
    trigger: v.optional(automationTriggerValidator),
    actions: v.optional(v.array(automationActionValidator)),
    apiKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const row = await ensure(getAutomationById(ctx, args.automationId)).notNull(errors.AUTOMATION_NOT_FOUND);
    // Outside the project, an ID that exists reads like one that does not.
    await requireAuthorizedProject(ctx, principal, row.projectId, ProjectPermission.PROJECT_VIEW, { convexErrorMessage: errors.AUTOMATION_NOT_FOUND });
    const patch: AutomationPatch = {};
    if (args.trigger || args.actions) {
      const trigger = args.trigger ?? row.trigger;
      // The stored profile is the Acting user's, so another member passes their own.
      patch.actions = await requireRule(ctx, principal, row.projectId, trigger, args.actions ?? row.actions);
      patch.trigger = trigger;
      patch.actingUserId = principal.userId;
    } else {
      await requireManaged(ctx, principal, row._id);
    }
    if (args.name !== undefined) patch.name = normalizeAutomationName(args.name);
    await patchAutomation(ctx, row._id, patch);
    return null;
  },
});

/** Resume clears the run limit's reason. Pausing keeps the Acting user. */
export const setPaused = mutation({
  args: { automationId: v.id("automations"), paused: v.boolean(), apiKey: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { principal } = await getAuthenticatedAccess(ctx, args.apiKey);
    const row = await requireManaged(ctx, principal, args.automationId);
    await patchAutomation(ctx, row._id, { paused: args.paused, pauseReason: undefined });
    return null;
  },
});

/** A deleted project's Automations and runs, a batch at a time (docs/specs/automations.md#stopping). Threads stay. */
export const removeProject = internalMutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, args) => {
    // 20 Automations of at most 100 runs each stay well inside one mutation's writes.
    const rows = await takeAutomationsByProject(ctx, args.projectId, 20);
    for (const row of rows) {
      await deleteAutomationRuns(ctx, row._id);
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
    await deleteAutomation(ctx, row._id);
    return null;
  },
});
