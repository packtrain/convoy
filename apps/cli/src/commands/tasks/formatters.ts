import { api } from "../../convex/_generated/api.js";
import type { FunctionReturnType } from "convex/server";
import { WEEKDAY_FLAGS, type RecurrenceRule } from "./parsers.js";
import { MANAGED_RUNTIME_LABELS, type KeyRuntime } from "../../lib/config/credentials/validators.js";

type TaskCore = NonNullable<FunctionReturnType<typeof api.tasks.core.getById>>;
type TaskCommentPage = FunctionReturnType<typeof api.tasks.comments.listByTask>;
export type TaskCommentSummary = TaskCommentPage["page"][number];
export type TaskArtifactSummary = FunctionReturnType<typeof api.artifacts.artifacts.listTaskArtifactsByTask>[number];
export type TaskExternalLinkSummary = TaskCore["externalLinks"][number];
export type AgentThreadWorkSummary = NonNullable<TaskCore["agentThreadWork"]>[number];

export type TaskRecurrenceSummary = NonNullable<TaskCore["recurrence"]>;

export function formatTaskSummaryLine(task: {
  refId: string;
  name: string;
  status: string;
  priority: string;
  _id: string;
  recurrence?: TaskRecurrenceSummary;
}): string {
  const marker = task.recurrence ? ` [recurring: ${formatRecurrence(task.recurrence)}]` : "";
  return `${task.refId.padEnd(10)} ${task.status.padEnd(12)} ${task.priority.padEnd(8)} ${task.name} (${task._id})${marker}`;
}

/** An ISO time, "paused", or "stopped" while the task is closed or archived. */
export function formatNextSlot(recurrence: { paused: boolean; pauseReason?: "inactive" | null; nextFireAt: number | null }): string {
  if (recurrence.paused) return recurrence.pauseReason === "inactive" ? "paused after 60 days without a visit" : "paused";
  return recurrence.nextFireAt === null ? "stopped" : new Date(recurrence.nextFireAt).toISOString();
}

type Recurrence = NonNullable<FunctionReturnType<typeof api.tasks.recurrences.core.get>>;
type LastRun = NonNullable<Recurrence["lastRun"]>;

type Missing = NonNullable<Extract<LastRun, { outcome: "skipped" }>["missing"]>;

// Mirrors `MISSING_TEXT` in apps/web/components/blocks/tasks/recurrence/recurrence-next.tsx.
const MISSING_TEXT: Record<Missing, (actingUser: Recurrence["actingUser"]) => string> = {
  acting_user: (actingUser) => (actingUser.isMember ? "the Acting user had left" : `${actingUser.name} is no longer in this project`),
  cli_profile: () => "the CLI profile is gone",
  agent: () => "the agent is gone",
  worktree: () => "the path can no longer hold a worktree",
  workflow: () => "the workflow is gone",
  workflow_invalid: () => "the workflow cannot run",
};

// Mirrors `SKIP_TEXT` in apps/web/components/blocks/tasks/recurrence/recurrence-next.tsx.
const SKIP_REASON_TEXT: Record<Extract<LastRun, { outcome: "skipped" }>["reason"], (lastRun: LastRun, actingUser: Recurrence["actingUser"]) => string> = {
  late: () => "spawner was late",
  previous_open: (lastRun) => `${lastRun.occurrenceRefId ?? "the last occurrence"} is still open`,
  // Skips stored before slice 7 name nothing, and meant the Acting user.
  unavailable: (lastRun, actingUser) => MISSING_TEXT[("missing" in lastRun && lastRun.missing) || "acting_user"](actingUser),
};

/** "created WEB-3, slot <iso>" or "skipped, WEB-3 is still open, slot <iso>"; "none" before the first slot. */
export function formatLastRun(recurrence: Pick<Recurrence, "lastRun" | "actingUser" | "skippedSinceSpawn">): string {
  const { lastRun, skippedSinceSpawn } = recurrence;
  // Older servers return neither field.
  if (!lastRun) return "none";
  const slot = new Date(lastRun.slotAt).toISOString();
  if (lastRun.outcome === "precheck") return `precheck ${lastRun.precheck}${lastRun.message ? `: ${lastRun.message}` : ""}, slot ${slot}`;
  const text =
    lastRun.outcome === "created"
      ? `created ${lastRun.occurrenceRefId ?? "an occurrence"}${lastRun.precheck ? `, precheck ${lastRun.precheck}` : ""}`
      : `skipped, ${SKIP_REASON_TEXT[lastRun.reason](lastRun, recurrence.actingUser)}`;
  return `${text}, slot ${slot}${skippedSinceSpawn > 0 ? ` (${skippedSinceSpawn} skipped since the last occurrence)` : ""}`;
}

/** "laptop · /code/convoy, as Alice", with a note once the profile is gone; null when no thread starts. Older servers return no field. */
export function formatRunsOn(
  recurrence: Pick<Recurrence, "startThread" | "thread" | "actingUser"> & { agentGone?: boolean; backgroundThread?: boolean }
): string | null {
  const { thread } = recurrence;
  if (!recurrence.startThread || !thread) return null;
  const worktree = thread.workspace === "worktree" ? " · new worktree" : "";
  // Older servers return no `workflow` or `backgroundThread`; a Workflow run ignores the latter.
  const workflow = thread.workflow ? ` · workflow ${thread.workflow.name ?? "that was deleted"}` : recurrence.backgroundThread ? " · background thread" : "";
  const runsOn = `${thread.profileName ?? "a deleted CLI profile"} · ${thread.path ?? "a removed path"}${worktree}${workflow}, as ${recurrence.actingUser.name}`;
  if (!thread.available) return `${runsOn}: the CLI profile is gone, pass --profile-id and --path-id`;
  if (thread.workflow?.gone) return `${runsOn}: the workflow is gone, pass --workflow or --no-workflow`;
  // Older servers return no `agentGone`.
  return recurrence.agentGone ? `${runsOn}: the agent is gone, set another with \`tasks update --delegate-to-agent\`` : runsOn;
}

