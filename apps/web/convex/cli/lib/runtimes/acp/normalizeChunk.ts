import type { CliNormalizedEvent } from "@/convex/lib/contracts/validators";
import { getFiniteNumber, isRecord } from "@/lib/type-guards";
import type { RawCliChunk } from "../contracts";
import { planProgressEvent, type PlanProgressStep } from "../shared/planProgress";

/**
 * Agent Client Protocol chunks → CLI events. Protocol only: agent quirks come in
 * through the tool adapter. Chunk contract: docs/specs/cli-antigravity-runtime.md.
 */

/** How one tool update renders. `errorText` turns any tool update into an error. */
export type AcpToolView = {
  toolName: string;
  input: unknown;
  output: unknown;
  errorText?: string;
};

export type AcpToolAdapter = (update: Record<string, unknown>) => AcpToolView;

const DELTA_UPDATES = new Map<string, "text-delta" | "reasoning-delta">([
  ["agent_message_chunk", "text-delta"],
  ["agent_thought_chunk", "reasoning-delta"],
]);

/** Known updates with nothing to render in this slice. */
const SILENT_UPDATES = new Set([
  "user_message_chunk",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
]);

const PLAN_STATUSES = new Map<unknown, PlanProgressStep["status"]>([
  ["pending", "pending"],
  ["in_progress", "in-progress"],
  ["completed", "completed"],
]);

/** A standard `plan` update is the whole list each time; an unknown status reads as pending. */
function acpPlanEvent(update: Record<string, unknown>): CliNormalizedEvent | null {
  const entries = Array.isArray(update.entries) ? update.entries : [];
  return planProgressEvent(
    entries.flatMap((entry) =>
      isRecord(entry) && typeof entry.content === "string" ? [{ text: entry.content.trim(), status: PLAN_STATUSES.get(entry.status) ?? "pending" }] : []
    )
  );
}

const STOP_REASON_WARNINGS = new Map([
  ["refusal", "The agent refused to continue."],
  ["max_tokens", "The agent stopped at its output token limit."],
  ["max_turn_requests", "The agent stopped at its limit of model requests for one turn."],
]);

