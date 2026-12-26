import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { internalMutation } from "../../_generated/server";
import { getActiveProjectById, pageAutoArchiveProjects } from "../../projects/lib/projectsRepo";
import { AUTO_ARCHIVE_PROJECT_PAGE_SIZE, DAY_MS } from "../lib/constants";
import { archiveDueTasks } from "../lib/lifecycle";
import { autoArchivePositionValidator } from "../lib/validators";

/** The daily run: one `archiveDue` per project with the setting on (docs/specs/task-auto-archive.md#the-daily-run). */
export const sweep = internalMutation({
  args: { cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const page = await pageAutoArchiveProjects(ctx, { numItems: AUTO_ARCHIVE_PROJECT_PAGE_SIZE, cursor: args.cursor ?? null });
    for (const project of page.page) {
      await ctx.scheduler.runAfter(0, internal.tasks.autoArchive.core.archiveDue, { projectId: project._id });
    }
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.tasks.autoArchive.core.sweep, { cursor: page.continueCursor });
    return null;
  },
});

/** One batch of a project's due tasks, then the next. Archived tasks leave the index range, so a doubled run finds none. */
export const archiveDue = internalMutation({
  // `after`: the last tree too large for one transaction; the run goes on behind it.
  args: { projectId: v.id("projects"), after: v.optional(autoArchivePositionValidator) },
  returns: v.null(),
  handler: async (ctx, { projectId, after }) => {
    // Read again for each batch, so a changed setting applies to the rest of the run.
    const project = await getActiveProjectById(ctx, projectId);
    if (!project || project.isArchived || project.autoArchiveDays === undefined) return null;
    const cutoff = Date.now() - project.autoArchiveDays * DAY_MS;
    const { hasMore, oversized } = await archiveDueTasks(ctx, { projectId, cutoff, after });
    if (oversized) console.error(`[auto-archive] task ${oversized._id} in project ${projectId} has too many subtasks to archive in one transaction; skipped`);
    if (hasMore) {
      await ctx.scheduler.runAfter(0, internal.tasks.autoArchive.core.archiveDue, {
        projectId,
        after: oversized ? { autoArchiveFrom: oversized.autoArchiveFrom!, creationTime: oversized._creationTime } : after,
      });
    }
    return null;
  },
});
