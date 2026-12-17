import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import type { EventHandler } from "../lib/eventRegistry";
import { automationTriggerValidator, type AutomationTriggerKind } from "../lib/contracts/automations";
import { getPullRequestById } from "../integrations/github/lib/integrationPullRequestsRepo";
import { getRepositoryLinkById, paginateActiveRepositoryLinksForRepository } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { hasActiveAutomationForTrigger, listActiveAutomationsForTrigger } from "./lib/automationsRepo";
import { conditionsPass, taskFields } from "./lib/lifecycle";
import { statusValidator } from "../lib/contracts/validators";
import { getActiveTaskById } from "../tasks/lib/tasksRepo";
import { getThreadById } from "../cli/threads/lib/cliThreadsRepo";

// How an event reaches an Automation (docs/specs/automations.md#how-an-event-reaches-an-automation).

/** The bus handler: one fan-out job per event, so a sync batch never nears the scheduler's per-mutation limit. */
export const automationsHandler: EventHandler<AutomationTriggerKind> = {
  name: "automations",
  async handle(ctx, event) {
    if (event.subject.kind === "pull_request") {
      await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { triggerKind: event.type, pullRequestId: event.subject.id, eventId: event.eventId });
      return;
    }
    // Most projects have no task Automation: one read spares the job, and a bulk change's schedules.
    if (!event.projectId || !(await hasActiveAutomationForTrigger(ctx, event.projectId, event.type))) return;
    // The thread whose write it was carries the rounds (docs/specs/automations.md#the-round-limit).
    const causedByThreadId = event.attribution?.kind === "thread" ? event.attribution.threadId : undefined;
    const statuses = event.type === "task.status_changed" ? event.payload : {};
    await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOutTask, {
      triggerKind: event.type,
      eventId: event.eventId,
      projectId: event.projectId,
      taskId: event.subject.id,
      ...statuses,
      ...(causedByThreadId ? { causedByThreadId } : {}),
    });
  },
};

/**
 * A task event: loads the task once and schedules a run only for the Automations whose conditions pass. The rounds are
 * read once, when one does. Each run checks again, since the task can change in between.
 */
export const fanOutTask = internalMutation({
  args: {
    triggerKind: automationTriggerValidator.fields.kind,
    eventId: v.id("events"),
    projectId: v.id("projects"),
    taskId: v.id("tasks"),
    oldStatus: v.optional(statusValidator),
    newStatus: v.optional(statusValidator),
    causedByThreadId: v.optional(v.id("cliThreads")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { projectId, taskId, oldStatus, newStatus, causedByThreadId, triggerKind, eventId } = args;
    const task = await getActiveTaskById(ctx, taskId);
    if (!task || task.isArchived || task.projectId !== projectId) return null;
    const automations = await listActiveAutomationsForTrigger(ctx, projectId, triggerKind);
    const fields = taskFields(task, { oldStatus, newStatus }, automations.map((automation) => automation.trigger.conditions));
    const matched = automations.filter((automation) => conditionsPass(automation.trigger.conditions, fields));
    if (matched.length === 0) return null;
    const rounds = causedByThreadId ? (await getThreadById(ctx, causedByThreadId))?.automationRounds : undefined;
    const subject = { kind: "task" as const, id: taskId, ...(oldStatus ? { oldStatus } : {}), ...(newStatus ? { newStatus } : {}), ...(rounds ? { rounds } : {}) };
    for (const automation of matched) {
      await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: automation._id, eventId, triggerKind, subject });
    }
    return null;
  },
});

const LINKS_PER_PAGE = 100;

/**
 * Without `linkId`: one job per link to the repository, so per project that connected it, a page at a time.
 * With it: one run per active Automation of the link's project.
 */
export const fanOut = internalMutation({
  args: {
    triggerKind: automationTriggerValidator.fields.kind,
    pullRequestId: v.id("integrationPullRequests"),
    eventId: v.id("events"),
    linkId: v.optional(v.id("integrationRepositoryLinks")),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { linkId, cursor, ...rest } = args;
    if (linkId) {
      const link = await getRepositoryLinkById(ctx, linkId);
      if (link?.status !== "active") return null;
      for (const automation of await listActiveAutomationsForTrigger(ctx, link.projectId, args.triggerKind)) {
        await ctx.scheduler.runAfter(0, internal.automations.runs.run, {
          automationId: automation._id,
          eventId: args.eventId,
          triggerKind: args.triggerKind,
          subject: { kind: "pull_request", id: args.pullRequestId, linkId },
        });
      }
      return null;
    }
    const pullRequest = await getPullRequestById(ctx, args.pullRequestId);
    if (!pullRequest) return null;
    const page = await paginateActiveRepositoryLinksForRepository(ctx, pullRequest.repositoryId, { numItems: LINKS_PER_PAGE, cursor: cursor ?? null });
    for (const link of page.page) await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { ...rest, linkId: link._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { ...rest, cursor: page.continueCursor });
    return null;
  },
});

