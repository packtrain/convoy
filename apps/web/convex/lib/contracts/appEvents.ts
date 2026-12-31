import { v, type Infer } from "convex/values";
import { attributionValidator } from "./attribution";
import { statusValidator } from "./validators";
import { automationRoundsValidator, checksFailedPayloadValidator } from "./automations";

const taskSubjectValidator = v.object({ kind: v.literal("task"), id: v.id("tasks") });
const threadSubjectValidator = v.object({ kind: v.literal("thread"), id: v.id("cliThreads") });
const pullRequestSubjectValidator = v.object({ kind: v.literal("pull_request"), id: v.id("integrationPullRequests") });
const issueSubjectValidator = v.object({ kind: v.literal("issue"), id: v.id("integrationIssues") });
const automationSubjectValidator = v.object({ kind: v.literal("automation"), id: v.id("automations") });
const artifactSubjectValidator = v.object({ kind: v.literal("artifact"), id: v.id("artifacts") });
const commitSubjectValidator = v.object({ kind: v.literal("commit"), repositoryId: v.id("integrationRepositories"), sha: v.string() });

const connectionEventSubjectValidator = v.object({ kind: v.literal("connection_event"), id: v.id("connectorEvents") });

/** The subjects a notification can be about, one member per kind. A commit event and a connection's notify nobody, so their subjects are their events' own. */
export const eventSubjectValidator = v.union(
  taskSubjectValidator,
  threadSubjectValidator,
  pullRequestSubjectValidator,
  issueSubjectValidator,
  automationSubjectValidator,
  artifactSubjectValidator
);

const common = {
  // Optional so future system-originated events (automations, schedulers) fit.
  actorUserId: v.optional(v.id("users")),
  // Set when the actor's agent did it (docs/specs/agent-attribution.md).
  attribution: v.optional(attributionValidator),
  projectId: v.optional(v.id("projects")),
  // What must be handled once: ingest drops an event whose key a stored event holds (docs/specs/internal-event-bus.md#event-keys).
  key: v.optional(v.string()),
  // Stamped by `emitEvents`; coalescing keeps the newer write's row (OS-3089). Optional for jobs scheduled before it.
  emittedAt: v.optional(v.number()),
};
// Per-kind bases so an impossible pairing (a thread event with a task
// subject) is rejected at compile and validation time.
const taskBase = { ...common, subject: taskSubjectValidator };
const threadBase = { ...common, subject: threadSubjectValidator };
const pullRequestBase = { ...common, subject: pullRequestSubjectValidator };
const issueBase = { ...common, subject: issueSubjectValidator };
const automationBase = { ...common, subject: automationSubjectValidator };
const artifactBase = { ...common, subject: artifactSubjectValidator };
const commitBase = { ...common, subject: commitSubjectValidator };
const connectionEventBase = { ...common, subject: connectionEventSubjectValidator };

// The run's assistant message: the fan-out reads its tail for the
// notification's reply excerpt. Optional — some wind-down paths (browser
// cancel) have no meaningful message.
const threadLifecyclePayload = v.object({
  messageId: v.optional(v.id("cliMessages")),
  /** Another thread's agent stopped the run (OS-2875): the notification reads as a stop. */
  stoppedByAgent: v.optional(v.literal(true)),
  /** A stop, not a crash, and the thread that asked for it, if any (docs/specs/thread-subscriptions.md). */
  stopped: v.optional(v.literal(true)),
  stoppedByThreadId: v.optional(v.id("cliThreads")),
  /** A person stopped it in the app; an API caller without a thread context is unknown, not a person. */
  stoppedByUser: v.optional(v.literal(true)),
});

/**
 * The bus event union — one member per type, ids and literals only (handlers load
 * docs for anything richer). Transient transport, strictly separate from
 * `taskActivityLogs`. See docs/specs/internal-event-bus.md.
 *
 * Adding a type = one union member here + one emit call at the producer.
 */
