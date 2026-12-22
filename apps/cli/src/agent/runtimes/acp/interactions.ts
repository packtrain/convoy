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

/** What the agent's Always allow covers, for the card to say; undefined when not known. */
export type AlwaysAllowScope = (toolCall: AcpPermissionRequest["toolCall"]) => string | undefined;

/** The card's title names the agent, so it never falls back to Claude's; its buttons are the agent's options, in order. */
export function acpApprovalPayload(request: AcpPermissionRequest, label: string, alwaysAllowScope?: AlwaysAllowScope) {
  const { toolCall, options } = request;
  const scope = options.some((option) => option.kind === "allow_always") ? alwaysAllowScope?.(toolCall) : undefined;
  const input: Record<string, unknown> = isRecord(toolCall.rawInput) ? toolCall.rawInput
    : toolCall.kind === "edit" && typeof toolCall.rawInput === "string" ? { diff: toolCall.rawInput } : {};
  const locations = Array.isArray(toolCall.locations) ? toolCall.locations.map((entry) => isRecord(entry) ? getString(entry.path) : undefined) : [];
  const location = locations[0];
  const editPaths = [...new Set([...locations, input.file_path, input.fileName, input.path].filter((path): path is string => !!getString(path)))];
  const toolName = getString(toolCall.title) ?? getString(toolCall.kind) ?? "a tool";
  const title =
    toolCall.kind === "execute" ? `${label} wants to run a command` : toolCall.kind === "edit" ? `${label} wants to edit a file` : `${label} wants to use ${toolName}`;
  return {
    toolName,
    title,
    inputJson: JSON.stringify({ ...input, ...(location ? { file_path: location } : {}) }),
    ...(toolCall.kind === "edit" ? { editPaths } : {}),
    ...(scope ? { description: scope } : {}),
    availableDecisions: options.map((option) => ({ label: option.name || option.optionId, ...(option.kind === "allow_once" ? { primary: true } : {}) })),
  };
}

const HOST_ACTION_DECISIONS = [{ label: "Allow once", primary: true }, { label: "Deny" }];

export function createAcpInteractions(options: {
  bridge?: InteractionBridge;
  signal: AbortSignal;
  /** Ask to approve; otherwise (Act) each request gets `allow_once`, else `allow_always`. */
  askUser: boolean;
  label: string;
  alwaysAllowScope?: AlwaysAllowScope;
}) {
  const pending = new Map<string, AbortController>();
  let promptOpen = false;

  /** The card's chosen `decisionIndex`; undefined when the run, a Stop or the prompt's end settled it. */
  const ask = async (payload: Record<string, unknown>): Promise<number | undefined> => {
    const { bridge, signal } = options;
    if (!bridge || signal.aborted) return undefined;
    const requestId = randomUUID();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    pending.set(requestId, controller);
    try {
      const text = await bridge.request({ requestId, kind: "tool-approval", payloadJson: JSON.stringify(payload) }, controller.signal);
      // A Stop or the prompt's end in the meantime wins over the answer.
      if (controller.signal.aborted || !pending.has(requestId)) return undefined;
      let response: unknown;
      try {
        response = JSON.parse(text);
      } catch {
        response = null;
      }
      const index = isRecord(response) ? response.decisionIndex : undefined;
      return typeof index === "number" && Number.isInteger(index) ? index : undefined;
    } catch {
      // Still pending means the run, not the agent, ended the request.
      if (pending.has(requestId)) bridge.cancel(requestId, { abandoned: true, reason: "run ended" });
      return undefined;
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
      if (!options.askUser) return selectAcpOptionByKind(request.options, ACP_DECISION_KINDS.allow);
      const index = await ask(acpApprovalPayload(request, options.label, options.alwaysAllowScope));
      return selected(index === undefined ? undefined : request.options[index]);
    },

    /** Whether a host write or command may run. Act: yes. Ask to approve: on its own card, always, so the card shows what runs (OS-3232). */
    async authorizeHostAction(action: { kind: "edit" | "execute"; summary: string; input: Record<string, unknown>; description?: string }): Promise<boolean> {
      if (!promptOpen || options.signal.aborted) return false;
      if (!options.askUser) return true;
      const title = action.kind === "execute" ? `${options.label} wants to run a command` : `${options.label} wants to write a file`;
      const index = await ask({
        toolName: action.summary,
        title,
        inputJson: JSON.stringify(action.input),
        ...(action.description ? { description: action.description } : {}),
        availableDecisions: HOST_ACTION_DECISIONS,
      });
      return index === 0;
    },
  };
}