/** "Sprint (SPRINT)", with a note once the List is gone; null under the task. Older servers return no field. */
export function formatTargetList(recurrence: Pick<Recurrence, "targetList">): string | null {
  const list = recurrence.targetList;
  if (!list) return null;
  if (!list.gone) return `${list.name} (${list.ref})`;
  const fallback = "occurrences go to the default List";
  return list.name ? `${list.name} (${list.ref}), archived: ${fallback}` : `a deleted List: ${fallback}`;
}

const RECURRENCE_UNIT_FLAGS: Record<RecurrenceRule["unit"], string> = { hour: "h", day: "d", week: "w", month: "mo", year: "y" };

/** A rule in `recurrence set` flag terms, e.g. "every 1w on mon,thu at 09:00 Europe/Berlin, paused". */
export function formatRecurrence({ rule, timezone, paused }: { rule: RecurrenceRule; timezone: string; paused: boolean }): string {
  const parts = [`every ${rule.every}${RECURRENCE_UNIT_FLAGS[rule.unit]}`];
  if (rule.unit === "week") parts.push(`on ${[...rule.weekdays].sort().map((day) => WEEKDAY_FLAGS[day]).join(",")}`);
  if (rule.unit === "month") parts.push(`on day ${rule.dayOfMonth}`);
  if (rule.unit === "year") parts.push(`on month ${rule.month + 1} day ${rule.dayOfMonth}`);
  if (rule.unit !== "hour") parts.push(`at ${rule.time}`);
  parts.push(timezone);
  return `${parts.join(" ")}${paused ? ", paused" : ""}`;
}

export function formatExternalLinkLine(link: TaskExternalLinkSummary): string {
  const label = (() => {
    switch (link.kind) {
      case "commit":
        return `${link.sha.slice(0, 7)}${link.title ? ` ${link.title}` : ""}`;
      case "branch":
        return link.name;
      case "pull_request":
        return link.title ?? link.identifier ?? link.url;
      default:
        return link.title ?? link.url;
    }
  })();
  const url = "url" in link ? link.url : undefined;
  const urlSuffix = url !== undefined && url !== label ? ` ${url}` : "";
  return `[${link.kind}] ${label} (${link.id})${urlSuffix}`;
}

/** Where an artifact lives, for text output: its task, or the project and who sees it. */
export function formatArtifactPlacement(artifact: Pick<TaskArtifactSummary, "taskId" | "visibility" | "folderId">): string {
  if (artifact.taskId) return `Task ID: ${artifact.taskId}`;
  const folder = artifact.folderId ? ` in folder ${artifact.folderId}` : "";
  return artifact.visibility === "private" ? `Private project artifact${folder}: only you and your agents see it` : `Team project artifact${folder}`;
}

export function formatArtifactSummaryLine(artifact: TaskArtifactSummary): string {
  const runIdSuffix = artifact.runId ? ` runId=${artifact.runId}` : "";
  const privateSuffix = artifact.visibility === "private" ? " private" : "";
  const folderSuffix = artifact.folderId ? ` folder=${artifact.folderId}` : "";
  return `${artifact.name} (${artifact._id}) [${artifact.fileName}]${privateSuffix}${runIdSuffix}${folderSuffix}`;
}

/**
 * One CLI run on the task, from the task's denormalized summary — so this covers
 * every user's threads, not just the caller's. `threads get`/`threads send` take
 * the id.
 */
export function formatAgentThreadWorkLine(entry: AgentThreadWorkSummary): string {
  const agentSuffix = entry.agentName ? ` via ${entry.agentName}` : "";
  return `[${entry.status}] ${entry.threadTitle} (${entry.threadId}) ${entry.cliType} ${entry.userName}${agentSuffix}`;
}

/**
 * "Reviewer for Alex": the Project agent, else the model, else the runtime (docs/specs/agent-attribution.md#display).
 * The CLI has no model labels, so it prints the model id; threads run only the managed runtimes.
 */
function formatAuthor({ authorName, attribution }: TaskCommentSummary): string {
  if (!attribution) return authorName;
  const agent = attribution.kind === "mcpClient"
    ? attribution.clientName ?? "MCP client"
    : attribution.agent?.name ?? attribution.model ?? MANAGED_RUNTIME_LABELS[attribution.cliType as KeyRuntime] ?? attribution.cliType;
  return `${agent} for ${authorName}`;
}

export function formatCommentSummaryLine(comment: TaskCommentSummary): string {
  const createdAt = new Date(comment.createdAt).toISOString();
  const editedSuffix = comment.isEdited ? " (edited)" : "";
  const content = comment.content.replace(/\s+/g, " ").trim();
  return `${formatAuthor(comment)} at ${createdAt}${editedSuffix}: ${content}`;
}