export const appEventValidator = v.union(
  // A task Create a task made carries the run's rounds, since no thread made it (docs/specs/automations.md#the-round-limit).
  v.object({ ...taskBase, type: v.literal("task.created"), payload: v.object({ automationRounds: v.optional(automationRoundsValidator) }) }),
  v.object({
    ...taskBase,
    type: v.literal("task.status_changed"),
    payload: v.object({
      oldStatus: v.optional(statusValidator),
      newStatus: statusValidator,
    }),
  }),
  v.object({
    ...taskBase,
    type: v.literal("task.assignee_changed"),
    payload: v.object({
      oldAssigneeId: v.optional(v.id("users")),
      newAssigneeId: v.optional(v.id("users")),
    }),
  }),
  v.object({ ...taskBase, type: v.literal("task.deleted"), payload: v.object({}) }),
  v.object({ ...taskBase, type: v.literal("task.archived"), payload: v.object({}) }),
  v.object({
    ...taskBase,
    type: v.literal("task.comment_added"),
    payload: v.object({ commentId: v.id("taskComments") }),
  }),
  // Thread lifecycle (OS-1243): every transition into a terminal thread status
  // emits. CLI-driven transitions carry no actor (the CLI authenticates as the
  // owner — an actor would self-suppress the only recipient); browser-driven
  // ones (cancel, delete) set the actor so fan-out mutes them.
  v.object({ ...threadBase, type: v.literal("thread.completed"), payload: threadLifecyclePayload }),
  v.object({ ...threadBase, type: v.literal("thread.failed"), payload: threadLifecyclePayload }),
  v.object({
    ...threadBase,
    type: v.literal("thread.waiting_input"),
    // The request the run waits on; absent when the run itself ended awaiting input.
    payload: threadLifecyclePayload.extend({ interactionRequestId: v.optional(v.id("cliInteractionRequests")) }),
  }),
  // GitHub transitions the sync sees as it writes the stored row (docs/specs/automations.md#github-transitions).
  v.object({ ...pullRequestBase, type: v.literal("pull_request.opened"), payload: v.object({}) }),
  v.object({ ...pullRequestBase, type: v.literal("pull_request.merged"), payload: v.object({}) }),
  // Closed without merging.
  v.object({ ...pullRequestBase, type: v.literal("pull_request.closed"), payload: v.object({}) }),
  v.object({ ...issueBase, type: v.literal("issue.opened"), payload: v.object({}) }),
  // Completed or not planned.
  v.object({ ...issueBase, type: v.literal("issue.closed"), payload: v.object({}) }),
  // One event per label the stored row gained, by name.
  v.object({ ...issueBase, type: v.literal("issue.labeled"), payload: v.object({ label: v.string() }) }),
  // A branch's head has failed checks, read from GitHub after a check's webhook (docs/specs/automations.md#checks-failed-on-a-branch).
  v.object({ ...commitBase, type: v.literal("commit.checks_failed"), payload: checksFailedPayloadValidator }),
  // Something happened in a connected service (docs/specs/connectors.md#events).
  v.object({ ...connectionEventBase, type: v.literal("connection.event"), payload: v.object({}) }),
  // The run limit paused it after `runs` runs; the Acting user is who it ran as then (docs/specs/automations.md#the-run-limit).
  v.object({ ...automationBase, type: v.literal("automation.paused"), payload: v.object({ runs: v.number(), actingUserId: v.id("users") }) }),
  // The first run skipped because Create a task's List is archived or deleted (docs/specs/automations.md#a-list-an-automation-uses-is-archived-or-deleted).
  v.object({ ...automationBase, type: v.literal("automation.list_unavailable"), payload: v.object({ actingUserId: v.id("users") }) }),
  // A comment or reply on a project artifact (docs/specs/notifications.md#artifact-comments).
  v.object({ ...artifactBase, type: v.literal("artifact.commented"), payload: v.object({ commentId: v.id("artifactComments") }) })
);

export type AppEvent = Infer<typeof appEventValidator>;
export type AppEventType = AppEvent["type"];
export type AppEventOf<T extends AppEventType> = Extract<AppEvent, { type: T }>;
