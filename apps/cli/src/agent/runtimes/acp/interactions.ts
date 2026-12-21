import { randomUUID } from "node:crypto";
import { isRecord } from "../../sdk/adapters/adapter-interface.js";
import type { InteractionBridge } from "../contracts.js";
import { ACP_PERMISSION_CANCELLED, type AcpPermissionOption, type AcpPermissionReply, type AcpPermissionRequest } from "./client.js";

/** ACP permission requests ↔ web approval cards. Spec: docs/specs/cli-acp-runtime.md#permissions. */

/** Web decision → option kinds to try, nearest first. Anything else is `cancelled`. Antigravity's cards use it too. */
export const ACP_DECISION_KINDS: Record<string, string[]> = {
  allow: ["allow_once", "allow_always"],
  "allow-always": ["allow_always", "allow_once"],
  deny: ["reject_once", "reject_always"],
};

function getString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

const selected = (option: AcpPermissionOption | undefined): AcpPermissionReply =>
  option ? { outcome: { outcome: "selected", optionId: option.optionId } } : ACP_PERMISSION_CANCELLED;

/** The option of the first kind offered, as the agent's own id; `cancelled` when none is. */
export function selectAcpOptionByKind(options: AcpPermissionOption[], kinds: string[] | undefined): AcpPermissionReply {
  return selected(kinds?.map((kind) => options.find((entry) => entry.kind === kind)).find(Boolean));
}

/** The card's title names the agent, so it never falls back to Claude's; its buttons are the agent's options, in order. */
export function acpApprovalPayload(request: AcpPermissionRequest, label: string) {
  const { toolCall, options } = request;
  const input = isRecord(toolCall.rawInput) ? toolCall.rawInput : {};
  const location = Array.isArray(toolCall.locations) && isRecord(toolCall.locations[0]) ? getString(toolCall.locations[0].path) : undefined;
  const command = getString(input.command);
  const toolName = getString(toolCall.title) ?? getString(toolCall.kind) ?? "a tool";
  const title =
    toolCall.kind === "execute" ? `${label} wants to run a command` : toolCall.kind === "edit" ? `${label} wants to edit a file` : `${label} wants to use ${toolName}`;
  return {
    toolName,
    title,
    inputJson: JSON.stringify({ ...(command ? { command } : {}), ...(location ? { file_path: location } : {}), ...input }),
    availableDecisions: options.map((option) => ({ label: option.name || option.optionId })),
  };
}

export function createAcpInteractions(options: {
  bridge?: InteractionBridge;
  signal: AbortSignal;
  /** Ask to approve; otherwise (Act) each request gets `allow_once`, else `allow_always`. */
  askUser: boolean;
  label: string;
}) {
  const pending = new Map<string, AbortController>();
  let promptOpen = false;

  const ask = async (request: AcpPermissionRequest): Promise<AcpPermissionReply> => {
    const { bridge, signal } = options;
    if (!bridge || signal.aborted) return ACP_PERMISSION_CANCELLED;
    const requestId = randomUUID();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    pending.set(requestId, controller);
    try {
      const payloadJson = JSON.stringify(acpApprovalPayload(request, options.label));
      const text = await bridge.request({ requestId, kind: "tool-approval", payloadJson }, controller.signal);
      // A Stop or the prompt's end in the meantime wins over the answer.
      if (controller.signal.aborted || !pending.has(requestId)) return ACP_PERMISSION_CANCELLED;
      let response: unknown;
      try {
        response = JSON.parse(text);
      } catch {
        response = null;
      }
      const index = isRecord(response) ? response.decisionIndex : undefined;
      return selected(typeof index === "number" && Number.isInteger(index) ? request.options[index] : undefined);
    } catch {
      // Still pending means the run, not the agent, ended the request.
      if (pending.has(requestId)) bridge.cancel(requestId, { abandoned: true, reason: "run ended" });
      return ACP_PERMISSION_CANCELLED;
    } finally {
      pending.delete(requestId);
      signal.removeEventListener("abort", abort);
    }
  };

  return {
    pendingCount: () => pending.size,

    startPrompt(): void {
      promptOpen = true;
    },

    /** The prompt answered: requests still open are withdrawn, not abandoned. */
    endPrompt(): void {
      promptOpen = false;
      if (options.signal.aborted) return;
      for (const [requestId, controller] of pending) {
        pending.delete(requestId);
        options.bridge?.cancel(requestId, { abandoned: false, reason: "prompt ended" });
        controller.abort();
      }
    },

    async onRequestPermission(request: AcpPermissionRequest): Promise<AcpPermissionReply> {
      // No options means no answer to give: never a card nobody can answer.
      if (!promptOpen || options.signal.aborted || request.options.length === 0) return ACP_PERMISSION_CANCELLED;
      return options.askUser ? ask(request) : selectAcpOptionByKind(request.options, ACP_DECISION_KINDS.allow);
    },
  };
}
