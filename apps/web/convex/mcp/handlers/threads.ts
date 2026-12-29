import { api } from "../../_generated/api";
import { should, throwInvalidParams } from "../lib/should";
import { resolveTaskIdOrRef } from "../lib/tasks/resolution";
import { resolveSpawnTarget } from "../lib/threads/resolution";
import type { ToolHandler } from "./context";
import { THREAD_SUBSCRIPTION_EVENTS, type ThreadSubscriptionEvent } from "../../lib/contracts/validators";

/**
* "What is this thread?" for any thread id an agent holds (OS-1162). The answer includes the
* runtime target, so an agent can discover where it is running and add a thread to its group.
*
* `getSummary` shapes the payload, so this is argument parsing plus a null-collapse: "no such
* thread", "not yours" and "wrong table" are all unactionable, so they share one message. No
* project argument — a thread id is globally unique and the query authorizes through the
* thread's own project.
*/
export const handleGetThread: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const thread = await ctx.runQuery(api.cli.threads.summaries.getSummary, {
    threadId,
    apiKey,
  });
  if (!thread) {
    throwInvalidParams("Thread not found");
  }
  if (!thread.hasPendingInteraction) return thread;
  // Empty for an approval, and for a teammate's shared thread (docs/specs/thread-subscriptions.md#answering).
  const openQuestions = await ctx.runQuery(api.cli.interactionRequests.listOpenQuestions, { threadId, apiKey });
  return openQuestions.length > 0 ? { ...thread, openQuestions } : thread;
};

/**
* "What threads are here?" (OS-1626) — the project's threads, or one group's members when
* `threadId` is passed. `threadId` (not `parentThreadId`) because every other thread tool
* calls the id it is handed `threadId`.
*
* The two call shapes are unified here and only here: the drill-down's array is wrapped in a
* page envelope rather than giving either query an argument it would ignore, so `limit`/
* `cursor` are documented as unused on it (slicing would make the tail unreachable). It also
* skips `getProjectId()`, since requiring a project would reject an answerable call.
*
* An unreadable or non-container id yields an empty page rather than throwing — an agent
* racing a delete shouldn't get an error. `get_thread` is where an id is diagnosed.
*/
export const handleListThreads: ToolHandler = async ({ ctx, apiKey, args, getProjectId }) => {
  const threadId = should.beOptionalId<"cliThreads">(args, "threadId");
    // Validated rather than `args.includeDone === true`: a model sending the string
    // `"true"` would otherwise have its done threads silently dropped.
  const includeDone = should.beOptionalBoolean(args, "includeDone") ?? false;
  // Each row's context window costs a read, so lists leave it out unless asked (OS-2624).
  const includeContext = should.beOptionalBoolean(args, "includeContext") ? { includeContext: true } : {};

  if (threadId) {
    const page = await ctx.runQuery(api.cli.threads.summaries.listGroupSummaries, {
      parentThreadId: threadId,
      includeDone,
      ...includeContext,
      apiKey,
    });
    // The whole group, always: it is capped at 100 rows and read in one scan.
    return { page, hasMore: false, continueCursor: "" };
  }

  const limit = should.beOptionalInteger(args, "limit", 1, 50) ?? 20;
  const cursor = should.beNullableString(args, "cursor") ?? null;

  const result = await ctx.runQuery(api.cli.threads.summaries.listSummaries, {
    projectId: await getProjectId(),
    includeDone,
    ...includeContext,
    paginationOpts: { numItems: limit, cursor },
    apiKey,
  });
  // `hasMore`, not Convex's `isDone`: agents misread that as the threads' done state.
  return { page: result.page, hasMore: !result.isDone, continueCursor: result.continueCursor };
};

/**
 * "What was said in this thread?" (OS-1628) — the newest messages, oldest first.
 *
 * `limit` is validated 1–20 rather than passed through, so a caller asking for 50
 * hears the ceiling instead of silently reading 10 fewer messages than it thinks.
 * An unreadable id returns `[]` like `list_threads`; a container throws from the
 * query (a group has no transcript).
 */
