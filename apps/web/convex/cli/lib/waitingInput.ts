import type { CliNormalizedEvent } from "../../lib/contracts/validators";
import type { Doc } from "../../_generated/dataModel";
import { isRecord } from "@/lib/type-guards";
import type { AgentQuestion } from "./validators";

const NORMALIZED_TOOL_NAME = "askuserquestion";
const EXIT_PLAN_MODE_TOOL_NAME = "ExitPlanMode";

function normalizeToolName(value: string): string {
  return value.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function isAskUserQuestionToolName(value: unknown): boolean {
  return (
    typeof value === "string" &&
    normalizeToolName(value) === NORMALIZED_TOOL_NAME
  );
}

function hasValidAskUserQuestionInput(input: unknown): boolean {
  if (!isRecord(input)) {
    return false;
  }

  const questions = input.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    return false;
  }

  return questions.every((question) => {
    if (!isRecord(question)) {
      return false;
    }

    if (typeof question.question !== "string" || question.question.length === 0) {
      return false;
    }

    if (!Array.isArray(question.options) || question.options.length === 0) {
      return false;
    }

    return question.options.some(
      (option) => isRecord(option) && typeof option.label === "string"
    );
  });
}

function hasValidExitPlanModeInput(input: unknown): boolean {
  if (!isRecord(input)) {
    return false;
  }

  const plan = input.plan;
  return typeof plan === "string" && plan.trim().length > 0;
}

function isExitPlanModeToolName(value: unknown): boolean {
  return value === EXIT_PLAN_MODE_TOOL_NAME;
}

function parseInputJson(inputJson: string): unknown {
  try {
    return JSON.parse(inputJson);
  } catch {
    return undefined;
  }
}

/**
 * Scan normalized events for a tool-input + tool-error pair where the tool
 * is AskUserQuestion or ExitPlanMode with valid input.
 *
 * This indicates the agent is waiting for user input.
 */
export function hasAwaitingUserInputTool(
  events: CliNormalizedEvent[]
): boolean {
  const toolInputById = new Map<string, { toolName: string; input: unknown }>();

  for (const event of events) {
    if (event.kind === "tool-input") {
      if (!event.toolCallId) continue;
      toolInputById.set(event.toolCallId, {
        toolName: event.toolName,
        input: parseInputJson(event.inputJson),
      });
      continue;
    }

    if (event.kind !== "tool-error") {
      continue;
    }

    if (!event.toolCallId) continue;
    const toolInput = toolInputById.get(event.toolCallId);
    if (!toolInput) {
      continue;
    }

    if (
      isAskUserQuestionToolName(toolInput.toolName) &&
      hasValidAskUserQuestionInput(toolInput.input)
    ) {
      return true;
    }

    if (
      isExitPlanModeToolName(toolInput.toolName) &&
      hasValidExitPlanModeInput(toolInput.input)
    ) {
      return true;
    }
  }

  return false;
}

/** The key a runtime reads an answer by: the provider's question ID, else the question's text. */
export function agentQuestionKey(question: AgentQuestion): string {
  return question.id ?? question.question;
}

/** Whether `text` is one of the question's option labels, or several joined with ", ". A label may hold ", " itself. */
export function isOptionSelection(question: AgentQuestion, text: string): boolean {
  return question.options.some(({ label }) =>
    text === label || (question.multiSelect && text.startsWith(`${label}, `) && isOptionSelection(question, text.slice(label.length + 2)))
  );
}

/**
 * The questions another thread's agent may read and answer, or null when the request needs a person: approvals,
 * secrets, MCP elicitations, which Codex also uses for MCP tool approvals, and questions or options an answer
 * can't tell apart (docs/specs/thread-subscriptions.md#which-waits-are-questions).
 */
export function parseAgentQuestions(request: Pick<Doc<"cliInteractionRequests">, "kind" | "payloadJson">): AgentQuestion[] | null {
  if (request.kind !== "question") return null;
  const payload = parseInputJson(request.payloadJson);
  if (!isRecord(payload) || payload.elicitation === true) return null;
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) return null;
  const questions: AgentQuestion[] = [];
  for (const raw of payload.questions) {
    if (!isRecord(raw) || typeof raw.question !== "string" || raw.question.trim() === "" || raw.isSecret === true) return null;
    const options = Array.isArray(raw.options) ? raw.options.filter(isRecord) : [];
    questions.push({
      ...(typeof raw.id === "string" ? { id: raw.id } : {}),
      ...(typeof raw.header === "string" && raw.header.trim() ? { header: raw.header } : {}),
      question: raw.question,
      options: options.flatMap((option) =>
        typeof option.label === "string" && option.label
          ? [{ label: option.label, ...(typeof option.description === "string" && option.description ? { description: option.description } : {}) }]
          : []
      ),
      multiSelect: raw.multiSelect === true,
      allowsOther: raw.isOther !== false,
    });
  }
  const hasRepeats = (values: string[]) => new Set(values).size < values.length;
  if (hasRepeats(questions.map(agentQuestionKey))) return null;
  if (questions.some((question) => hasRepeats(question.options.map((option) => option.label)))) return null;
  return questions;
}

/** False only for a question the run doesn't stop for (Codex's async ones). */
export function isBlockingInteraction(payloadJson: string): boolean {
  try {
    const payload: unknown = JSON.parse(payloadJson);
    return typeof payload !== "object" || payload === null ||
      !("isBlocking" in payload) || payload.isBlocking !== false;
  } catch {
    return true;
  }
}
