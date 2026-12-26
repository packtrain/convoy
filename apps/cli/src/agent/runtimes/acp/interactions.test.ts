import { describe, expect, it, vi } from "vitest";
import type { InteractionBridge, InteractionRequestInput } from "../contracts.js";
import type { AcpPermissionRequest } from "./client.js";
import { acpApprovalPayload, createAcpInteractions } from "./interactions.js";

// Copilot CLI 1.0.129 shapes (docs/specs/cli-acp-runtime.md#permissions); allow_always first proves the kind order.
const command: AcpPermissionRequest = {
  sessionId: "s",
  toolCall: { toolCallId: "call_1", title: "printf hi > a.txt", kind: "execute", status: "pending", rawInput: { command: "printf hi > a.txt", commands: ["printf"] } },
  options: [
    { optionId: "always-id", kind: "allow_always", name: "Always allow" },
    { optionId: "once-id", kind: "allow_once", name: "Allow once" },
    { optionId: "deny-id", kind: "reject_once", name: "Deny" },
  ],
};
const edit: AcpPermissionRequest = {
  sessionId: "s",
  toolCall: { toolCallId: "call_2", title: "Update file", kind: "edit", status: "pending", rawInput: { fileName: "/w/a.txt", diff: "-a\n+b" }, locations: [{ path: "/w/a.txt" }] },
  options: [{ optionId: "deny-id", kind: "reject_once", name: "Deny" }],
};

const cancelled = { outcome: { outcome: "cancelled" } };
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } });

/** A bridge whose requests wait until the test answers them. */
function fakeBridge() {
  const requests: Array<InteractionRequestInput & { payload: Record<string, unknown>; answer: (json: string) => void }> = [];
  const bridge: InteractionBridge = {
    request: (input, signal) =>
      new Promise<string>((resolve, reject) => {
        requests.push({ ...input, payload: JSON.parse(input.payloadJson) as Record<string, unknown>, answer: resolve });
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    cancel: vi.fn(),
  };
  return { bridge, requests };
}

const create = (askUser: boolean, bridge?: InteractionBridge, signal = new AbortController().signal) => {
  const interactions = createAcpInteractions({ bridge, signal, askUser, label: "Copilot" });
  interactions.startPrompt();
  return interactions;
};

describe("createAcpInteractions", () => {
  it("in Act, picks the one-time option over always, and cancels when no allow option is offered", async () => {
    const { bridge, requests } = fakeBridge();
    const act = create(false, bridge);
    expect(await act.onRequestPermission(command)).toEqual(selected("once-id"));
    expect(await act.onRequestPermission({ ...command, options: [command.options[0]!] })).toEqual(selected("always-id"));
    expect(await act.onRequestPermission(edit)).toEqual(cancelled);
    expect(requests).toEqual([]);
  });

  it("in Ask to approve, shows the agent's own options in order and answers with the one picked", async () => {
    const { bridge, requests } = fakeBridge();
    const ask = create(true, bridge);
    for (const [decisionIndex, optionId] of [[0, "always-id"], [1, "once-id"], [2, "deny-id"]] as const) {
      const reply = ask.onRequestPermission(command);
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const [request] = requests.splice(0);
      expect(request!.kind).toBe("tool-approval");
      expect(request!.payload).toMatchObject({
        title: "Copilot wants to run a command",
        toolName: "printf hi > a.txt",
        availableDecisions: [{ label: "Always allow" }, { label: "Allow once", primary: true }, { label: "Deny" }],
      });
      expect(JSON.parse(request!.payload.inputJson as string)).toMatchObject({ command: "printf hi > a.txt" });
      request!.answer(JSON.stringify({ decisionIndex }));
      expect(await reply).toEqual(selected(optionId));
    }
  });

  it("names an edit's file, and cancels an answer outside the offered options", async () => {
    const { bridge, requests } = fakeBridge();
    const ask = create(true, bridge);
    const diff = "*** Begin Patch\n*** Delete File: a.txt\n*** End Patch";
    const payload = acpApprovalPayload({ ...edit, toolCall: { ...edit.toolCall, rawInput: diff } }, "Copilot");
    expect(JSON.parse(payload.inputJson)).toEqual({ file_path: "/w/a.txt", diff });
    for (const response of [{ decisionIndex: 1 }, { decisionIndex: -1 }, { decision: "allow" }]) {
      const reply = ask.onRequestPermission({
        ...edit,
        toolCall: { ...edit.toolCall, rawInput: { file_path: "/w/other.txt", diff: "-a\n+b" } },
      });
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      const [request] = requests.splice(0);
      expect(request!.payload).toMatchObject({ title: "Copilot wants to edit a file", availableDecisions: [{ label: "Deny" }] });
      expect(JSON.parse(request!.payload.inputJson as string)).toMatchObject({ file_path: "/w/a.txt" });
      expect(request!.payload.editPaths).toEqual(["/w/a.txt", "/w/other.txt"]);
      request!.answer(JSON.stringify(response));
      expect(await reply).toEqual(cancelled);
    }
  });

  it("cancels an answer that arrives in the same turn as Stop", async () => {
    const { bridge, requests } = fakeBridge();
    const stop = new AbortController();
    const reply = create(true, bridge, stop.signal).onRequestPermission(command);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    requests[0]!.answer(JSON.stringify({ decisionIndex: 1 }));
    stop.abort();
    expect(await reply).toEqual(cancelled);
  });

  it("cancels without a bridge or options in Ask to approve, before the prompt, and after the run is abandoned", async () => {
    expect(await create(true).onRequestPermission(command)).toEqual(cancelled);
    // A card with no options could never be answered.
    const { bridge, requests } = fakeBridge();
    const noOptions = create(true, bridge);
    expect(await noOptions.onRequestPermission({ ...command, options: [] })).toEqual(cancelled);
    expect(requests).toEqual([]);
    expect(noOptions.pendingCount()).toBe(0);
    const early = createAcpInteractions({ signal: new AbortController().signal, askUser: false, label: "Copilot" });
    expect(await early.onRequestPermission(command)).toEqual(cancelled);
    const stopped = new AbortController();
    const interactions = create(false, undefined, stopped.signal);
    stopped.abort();
    expect(await interactions.onRequestPermission(command)).toEqual(cancelled);
  });

  it("withdraws an open card when the prompt ends, and abandons it when the run stops", async () => {
    const { bridge, requests } = fakeBridge();
    const ended = create(true, bridge);
    const withdrawn = ended.onRequestPermission(command);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    ended.endPrompt();
    expect(await withdrawn).toEqual(cancelled);
    expect(bridge.cancel).toHaveBeenLastCalledWith(requests[0]!.requestId, { abandoned: false, reason: "prompt ended" });
    expect(await ended.onRequestPermission(command)).toEqual(cancelled);

    const stop = new AbortController();
    const running = create(true, bridge, stop.signal);
    const abandoned = running.onRequestPermission(command);
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    stop.abort();
    expect(await abandoned).toEqual(cancelled);
    expect(bridge.cancel).toHaveBeenLastCalledWith(requests[1]!.requestId, { abandoned: true, reason: "run ended" });
    expect(running.pendingCount()).toBe(0);
  });
});