export const handleListThreadMessages: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const limit = should.beOptionalInteger(args, "limit", 1, 20);

  return ctx.runQuery(api.cli.messages.listRecentSummaries, {
    threadId,
    ...(limit === undefined ? {} : { limit }),
    apiKey,
  });
};

/**
 * Shape only (OS-1222). Branch legality, parent-is-a-repo, and parent-matches-`pathId`
 * are `createThreadCore`'s rules; re-checking them here would fork them.
 */
function parseWorktreeSpec(args: Record<string, unknown>, key: string) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  const spec = should.beRecord(value, key);
  const baseRef = should.beOptionalString(spec, "baseRef")?.trim() || undefined;
  const startFromOrigin = should.beOptionalBoolean(spec, "startFromOrigin");
  return {
    parentPathId: should.beTrimmedString(spec, "parentPathId"),
    branch: should.beTrimmedString(spec, "branch"),
    ...(baseRef === undefined ? {} : { baseRef }),
    ...(startFromOrigin === undefined ? {} : { startFromOrigin }),
  };
}

/**
 * "Start a thread" (OS-1629), via `create` or `addThreadToGroup`. Returns
 * `get_thread`'s payload so `targetOnline` answers "will it run, or queue?".
 * Spec: `docs/specs/mcp-server.md`.
 */
