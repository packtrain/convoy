import { readData } from "@convoy/integrations";
import { v } from "convex/values";
import { internalMutation } from "../_generated/server";
import { internal } from "../_generated/api";
import type { EventHandler } from "../lib/eventRegistry";
import { automationRoundsValidator, failedCommitValidator, automationTriggerValidator, conditionsPass, type AutomationTriggerKind } from "../lib/contracts/automations";
import { getConnectorEvent, getEventSource } from "../integrations/lib/connectorEventsRepo";
import { getIssueById } from "../integrations/github/lib/integrationIssuesRepo";
import { getPullRequestById } from "../integrations/github/lib/integrationPullRequestsRepo";
import { getRepositoryLinkById, paginateActiveRepositoryLinksForRepository } from "../integrations/github/lib/integrationRepositoryLinksRepo";
import { hasActiveAutomationForTrigger, listActiveAutomationsForTrigger } from "./lib/automationsRepo";
import { connectionEventFields, taskFields } from "./lib/lifecycle";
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
    if (event.subject.kind === "issue") {
      const label = event.type === "issue.labeled" ? { label: event.payload.label } : {};
      await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { triggerKind: event.type, issueId: event.subject.id, eventId: event.eventId, ...label });
      return;
    }
    if (event.type === "commit.checks_failed") {
      const commit = { repositoryId: event.subject.repositoryId, sha: event.subject.sha, ...event.payload };
      await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { triggerKind: event.type, commit, eventId: event.eventId });
      return;
    }
    if (event.type === "connection.event") {
      await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOutConnectionEvent, { connectorEventId: event.subject.id, eventId: event.eventId });
      return;
    }
    // Most projects have no task Automation: one read spares the job, and a bulk change's schedules.
    if (!event.projectId || !(await hasActiveAutomationForTrigger(ctx, event.projectId, event.type))) return;
    // The thread whose write it was carries the rounds, or the event itself for a task Create a task made
    // (docs/specs/automations.md#the-round-limit).
    const causedByThreadId = event.attribution?.kind === "thread" ? event.attribution.threadId : undefined;
    const rounds = event.type === "task.created" ? event.payload.automationRounds : undefined;
    const statuses = event.type === "task.status_changed" ? event.payload : {};
    await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOutTask, {
      triggerKind: event.type,
      eventId: event.eventId,
      projectId: event.projectId,
      taskId: event.subject.id,
      ...statuses,
      ...(causedByThreadId ? { causedByThreadId } : {}),
      ...(rounds ? { rounds } : {}),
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
    rounds: v.optional(automationRoundsValidator),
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
    const rounds = args.rounds ?? (causedByThreadId ? (await getThreadById(ctx, causedByThreadId))?.automationRounds : undefined);
    const subject = { kind: "task" as const, id: taskId, ...(oldStatus ? { oldStatus } : {}), ...(newStatus ? { newStatus } : {}), ...(rounds ? { rounds } : {}) };
    for (const automation of matched) {
      await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: automation._id, eventId, triggerKind, subject, runAs: automation.runAs });
    }
    return null;
  },
});

/** A connection's event: a run for each Automation that starts on it and whose conditions pass. Each run checks again. */
export const fanOutConnectionEvent = internalMutation({
  args: { connectorEventId: v.id("connectorEvents"), eventId: v.id("events") },
  returns: v.null(),
  handler: async (ctx, { connectorEventId, eventId }) => {
    const event = await getConnectorEvent(ctx, connectorEventId);
    const source = event && (await getEventSource(ctx, event.sourceId));
    if (!source) return null;
    const triggerKind = "connection.event" as const;
    const automations = await listActiveAutomationsForTrigger(ctx, source.projectId, triggerKind);
    const starting = new Set(await ctx.runQuery(internal.integrations.events.starting, { automationIds: automations.map(({ _id }) => _id), sourceId: source._id }));
    const ready = automations.filter(({ _id }) => starting.has(_id));
    const data = readData(event.data);
    for (const automation of ready.filter(({ trigger: { conditions } }) => conditionsPass(conditions, connectionEventFields(data, conditions)))) {
      await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: automation._id, eventId, triggerKind, subject: { kind: "connection_event", id: connectorEventId }, runAs: automation.runAs });
    }
    return null;
  },
});

const LINKS_PER_PAGE = 100;

/**
 * A pull request, issue, or commit event. Without `linkId`: one job per link to the repository, so per project that connected
 * it, a page at a time. With it: one run per active Automation of the link's project.
 */
export const fanOut = internalMutation({
  args: {
    triggerKind: automationTriggerValidator.fields.kind,
    // One of the two.
    pullRequestId: v.optional(v.id("integrationPullRequests")),
    issueId: v.optional(v.id("integrationIssues")),
    // Label added to an issue: the label.
    label: v.optional(v.string()),
    commit: v.optional(failedCommitValidator),
    eventId: v.id("events"),
    linkId: v.optional(v.id("integrationRepositoryLinks")),
    cursor: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { linkId, cursor, pullRequestId, issueId, label, commit, ...rest } = args;
    if (linkId) {
      const link = await getRepositoryLinkById(ctx, linkId);
      if (link?.status !== "active") return null;
      const subject = pullRequestId
        ? { kind: "pull_request" as const, id: pullRequestId, linkId }
        : issueId
          ? { kind: "issue" as const, id: issueId, linkId, ...(label !== undefined ? { label } : {}) }
          : commit
            ? { kind: "commit" as const, ...commit, linkId }
            : null;
      if (!subject) return null;
      for (const automation of await listActiveAutomationsForTrigger(ctx, link.projectId, args.triggerKind)) {
        await ctx.scheduler.runAfter(0, internal.automations.runs.run, { automationId: automation._id, eventId: args.eventId, triggerKind: args.triggerKind, subject, runAs: automation.runAs });
      }
      return null;
    }
    const repositoryId = commit?.repositoryId ?? (pullRequestId ? await getPullRequestById(ctx, pullRequestId) : issueId ? await getIssueById(ctx, issueId) : null)?.repositoryId;
    if (!repositoryId) return null;
    const page = await paginateActiveRepositoryLinksForRepository(ctx, repositoryId, { numItems: LINKS_PER_PAGE, cursor: cursor ?? null });
    const about = { ...(pullRequestId ? { pullRequestId } : {}), ...(issueId ? { issueId } : {}), ...(label !== undefined ? { label } : {}), ...(commit ? { commit } : {}) };
    for (const link of page.page) await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { ...rest, ...about, linkId: link._id });
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.automations.fanout.fanOut, { ...rest, ...about, cursor: page.continueCursor });
    return null;
  },
});

