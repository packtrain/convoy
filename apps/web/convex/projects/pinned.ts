import { v, type Infer } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "../_generated/server";
import { ProjectPermission } from "../../lib/authz/permissions";
import { MAX_PINNED_PROJECTS, movePinnedProject } from "../../lib/projects/pinned-projects";
import { getAuthenticatedUser, getOptionalAuthenticatedUser } from "../lib/access/auth";
import { getAccessibleProjectsById, requireAuthorizedProject } from "../lib/access/permissions";
import { ensure } from "../lib/shared/ensure";
import { join } from "../lib/shared/join";
import { getActiveOrganizationsByIds } from "../organizations/lib/organizationsRepo";
import { getTaskListById } from "../tasks/lib/taskListsRepo";
import { getPreferencesByUser, insertPreferences, updatePreferences } from "../users/lib/userPreferencesRepo";
import { errors } from "./errors";
import { projectNavRowValidator, toDefaultListView } from "./lib/validators";

/** What a tile shows, plus the default view its link opens. */
const pinnedProjectValidator = v.object({
  ...projectNavRowValidator.pick(
    "_id",
    "name",
    "alias",
    "color",
    "defaultViewMode",
    "defaultBoardGroupBy",
    "defaultListGroupBy",
    "defaultBoardRowGroupBy",
    "defaultListView"
  ).fields,
  organizationName: v.string(),
  organizationSlug: v.string(),
});

/** The pinned projects the user can open now, in pin order. */
async function getVisiblePins(ctx: QueryCtx | MutationCtx, userId: Id<"users">, projectIds: Id<"projects">[]) {
  const projects = await getAccessibleProjectsById(ctx, userId, projectIds, ProjectPermission.PROJECT_VIEW);
  const active = projectIds.flatMap((projectId) => {
    const project = projects.get(projectId);
    return project && !project.isArchived ? [project] : [];
  });
  return join(active)
    .on((project) => project.organizationId)
    .with((ids) => getActiveOrganizationsByIds(ctx, ids))
    .select((project, organization) => ({ project, organization }));
}

/** The caller's pinned projects across organizations (docs/specs/project-pins.md). */
export const list = query({
  args: {},
  returns: v.array(pinnedProjectValidator),
  handler: async (ctx) => {
    const user = await getOptionalAuthenticatedUser(ctx);
    if (!user) return [];
    const preferences = await getPreferencesByUser(ctx, user._id);
    const pins = await getVisiblePins(ctx, user._id, preferences?.pinnedProjectIds ?? []);
    return Promise.all(
      pins.map(async ({ project, organization }): Promise<Infer<typeof pinnedProjectValidator>> => ({
        _id: project._id,
        name: project.name,
        alias: project.alias,
        color: project.color,
        defaultViewMode: project.defaultViewMode,
        defaultBoardGroupBy: project.defaultBoardGroupBy,
        defaultListGroupBy: project.defaultListGroupBy,
        defaultBoardRowGroupBy: project.defaultBoardRowGroupBy,
        defaultListView: toDefaultListView(project.defaultListId ? await getTaskListById(ctx, project.defaultListId) : null),
        organizationName: organization.name,
        organizationSlug: organization.slug,
      }))
    );
  },
});

/** Pins a project after the caller's other pins. */
export const pin = mutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, { projectId }) => {
    const user = await getAuthenticatedUser(ctx);
    await requireAuthorizedProject(ctx, user._id, projectId, ProjectPermission.PROJECT_VIEW);
    const preferences = await getPreferencesByUser(ctx, user._id);
    let pinned = preferences?.pinnedProjectIds ?? [];
    if (pinned.includes(projectId)) return null;
    // Pins the user no longer sees, and so can't remove, must not use up the limit.
    if (pinned.length >= MAX_PINNED_PROJECTS) pinned = (await getVisiblePins(ctx, user._id, pinned)).map(({ project }) => project._id);
    ensure(pinned.length).lt(MAX_PINNED_PROJECTS, errors.PINNED_PROJECTS_LIMIT);
    const patch = { pinnedProjectIds: [...pinned, projectId] };
    if (preferences) await updatePreferences(ctx, preferences._id, patch);
    else await insertPreferences(ctx, user._id, patch);
    return null;
  },
});

export const unpin = mutation({
  args: { projectId: v.id("projects") },
  returns: v.null(),
  handler: async (ctx, { projectId }) => {
    const user = await getAuthenticatedUser(ctx);
    const preferences = await getPreferencesByUser(ctx, user._id);
    if (!preferences?.pinnedProjectIds?.includes(projectId)) return null;
    await updatePreferences(ctx, preferences._id, { pinnedProjectIds: preferences.pinnedProjectIds.filter((id) => id !== projectId) });
    return null;
  },
});

/** Moves a pin in front of another, or last. Relative, so pins hidden from the caller keep their place. */
export const move = mutation({
  args: { projectId: v.id("projects"), beforeProjectId: v.union(v.id("projects"), v.null()) },
  returns: v.null(),
  handler: async (ctx, { projectId, beforeProjectId }) => {
    const user = await getAuthenticatedUser(ctx);
    const preferences = await getPreferencesByUser(ctx, user._id);
    if (!preferences?.pinnedProjectIds) return null;
    const pinnedProjectIds = movePinnedProject(preferences.pinnedProjectIds, projectId, beforeProjectId);
    if (pinnedProjectIds !== preferences.pinnedProjectIds) await updatePreferences(ctx, preferences._id, { pinnedProjectIds });
    return null;
  },
});