export const handleCreateThread: ToolHandler = async ({ ctx, apiKey, args, getProjectId, attributionToken }) => {
  // Parsed before the first read, so a bad call costs no reads.
  const content = should.beTrimmedString(args, "content");
  const title = should.beOptionalString(args, "title")?.trim() || undefined;
  const taskIdentifier = should.beOptionalString(args, "taskId")?.trim() || undefined;
  // Free-form like the validators they feed; only `cliType` is enumerated.
  const cliModel = should.beOptionalString(args, "cliModel")?.trim() || undefined;
  const cliEffort = should.beOptionalString(args, "cliEffort")?.trim() || undefined;
  const cliMode = should.beOptionalString(args, "cliMode")?.trim() || undefined;
  // Both pass straight through to `createThreadCore`, which owns every rule they obey.
  const projectAgentId = should.beOptionalId<"projectAgents">(args, "projectAgentId");
  const worktree = parseWorktreeSpec(args, "worktree");
  // Same guard and reason as `send_thread_message`: the mutation drops the flag for
  // prose, which would read back as a command that ran (OS-1582).
  const runtimeCommand = should.beOptionalBoolean(args, "runtimeCommand");
  if (runtimeCommand && !content.startsWith("/")) {
    throwInvalidParams("runtimeCommand requires content starting with '/', e.g. '/security-review'");
  }
  const subscribe = parseSubscribe(args);

  const target = await resolveSpawnTarget(ctx, apiKey, args);
  // A bare ref needs a project, which is why `projectId` is on the schema.
  const taskId = taskIdentifier ? await resolveTaskIdOrRef(ctx, apiKey, taskIdentifier, "taskId", getProjectId) : undefined;

  const shared = {
    profileId: target.profileId,
    pathId: target.pathId,
    cliType: target.cliType,
    content,
    ...(title === undefined ? {} : { title }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(cliModel === undefined ? {} : { cliModel }),
    ...(cliEffort === undefined ? {} : { cliEffort }),
    ...(cliMode === undefined ? {} : { cliMode }),
    // One object feeds both mutations, so both creation paths get these fields.
    ...(projectAgentId === undefined ? {} : { projectAgentId }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(runtimeCommand ? { runtimeCommand: true } : {}),
    // An agent's spawn carries on its thread's Automation rounds (docs/specs/automations.md#the-round-limit).
    ...(attributionToken ? { attributionToken } : {}),
    // The subscriber is the thread that token names, never sourceThreadId (docs/specs/thread-subscriptions.md#subscribing).
    ...(subscribe ? { subscribe } : {}),
    apiKey,
  };

  const threadId = target.addToGroup
    ? (
        await ctx.runMutation(api.cli.threads.groups.addThreadToGroup, {
          ...shared,
          ...target.addToGroup,
        })
      ).threadId
    : await ctx.runMutation(api.cli.threads.core.create, shared);

  const thread = await ctx.runQuery(api.cli.threads.summaries.getSummary, { threadId, apiKey });
  if (!thread) {
    // Unreachable: `createThreadCore` requires the CLI_THREAD this read does.
    throwInvalidParams("Thread was created but could not be read back");
  }

  return thread;
};

/** Event names for `subscribe` (docs/specs/thread-subscriptions.md); the subscriber is the caller's thread context. */
function parseSubscribe(args: Record<string, unknown>): ThreadSubscriptionEvent[] | undefined {
  const events = should.beOptionalStringArray(args, "subscribe");
  if (events === undefined) return undefined;
  if (events.length === 0) throwInvalidParams("subscribe must name at least one event");
  for (const event of events) {
    if (!(THREAD_SUBSCRIPTION_EVENTS as readonly string[]).includes(event)) {
      throwInvalidParams(`subscribe events must be ${THREAD_SUBSCRIPTION_EVENTS.join(", ")}`);
    }
  }
  return events as ThreadSubscriptionEvent[];
}

/** Stop a thread's subscriptions (docs/specs/thread-subscriptions.md). */
export const handleUnsubscribeThread: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const unsubscribed = await ctx.runMutation(api.cli.threads.subscriptions.unsubscribe, { threadId, apiKey });
  return { threadId, unsubscribed };
};

/** Answer another thread's open question as the caller's thread, which the request's context names (docs/specs/thread-subscriptions.md#answering). */
export const handleAnswerThreadQuestion: ToolHandler = async ({ ctx, apiKey, args, attributionToken }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const requestId = should.beString(args, "requestId");
  const answers = should.beOptionalStringArray(args, "answers");
  if (!answers?.length) throwInvalidParams("answers must hold one answer per question");
  await ctx.runMutation(api.cli.interactionRequests.answer, { threadId, requestId, answers, ...(attributionToken ? { attributionToken } : {}), apiKey });
  return { threadId, requestId, answered: true };
};

function beOptionalNonBlank(args: Record<string, unknown>, key: string): string | undefined {
  const value = should.beOptionalString(args, key)?.trim();
  if (value === "") {
    throwInvalidParams(`${key} must not be blank`);
  }
  return value;
}

/**
 * "Say something in that thread" (OS-1630) — closes the notify-back loop. Queues a
 * user message for the target's next run; it does not resume a paused agent.
 * `runtimeCommand` forwards the text to the runtime instead ("/compact").
 * Spec: `docs/specs/mcp-server.md`, `docs/specs/cli-runtime-commands.md`.
 */
export const handleSendThreadMessage: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const content = should.beTrimmedString(args, "content");
  const sentByThreadId = should.beOptionalId<"cliThreads">(args, "sourceThreadId");
  const runtimeCommand = should.beOptionalBoolean(args, "runtimeCommand");
  const steer = should.beOptionalBoolean(args, "steer");
  const sendAt = should.beOptionalIsoDateTimeWithZone(args, "sendAt");
  // Validated by `send` (strictSelection); only an omitted field is inherited (OS-1894).
  const cliModel = beOptionalNonBlank(args, "cliModel");
  const cliEffort = beOptionalNonBlank(args, "cliEffort");
  const cliMode = beOptionalNonBlank(args, "cliMode");
  const hasSelection = cliModel !== undefined || cliEffort !== undefined || cliMode !== undefined;

  // `send` silently drops the flag for non-slash content; here that would read as a
  // command that ran, which is the OS-1582 failure mode. Fail visibly instead.
  if (runtimeCommand && !content.startsWith("/")) {
    throwInvalidParams("runtimeCommand requires content starting with '/', e.g. '/compact'");
  }
  // Runtime commands are never steered (`send` drops the flag), so accepting the pair
  // would imply an injected command that cannot happen — the same failure mode.
  if (steer && runtimeCommand) {
    throwInvalidParams("steer cannot be combined with runtimeCommand");
  }
  // Claude Code applies a steered message's mode to the live run; the selection is next-run only.
  if (steer && hasSelection) {
    throwInvalidParams("steer cannot be combined with cliModel, cliEffort or cliMode");
  }

  const sentBy = sentByThreadId ? { kind: "thread" as const, threadId: sentByThreadId } : undefined;
  if (sendAt !== undefined) {
    // A scheduled message is plain text queued later (docs/specs/scheduled-thread-messages.md).
    if (runtimeCommand || steer) {
      throwInvalidParams("sendAt cannot be combined with runtimeCommand or steer");
    }
    if (hasSelection) {
      throwInvalidParams("sendAt cannot be combined with cliModel, cliEffort or cliMode");
    }
    const scheduledMessageId = await ctx.runMutation(api.cli.scheduledMessages.schedule, {
      threadId,
      content,
      sendAt,
      ...(sentBy ? { sentBy } : {}),
      apiKey,
    });
    return { scheduledMessageId, threadId, sendAt: new Date(sendAt).toISOString() };
  }

  const messageId = await ctx.runMutation(api.cli.messages.send, {
    threadId,
    content,
    ...(sentBy ? { sentBy } : {}),
    ...(runtimeCommand ? { runtimeCommand: true } : {}),
    ...(steer ? { steer: true } : {}),
    ...(cliModel === undefined ? {} : { cliModel }),
    ...(cliEffort === undefined ? {} : { cliEffort }),
    ...(cliMode === undefined ? {} : { cliMode }),
    // Fails on a value the runtime would drop, so what was asked is what runs.
    ...(hasSelection ? { strictSelection: true } : {}),
    apiKey,
  });

  // The message id is the only new fact; the thread's state is `get_thread`'s answer.
  return { messageId, threadId };
};