function parse(data: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(data);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function getString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function unknownEvent(chunk: RawCliChunk, reason: string): CliNormalizedEvent {
  return { kind: "unknown", reason, rawType: chunk.type, rawData: chunk.data };
}

function silent(payload: Record<string, unknown>, sessionId?: string): CliNormalizedEvent {
  return { kind: "metadata", ...(sessionId ? { sessionId } : {}), otherJson: JSON.stringify(payload) };
}

/** Text of a tool update's `content` blocks. */
export function acpContentText(update: Record<string, unknown>): string {
  if (!Array.isArray(update.content)) return "";
  return update.content
    .map((entry) => (isRecord(entry) && isRecord(entry.content) ? getString(entry.content.text) ?? "" : ""))
    .join("");
}

/**
 * Convoy-run terminals the runner embedded as text (`_meta["convoy/terminal"]`): undefined when there are none,
 * else the exit to show, a failing one first. Spec: docs/specs/cli-acp-runtime.md#host-files-and-terminals.
 */
export function acpHostedTerminal(update: Record<string, unknown>): { exit?: { exitCode?: number; signal?: string } } | undefined {
  if (!Array.isArray(update.content)) return undefined;
  let hosted = false;
  const exits: Array<{ exitCode?: number; signal?: string }> = [];
  for (const entry of update.content) {
    const terminal = isRecord(entry) && isRecord(entry._meta) ? entry._meta["convoy/terminal"] : undefined;
    if (!isRecord(terminal)) continue;
    hosted = true;
    if (isRecord(terminal.exitStatus)) exits.push({ exitCode: getFiniteNumber(terminal.exitStatus.exitCode), signal: getString(terminal.exitStatus.signal) });
  }
  if (!hosted) return undefined;
  const failing = exits.find((exit) => acpExitError(exit, "") !== undefined);
  return { exit: failing ?? exits.at(-1) };
}

/** A command's failure as an error row's text: a non-zero code or a signal, then its output. */
export function acpExitError(exit: { exitCode?: number; signal?: string }, output: string): string | undefined {
  const reason =
    exit.exitCode !== undefined ? (exit.exitCode !== 0 ? `Command exited with code ${exit.exitCode}.` : undefined) : exit.signal ? `Command was killed by ${exit.signal}.` : undefined;
  if (!reason) return undefined;
  const shown = output.trimEnd();
  return `${reason}${shown ? `\n\n${shown}` : ""}`;
}

export const defaultAcpTool: AcpToolAdapter = (update) => {
  const exit = acpHostedTerminal(update)?.exit;
  const exitText = exit && acpExitError(exit, acpContentText(update));
  const errorText = update.status === "failed" ? exitText ?? (acpContentText(update) || "Tool failed.") : exitText;
  return {
    toolName: getString(update.title) ?? getString(update.kind) ?? "Tool",
    input: update.rawInput ?? {},
    output: update.rawOutput ?? acpContentText(update),
    ...(errorText !== undefined ? { errorText } : {}),
  };
};

function normalizeToolUpdate(update: Record<string, unknown>, adapter: AcpToolAdapter): CliNormalizedEvent {
  const toolCallId = getString(update.toolCallId);
  const status = getString(update.status);
  const view = adapter(update);
  if (update.sessionUpdate === "tool_call") {
    return { kind: "tool-input", toolCallId, toolName: view.toolName, inputJson: JSON.stringify(view.input) };
  }
  if (status === "failed" || view.errorText !== undefined) {
    return { kind: "tool-error", toolCallId, errorText: view.errorText ?? "Tool failed." };
  }
  if (status === "completed") {
    return { kind: "tool-output", toolCallId, outputJson: JSON.stringify(view.output ?? "") };
  }
  return silent({ event: "tool_call_update", status: status ?? null });
}

/** `plans`: map standard plan updates to the thread's plan; off for Antigravity, whose spec keeps them silent. */
export function normalizeAcpChunk(chunk: RawCliChunk, adapter: AcpToolAdapter = defaultAcpTool, options: { plans?: boolean } = {}): CliNormalizedEvent {
  const data = parse(chunk.data);
  if (!data) return unknownEvent(chunk, "unparseable-acp-chunk");
  const sessionId = getString(data.sessionId);

  switch (chunk.type) {
    case "convoy/acp_session":
      return silent({ event: chunk.type, agentVersion: data.agentVersion ?? null }, sessionId);
    case "convoy/acp_text":
      return { kind: "text", text: getString(data.text) ?? "" };
    case "convoy/acp_reasoning":
      return { kind: "reasoning", text: getString(data.text) ?? "" };
    case "convoy/acp_prompt_result": {
      const stopReason = getString(data.stopReason) ?? "end_turn";
      const warning = STOP_REASON_WARNINGS.get(stopReason);
      return warning
        ? { kind: "warning", code: `acp-${stopReason}`, message: warning }
        : silent({ event: chunk.type, stopReason, usage: data.usage ?? null }, sessionId);
    }
    case "session/update": {
      const update = isRecord(data.update) ? data.update : {};
      const kind = getString(update.sessionUpdate) ?? "";
      const delta = DELTA_UPDATES.get(kind);
      if (delta) {
        const content = isRecord(update.content) ? update.content : {};
        return { kind: delta, text: getString(content.text) ?? "" };
      }
      if (kind === "tool_call" || kind === "tool_call_update") return normalizeToolUpdate(update, adapter);
      if (kind === "plan" && options.plans) {
        const plan = acpPlanEvent(update);
        if (plan) return plan;
      }
      if (kind === "usage_update") {
        // `used` is the tokens in context, `size` the window.
        const usedTokens = getFiniteNumber(update.used) ?? 0;
        const maxTokens = getFiniteNumber(update.size) ?? 0;
        if (usedTokens > 0 && maxTokens > 0) return { kind: "context-window", usedTokens, maxTokens };
      }
      if (SILENT_UPDATES.has(kind) || kind === "usage_update") return silent({ event: kind }, sessionId);
      return unknownEvent(chunk, "unrecognized-acp-update");
    }
    default:
      return unknownEvent(chunk, "unrecognized-acp-chunk");
  }
}

/** Live message and thought chunks; the closed segment's `convoy/acp_*` chunk supersedes them. */
export function isAcpEphemeralChunk(chunk: RawCliChunk): boolean {
  if (chunk.type !== "session/update") return false;
  const update = parse(chunk.data)?.update;
  return isRecord(update) && DELTA_UPDATES.has(getString(update.sessionUpdate) ?? "");
}

export function getAcpContinuationIdFromIncomingChunks(chunks: RawCliChunk[]): string | null {
  for (const chunk of chunks) {
    if (chunk.type !== "convoy/acp_session") continue;
    const sessionId = getString(parse(chunk.data)?.sessionId);
    if (sessionId) return sessionId;
  }
  return null;
}
