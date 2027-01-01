import { ConvexError, v, type Infer } from "convex/values";
import { api, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { action, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { ProjectPermission } from "../../../lib/authz/permissions";
import { appRoute } from "../../../lib/navigation/routes";
import { href } from "../../../lib/navigation/target";
import { BUILT_IN_TASK_TYPES } from "../../../lib/tasks/task-types";
import { attributionTokenArgs } from "../../lib/access/threadContext";
import { attachedIssueUrl, IMPORT_MAX_ISSUES } from "../../lib/contracts/github";
import { normalizeTaskDescription } from "../../lib/contracts/taskDescription";
import { getAppUrlBase } from "../../lib/shared/appUrl";
import { getOrganizationById } from "../../organizations/lib/organizationsRepo";
import { getProjectById } from "../../projects/lib/projectsRepo";
import { getActiveTaskById, getTaskById } from "../../tasks/lib/tasksRepo";
import type { createTaskResultValidator } from "../../tasks/lib/validators";
import { errors } from "./errors";
import { ensureBackLinkLabel, GithubError, githubFetch, isAccessLoss, mintIssueWriteToken, mintRepositoryToken, postBackLink, repoPath, requireConfig, syncRetryWaitMs } from "./lib/github";
import { getIssueById } from "./lib/integrationIssuesRepo";
import { automationIssueSubjectValidator, automationRoundsValidator, automationTriggerValidator, issuePassesStoredFields, type AutomationIssueRead } from "../../lib/contracts/automations";
import { getAutomationById } from "../../automations/lib/automationsRepo";
import { automationAttributionValidator } from "../../lib/contracts/attribution";
import { findLinkedRepository, getRepositoryById } from "./lib/integrationRepositoriesRepo";
import { findRepositoryLinkForProjectAndRepository, getRepositoryLinkById, listActiveRepositoryLinksForProject } from "./lib/integrationRepositoryLinksRepo";
import { getTrackedIssue, listTrackedIssuesForTask, MAX_TRACKED_PER_TASK } from "./lib/integrationTrackedIssuesRepo";
import { trackIssue, untrackIssue, untrackTask } from "./lib/lifecycle";
import { issueTaskFields, normalizeIssue, record, str, stripHiddenComments } from "./lib/parsers";
import { authorizeIntegrationProject } from "./lib/permissions";
import { syncContextValidator, toSyncContext } from "./lib/validators";
import { readLive } from "./pullRequests";

// Tracked issues: Import as task, Link existing task and Unlink, and the Issues row on task detail (docs/specs/github-issues.md#tracked-issues).

/** Issue reads in flight at once, well under GitHub's limit on concurrent requests. */
const READ_CONCURRENCY = 8;
/** An import's back-links start this far apart: GitHub asks for a second between writes. */
const BACK_LINK_SPACING_MS = 1000;
/** A rate-limited back-link tries again this many times, after GitHub's Retry-After or a minute. */
const BACK_LINK_RETRIES = 3;
const BACK_LINK_RETRY_MS = 60_000;

/** The list passes a repository id; the CLI names `owner/name`. */
const issueRefValidator = v.union(
  v.object({ repositoryId: v.string(), number: v.number() }),
  v.object({ owner: v.string(), name: v.string(), number: v.number() })
);
const apiKeyArg = { apiKey: v.optional(v.string()) };

const targetValidator = v.object({ repositoryId: v.id("integrationRepositories"), number: v.number() });
type IssueTarget = Infer<typeof targetValidator>;
const resultValidator = v.object({ ...targetValidator.fields, taskId: v.id("tasks"), refId: v.string() });
type ImportResult = Infer<typeof resultValidator>;
const linkResultValidator = v.object({ status: v.union(v.literal("linked"), v.literal("tracked")), ...resultValidator.fields });

/** An issue's connected repository, or why there is none. */
async function connectedRepository(
  ctx: Parameters<typeof getRepositoryById>[0],
  links: Doc<"integrationRepositoryLinks">[],
  issue: Infer<typeof issueRefValidator>
): Promise<Doc<"integrationRepositories">> {
  const link = "repositoryId" in issue ? links.find((candidate) => candidate.repositoryId === issue.repositoryId) : null;
  const repository = link ? await getRepositoryById(ctx, link.repositoryId) : "owner" in issue ? (await findLinkedRepository(ctx, links, issue))?.repository : null;
  if (!repository) throw new ConvexError(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
  return repository;
}

/** Each issue's connected repository, once the caller may create tasks; issues the project tracks come back answered. */
async function resolveIssues(ctx: QueryCtx, projectId: Id<"projects">, issues: Infer<typeof issueRefValidator>[], apiKey: string | undefined) {
  const access = await authorizeIntegrationProject(ctx, projectId, ProjectPermission.TASK_CREATE, apiKey);
  if (!access) throw new ConvexError(errors.IMPORT_NOT_ALLOWED);
  const links = await listActiveRepositoryLinksForProject(ctx, projectId);
  const toRead: IssueTarget[] = [];
  const tracked: ImportResult[] = [];
  for (const issue of issues) {
    const repository = await connectedRepository(ctx, links, issue);
    const target = { repositoryId: repository._id, number: issue.number };
    if (toRead.some((other) => other.repositoryId === target.repositoryId && other.number === target.number)) continue;
    const existing = await trackedResult(ctx, access.project.alias, projectId, repository, issue.number);
    if (existing) tracked.push(existing);
    else toRead.push(target);
  }
  return { toRead, tracked };
}

/** The project's Tracked issue for this issue, as a result, or null. */
async function trackedResult(
  ctx: QueryCtx,
  alias: string,
  projectId: Id<"projects">,
  repository: Doc<"integrationRepositories">,
  number: number
): Promise<ImportResult | null> {
  const existing = await getTrackedIssue(ctx, projectId, repository, number);
  const task = existing ? await getTaskById(ctx, existing.taskId) : null;
  return task ? { repositoryId: repository._id, number, taskId: task._id, refId: `${alias}-${task.refNumber}` } : null;
}

const resolvedValidator = v.object({ toRead: v.array(targetValidator), tracked: v.array(resultValidator) });

export const resolveImport = internalQuery({
  args: { projectId: v.id("projects"), issues: v.array(issueRefValidator), ...apiKeyArg },
  returns: resolvedValidator,
  handler: (ctx, { projectId, issues, apiKey }) => resolveIssues(ctx, projectId, issues, apiKey),
});

/** The task to link, outside the trash, and its project's answer for the issue. */
export const resolveLink = internalQuery({
  args: { taskId: v.id("tasks"), issue: issueRefValidator, ...apiKeyArg },
  returns: v.object({ projectId: v.id("projects"), ...resolvedValidator.fields }),
  handler: async (ctx, { taskId, issue, apiKey }) => {
    const task = await getActiveTaskById(ctx, taskId);
    if (!task) throw new ConvexError(errors.LINK_TASK_NOT_FOUND);
    return { projectId: task.projectId, ...(await resolveIssues(ctx, task.projectId, [issue], apiKey)) };
  },
});

/** `read` over `items`, `READ_CONCURRENCY` at a time, in order. */
async function inBatches<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let at = 0; at < items.length; at += READ_CONCURRENCY) results.push(...(await Promise.all(items.slice(at, at + READ_CONCURRENCY).map(read))));
  return results;
}

/** Reads each issue from GitHub with the installation token; a missing one, or a PR, fails them all. */
async function readIssues(ctx: ActionCtx, projectId: Id<"projects">, targets: IssueTarget[], apiKey: string | undefined) {
  const reads = [];
  for (const [repositoryId, group] of Map.groupBy(targets, (target) => target.repositoryId)) {
    const numbers = group.map((target) => target.number);
    const { result, live } = await readLive(
      ctx,
      { projectId, repositoryId, number: numbers[0], kind: "issue", apiKey },
      (token, context) => inBatches(numbers, (number) => githubFetch(`${repoPath(context)}/issues/${number}`, { token })),
      errors.ISSUE_NOT_FOUND
    );
    for (const raw of result) {
      const issue = normalizeIssue(raw);
      if (!issue) throw new ConvexError(errors.ISSUE_NOT_FOUND);
      const fields = record(raw);
      const body = typeof fields.body === "string" ? stripHiddenComments(fields.body) : "";
      reads.push({ repositoryId, issue, url: str(fields.html_url), body, repository: `${live.owner}/${live.name}` });
    }
  }
  return reads;
}

/**
 * Import as task: reads each issue from GitHub (the list stores no bodies), then creates one Task per
 * issue in `listId` (an id or ref; the default List without it). An issue the project already tracks is skipped.
 */
export const importAsTasks = action({
  args: { projectId: v.id("projects"), issues: v.array(issueRefValidator), listId: v.optional(v.string()), ...attributionTokenArgs, ...apiKeyArg },
  returns: v.object({ imported: v.array(resultValidator), tracked: v.array(resultValidator) }),
  handler: async (ctx, { projectId, issues, listId, attributionToken, apiKey }): Promise<{ imported: ImportResult[]; tracked: ImportResult[] }> => {
    if (issues.length === 0 || issues.length > IMPORT_MAX_ISSUES) throw new ConvexError(errors.IMPORT_COUNT);
    const { toRead, tracked } = await ctx.runQuery(internal.integrations.github.trackedIssues.resolveImport, { projectId, issues, apiKey });
    // Every issue is read before any task is created, so a missing one creates nothing.
    const reads = await readIssues(ctx, projectId, toRead, apiKey);
    const imported: ImportResult[] = [];
    // One transaction per issue keeps each under Convex's write limits however long the bodies are.
    for (const { repositoryId, issue, url, body, repository } of reads) {
      const { status, ...result } = await ctx.runMutation(internal.integrations.github.trackedIssues.createTrackedTask, {
        projectId,
        backLinkAfterMs: imported.length * BACK_LINK_SPACING_MS,
        listId,
        attributionToken,
        apiKey,
        repositoryId,
        number: issue.number,
        title: issue.title,
        url,
        ...issueTaskFields(issue.labels, BUILT_IN_TASK_TYPES),
        description: issueTaskDescription(repository, issue.number, url, body),
      });
      (status === "imported" ? imported : tracked).push(result);
    }
    return { imported, tracked };
  },
});

/** The issue's connected repository in the project, for a write. */
async function connectedForWrite(ctx: MutationCtx, projectId: Id<"projects">, repositoryId: Id<"integrationRepositories">) {
  const link = await findRepositoryLinkForProjectAndRepository(ctx, projectId, repositoryId);
  const repository = link?.status === "active" ? await getRepositoryById(ctx, repositoryId) : null;
  if (!repository) throw new ConvexError(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
  return repository;
}

/** One issue's Task, through the tasks domain's create path, and its link, unless the project already tracks the issue. */
export const createTrackedTask = internalMutation({
  args: {
    projectId: v.id("projects"),
    repositoryId: v.id("integrationRepositories"),
    number: v.number(),
    title: v.string(),
    url: v.string(),
    description: v.string(),
    taskTypeKey: v.optional(v.string()),
    tags: v.array(v.string()),
    listId: v.optional(v.string()),
    /** When this issue's back-link starts, so an import's go up a second apart. */
    backLinkAfterMs: v.number(),
    ...attributionTokenArgs,
    ...apiKeyArg,
  },
  returns: v.object({ status: v.union(v.literal("imported"), v.literal("tracked")), ...resultValidator.fields }),
  handler: async (ctx, { projectId, repositoryId, number, title, url, apiKey, backLinkAfterMs, ...task }): Promise<{ status: "imported" | "tracked" } & ImportResult> => {
    const access = await authorizeIntegrationProject(ctx, projectId, ProjectPermission.TASK_CREATE, apiKey);
    if (!access) throw new ConvexError(errors.IMPORT_NOT_ALLOWED);
    // An import that raced this one may have tracked the issue since it was resolved.
    return importIssueTask(ctx, { project: access.project, repositoryId, number, title, url, backLinkAfterMs }, (): Promise<Infer<typeof createTaskResultValidator>> =>
      ctx.runMutation(api.tasks.core.create, { projectId, clientId: crypto.randomUUID(), name: title, priority: "None", status: "To Do", apiKey, ...task })
    );
  },
});

/**
 * The import's tail, for Import as task and for an Automation: the issue's Task and its link, committed together, then
 * the back-link. An issue the project tracks already comes back `tracked`.
 */
async function importIssueTask(
  ctx: MutationCtx,
  issue: { project: Doc<"projects">; repositoryId: Id<"integrationRepositories">; number: number; title: string; url: string; backLinkAfterMs: number },
  create: () => Promise<Infer<typeof createTaskResultValidator>>
): Promise<{ status: "imported" | "tracked" } & ImportResult> {
  const { project, repositoryId, number, title, url } = issue;
  const repository = await connectedForWrite(ctx, project._id, repositoryId);
  const existing = await trackedResult(ctx, project.alias, project._id, repository, number);
  if (existing) return { status: "tracked", ...existing };
  const created = await create();
  await trackIssue(ctx, repository, { projectId: project._id, number, title, url }, created);
  await ctx.scheduler.runAfter(issue.backLinkAfterMs, internal.integrations.github.trackedIssues.backLink, { projectId: project._id, repositoryId, number, refId: created.refId });
  return { status: "imported", repositoryId, number, taskId: created.taskId, refId: created.refId };
}

/** An imported issue's description: a link back to the issue, then its body. */
function issueTaskDescription(repository: string, number: number, url: string, body: string): string {
  return normalizeTaskDescription(`[${repository}#${number}](${url})\n\n${body}`);
}

/** Link existing task: reads the issue for the link's title and URL, then links it, unless the project tracks it already. */
export const link = action({
  args: { taskId: v.id("tasks"), issue: issueRefValidator, ...apiKeyArg },
  returns: linkResultValidator,
  handler: async (ctx, { taskId, issue, apiKey }): Promise<Infer<typeof linkResultValidator>> => {
    const { projectId, toRead, tracked } = await ctx.runQuery(internal.integrations.github.trackedIssues.resolveLink, { taskId, issue, apiKey });
    if (tracked[0]) return { status: "tracked", ...tracked[0] };
    const [read] = await readIssues(ctx, projectId, toRead, apiKey);
    return ctx.runMutation(internal.integrations.github.trackedIssues.linkTrackedTask, {
      taskId,
      repositoryId: read.repositoryId,
      number: read.issue.number,
      title: read.issue.title,
      url: read.url,
      apiKey,
    });
  },
});

export const linkTrackedTask = internalMutation({
  args: { taskId: v.id("tasks"), repositoryId: v.id("integrationRepositories"), number: v.number(), title: v.string(), url: v.string(), ...apiKeyArg },
  returns: linkResultValidator,
  handler: async (ctx, { taskId, repositoryId, number, title, url, apiKey }) => {
    const task = await getActiveTaskById(ctx, taskId);
    if (!task) throw new ConvexError(errors.LINK_TASK_NOT_FOUND);
    const access = await authorizeIntegrationProject(ctx, task.projectId, ProjectPermission.TASK_CREATE, apiKey);
    if (!access) throw new ConvexError(errors.IMPORT_NOT_ALLOWED);
    const repository = await connectedForWrite(ctx, task.projectId, repositoryId);
    const existing = await trackedResult(ctx, access.project.alias, task.projectId, repository, number);
    if (existing) return { status: "tracked" as const, ...existing };
    if ((await listTrackedIssuesForTask(ctx, taskId)).length >= MAX_TRACKED_PER_TASK) throw new ConvexError(errors.LINK_TASK_FULL);
    await trackIssue(ctx, repository, { projectId: task.projectId, number, title, url }, { taskId, refNumber: task.refNumber });
    const refId = `${access.project.alias}-${task.refNumber}`;
    await ctx.scheduler.runAfter(0, internal.integrations.github.trackedIssues.backLink, { projectId: task.projectId, repositoryId, number, refId });
    return { status: "linked" as const, repositoryId, number, taskId, refId };
  },
});

/**
 * What an Automation's issue read reads with: the link's repository while the link is active, and the issue's number.
 * Null once the Automation is gone, paused, on another Trigger, or excludes the issue on its stored fields, so a waiting
 * read stops before GitHub. `needed`
 * false: an edit since dropped what needed the body, so the run goes ahead without it.
 */
export const getAutomationReadTarget = internalQuery({
  args: {
    linkId: v.id("integrationRepositoryLinks"),
    issueId: v.id("integrationIssues"),
    label: v.optional(v.string()),
    automationId: v.id("automations"),
    triggerKind: automationTriggerValidator.fields.kind,
  },
  returns: v.union(
    v.null(),
    v.object({ needed: v.literal(false) }),
    v.object({ needed: v.literal(true), context: syncContextValidator, number: v.number(), repositoryLinkId: v.id("integrationRepositoryLinks"), generation: v.number() })
  ),
  handler: async (ctx, { linkId, issueId, label, automationId, triggerKind }) => {
    const automation = await getAutomationById(ctx, automationId);
    if (!automation || automation.paused || automation.trigger.kind !== triggerKind) return null;
    if (!(await ctx.runQuery(internal.automations.runs.readsIssueBody, { automationId }))) return { needed: false as const };
    const issue = await getIssueById(ctx, issueId);
    // An edit since may exclude the issue on what Convoy stores: no read can change that.
    if (!issue || !issuePassesStoredFields(automation, issue, label)) return null;
    const link = await getRepositoryLinkById(ctx, linkId);
    const repository = link?.status === "active" && issue?.repositoryId === link.repositoryId ? await getRepositoryById(ctx, link.repositoryId) : null;
    return repository && link && issue
      ? { needed: true as const, context: toSyncContext(link, repository), number: issue.number, repositoryLinkId: link._id, generation: link.generation }
      : null;
  },
});

/**
 * Reads an issue's body for an Automation run, since Convoy stores none, then runs it with the body
 * (docs/specs/automations.md#conditions). A failed read retries with the sync backoff, then runs with the error.
 */
export const readIssueForAutomation = internalAction({
  args: {
    automationId: v.id("automations"),
    eventId: v.id("events"),
    triggerKind: automationTriggerValidator.fields.kind,
    subject: automationIssueSubjectValidator,
    precheckId: v.optional(v.id("cliPrechecks")),
    attempt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { attempt = 1, ...run }) => {
    const target = await ctx.runQuery(internal.integrations.github.trackedIssues.getAutomationReadTarget, {
      linkId: run.subject.linkId,
      issueId: run.subject.id,
      ...(run.subject.label !== undefined ? { label: run.subject.label } : {}),
      automationId: run.automationId,
      triggerKind: run.triggerKind,
    });
    // Disconnected, or the rule stopped or changed since: the run would drop the event too.
    if (run.precheckId && !target?.needed) {
      await ctx.runMutation(internal.automations.runs.finishIssueRead, { opId: run.precheckId, read: { kind: "error", error: errors.AUTOMATION_ISSUE_UNREADABLE } });
      return null;
    }
    if (!target) return null;
    if (!target.needed) {
      await ctx.runMutation(internal.automations.runs.run, run);
      return null;
    }
    let read: AutomationIssueRead;
    try {
      const token = await mintRepositoryToken(requireConfig(), target.context.installationId, target.context.providerRepositoryId);
      const raw = await githubFetch(`${repoPath(target.context)}/issues/${target.number}`, { token });
      // A transferred issue answers as another number, and a PR is no issue: neither is this issue's body.
      const issue = normalizeIssue(raw);
      if (!issue || issue.number !== target.number) throw new GithubError(404, "The issue moved");
      const body = record(raw).body;
      read = { kind: "body", body: typeof body === "string" ? stripHiddenComments(body) : "" };
    } catch (error) {
      if (isAccessLoss(error)) {
        await ctx.scheduler.runAfter(0, internal.integrations.github.sync.confirmRepositoryAccess, { repositoryLinkId: target.repositoryLinkId, expectedGeneration: target.generation });
      } else {
        const wait = syncRetryWaitMs(attempt, error);
        if (wait !== null) {
          await ctx.scheduler.runAfter(wait, internal.integrations.github.trackedIssues.readIssueForAutomation, { ...run, attempt: attempt + 1 });
          return null;
        }
      }
      read = { kind: "error", error: errors.AUTOMATION_ISSUE_UNREADABLE };
    }
    if (run.precheckId) await ctx.runMutation(internal.automations.runs.finishIssueRead, { opId: run.precheckId, read });
    else await ctx.runMutation(internal.automations.runs.run, { ...run, subject: { ...run.subject, read } });
    return null;
  },
});

/**
 * Create a task's import for an Automation run: the issue's Task as the Acting user, with the body the run read,
 * unless the project tracks the issue already, whose task the run then uses.
 */
export const trackForAutomation = internalMutation({
  args: {
    userId: v.id("users"),
    projectId: v.id("projects"),
    issueId: v.id("integrationIssues"),
    body: v.string(),
    // The rule's own texts, in place of the issue's.
    name: v.optional(v.string()),
    description: v.optional(v.string()),
    listKey: v.string(),
    taskTypeKey: v.optional(v.string()),
    labelId: v.optional(v.id("projectLabels")),
    attribution: automationAttributionValidator,
    automationRounds: automationRoundsValidator,
  },
  // `created` false: the issue's tracked task, which the run reuses.
  returns: v.object({ taskId: v.id("tasks"), refId: v.string(), created: v.boolean() }),
  handler: async (ctx, { issueId, body, name: title, description, taskTypeKey, ...task }): Promise<{ taskId: Id<"tasks">; refId: string; created: boolean }> => {
    const issue = await getIssueById(ctx, issueId);
    const project = await getProjectById(ctx, task.projectId);
    if (!issue || !project) throw new ConvexError(errors.ISSUE_NOT_FOUND);
    const repository = await getRepositoryById(ctx, issue.repositoryId);
    if (!repository) throw new ConvexError(errors.ISSUE_REPOSITORY_NOT_CONNECTED);
    const name = `${repository.owner}/${repository.name}`;
    const url = attachedIssueUrl({ ...repository, number: issue.number });
    const fields = issueTaskFields(issue.labels, BUILT_IN_TASK_TYPES);
    const type = taskTypeKey ?? fields.taskTypeKey;
    const result = await importIssueTask(ctx, { project, repositoryId: repository._id, number: issue.number, title: issue.title, url, backLinkAfterMs: 0 }, (): Promise<Infer<typeof createTaskResultValidator>> =>
      ctx.runMutation(internal.tasks.core.createForAutomation, {
        ...task,
        name: title ?? issue.title,
        description: description ?? issueTaskDescription(name, issue.number, url, body),
        tags: fields.tags,
        ...(type ? { taskTypeKey: type } : {}),
      })
    );
    // A tracked task in the trash is no task to start a thread on; the run says so (docs/specs/automations.md#create-a-task).
    if (result.status === "tracked" && !(await getActiveTaskById(ctx, result.taskId))) throw new ConvexError(errors.AUTOMATION_TRACKED_TASK_TRASHED);
    return { taskId: result.taskId, refId: result.refId, created: result.status === "imported" };
  },
});

const backLinkArgs = { projectId: v.id("projects"), repositoryId: v.id("integrationRepositories"), number: v.number(), refId: v.string() };

/** Where a back-link goes: the repository while the project still connects it, and the org for the task URL. */
export const getBackLinkTarget = internalQuery({
  args: { projectId: v.id("projects"), repositoryId: v.id("integrationRepositories") },
  returns: v.union(v.null(), v.object({ context: syncContextValidator, organizationSlug: v.string() })),
  handler: async (ctx, { projectId, repositoryId }) => {
    const link = await findRepositoryLinkForProjectAndRepository(ctx, projectId, repositoryId);
    const repository = link?.status === "active" ? await getRepositoryById(ctx, repositoryId) : null;
    const project = repository ? await getProjectById(ctx, projectId) : null;
    const organization = project ? await getOrganizationById(ctx, project.organizationId) : null;
    return link && repository && organization ? { context: toSyncContext(link, repository), organizationSlug: organization.slug } : null;
  },
});

/**
 * Back-link on GitHub as the App (ADR 0018), scheduled with the Tracked issue it marks.
 * Best-effort: a refusal is logged, and a rate limit tries again later.
 */
export const backLink = internalAction({
  args: { ...backLinkArgs, retries: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { retries = 0, ...args }) => {
    const target = await ctx.runQuery(internal.integrations.github.trackedIssues.getBackLinkTarget, { projectId: args.projectId, repositoryId: args.repositoryId });
    if (!target) return null;
    const { context, organizationSlug } = target;
    try {
      const token = await mintIssueWriteToken(requireConfig(), context.installationId, context.providerRepositoryId);
      await ensureBackLinkLabel(token, context);
      await postBackLink(token, context, args.number, { refId: args.refId, url: `${getAppUrlBase()}${href(appRoute.task(organizationSlug, args.refId))}` });
    } catch (error) {
      if (error instanceof GithubError && error.rateLimited && retries < BACK_LINK_RETRIES) {
        await ctx.scheduler.runAfter(error.retryAfterMs ?? BACK_LINK_RETRY_MS, internal.integrations.github.trackedIssues.backLink, { ...args, retries: retries + 1 });
      } else {
        console.error("Back-link on GitHub skipped", error);
      }
    }
    return null;
  },
});

/** Unlink, from the reader's Task row: the issue leaves `taskId`, the task it showed, which stays as it is. */
export const unlink = mutation({
  args: { projectId: v.id("projects"), repositoryId: v.string(), number: v.number(), taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, { projectId, repositoryId, number, taskId }) => {
    if (!(await authorizeIntegrationProject(ctx, projectId, ProjectPermission.TASK_CREATE))) throw new ConvexError(errors.IMPORT_NOT_ALLOWED);
    const repository = await connectedRepository(ctx, await listActiveRepositoryLinksForProject(ctx, projectId), { repositoryId, number });
    const tracked = await getTrackedIssue(ctx, projectId, repository, number);
    // Unlinked already is done; a link to another task is someone else's since.
    if (tracked && tracked.taskId !== taskId) throw new ConvexError(errors.UNLINK_STALE);
    if (tracked) await untrackIssue(ctx, repository, tracked);
    return null;
  },
});

/** Permanently deleting a task unlinks its issues; only `tasks.core.permanentlyDelete` calls this. */
export const untrackDeletedTask = internalMutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, { taskId }) => {
    await untrackTask(ctx, taskId);
    return null;
  },
});

/** Task detail's Issues row: the issues the task tracks, as of their import or link. */
export const listForTask = query({
  args: { taskId: v.id("tasks") },
  returns: v.array(v.object({ repository: v.string(), number: v.number(), title: v.string(), url: v.string() })),
  handler: async (ctx, { taskId }) => {
    const task = await getTaskById(ctx, taskId);
    if (!task || !(await authorizeIntegrationProject(ctx, task.projectId, ProjectPermission.PROJECT_VIEW))) return [];
    return (await listTrackedIssuesForTask(ctx, taskId)).map(({ repository, number, title, url }) => ({ repository, number, title, url }));
  },
});