/**
 * Attach a task to a thread started without one (OS-1713); returns `get_thread`'s payload.
 * A bare ref resolves in the thread's project, never the connection's.
 */
export const handleAttachTaskToThread: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const thread = await ctx.runQuery(api.cli.threads.summaries.getSummary, { threadId, apiKey });
  if (!thread) {
    throwInvalidParams("Thread not found");
  }
  const taskId = await resolveTaskIdOrRef(ctx, apiKey, should.beTrimmedString(args, "taskId"), "taskId", async () => thread.projectId);
  await ctx.runMutation(api.cli.threads.core.attachTask, { threadId, taskId, apiKey });
  return ctx.runQuery(api.cli.threads.summaries.getSummary, { threadId, apiKey });
};

/** Attach a PR to an owned thread, attach-once; returns `get_thread`'s payload. */
export const handleAttachPullRequestToThread: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const pullRequest = should.beTrimmedString(args, "pullRequest");
  const { url } = await ctx.runMutation(api.cli.threads.core.attachPullRequest, { threadId, pullRequest, apiKey });
  const thread = await ctx.runQuery(api.cli.threads.summaries.getSummary, { threadId, apiKey });
  return { ...thread, pullRequestReaderUrl: url };
};

/** Attach an Issue to an owned thread, attach-once; returns `get_thread`'s payload. */
export const handleAttachIssueToThread: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const issue = should.beTrimmedString(args, "issue");
  const { url } = await ctx.runMutation(api.cli.threads.core.attachIssue, { threadId, issue, apiKey });
  const thread = await ctx.runQuery(api.cli.threads.summaries.getSummary, { threadId, apiKey });
  return { ...thread, issueReaderUrl: url };
};

export const handleMarkThreadDone: ToolHandler = async ({ ctx, apiKey, args }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const done = should.beOptionalBoolean(args, "done") ?? true;
  await ctx.runMutation(done ? api.cli.threads.core.markDone : api.cli.threads.core.markNotDone, { threadId, apiKey });
  return { threadId };
};

/** Stop an owned thread's run with the Stop button's treatment (OS-2875). */
export const handleStopThread: ToolHandler = async ({ ctx, apiKey, args, attributionToken }) => {
  const threadId = should.beId<"cliThreads">(args, "threadId");
  const stoppedByThreadId = should.beOptionalId<"cliThreads">(args, "sourceThreadId");
  await ctx.runMutation(api.cli.threads.runControl.cancelProcessing, {
    threadId,
    apiKey,
    // Names the stopping thread to its subscriptions when sourceThreadId is left out (docs/specs/thread-subscriptions.md).
    ...(attributionToken ? { attributionToken } : {}),
    ...(stoppedByThreadId ? { stoppedBy: { kind: "thread" as const, threadId: stoppedByThreadId } } : {}),
  });
  return { threadId };
};
