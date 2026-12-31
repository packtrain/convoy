/**
 * @vitest-environment jsdom
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "@/convex/_generated/dataModel";
import type { Editor } from "@tiptap/core";
import { QuickThreadDialog } from "./index";

// Real ThreadComposer and TipTap editor; only Convex is faked. The mocked composer
// in quick-thread-dialog.test.tsx can't show where focus really lands.
const { queryResults, mutations } = vi.hoisted(() => ({ queryResults: new Map<string, unknown>(), mutations: new Map<string, (args: unknown) => unknown>() }));

vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useQueries: () => ({}),
  useMutation: (ref: FunctionReference<"mutation">) => Object.assign((args: unknown) => mutations.get(getFunctionName(ref))?.(args), { withOptimisticUpdate: () => vi.fn() }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : queryResults.get(getFunctionName(ref))),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useConvex: () => ({ query: vi.fn() }),
}));

vi.mock("@/lib/authz/use-project-permissions", () => ({
  useProjectPermissions: () => ({ canUseThreads: true, isLoading: false }),
}));

const PROFILES = [
  {
    _id: "profile_1",
    name: "Laptop",
    isOnline: true,
    availableClis: [{ cliType: "claude-code" }],
    paths: [{ id: "path_1", path: "/tmp/project", label: "project" }],
  },
];

function renderDialog() {
  // StrictMode like `next dev`: its effect double-invoke detaches and re-attaches the editor DOM.
  const element = () => (
    <StrictMode>
      <QuickThreadDialog organizationId={"org_1" as Id<"organizations">} organizationSlug="contoso" projectAlias="OS" />
    </StrictMode>
  );
  const view = render(element());
  return { rerender: () => view.rerender(element()) };
}

function editor() {
  return document.querySelector<HTMLElement>('[data-thread-composer-editor="true"]');
}

describe("QuickThreadDialog focus with the real composer", () => {
  beforeEach(() => {
    queryResults.clear();
    mutations.clear();
    queryResults.set("projects/core:getByAlias", { _id: "project_1", alias: "OS" });
    queryResults.set("cli/profiles:listRuntimeCatalogs", []);
    queryResults.set("agents/projectAgents:listByProject", []);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  test("focuses the editor when profiles are already loaded", async () => {
    queryResults.set("cli/profiles:listByProject", PROFILES);
    renderDialog();
    fireEvent.keyDown(document.body, { key: "N", shiftKey: true });

    await waitFor(() => expect(editor()?.getAttribute("contenteditable")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
  });

  test("focuses the editor when profiles load after the dialog opens", async () => {
    const { rerender } = renderDialog();
    fireEvent.keyDown(document.body, { key: "N", shiftKey: true });
    await waitFor(() => expect(editor()?.getAttribute("contenteditable")).toBe("false"));
    // Radix's default would land on the first pill and open its card.
    expect(document.activeElement?.tagName).not.toBe("BUTTON");

    queryResults.set("cli/profiles:listByProject", PROFILES);
    act(() => rerender());

    await waitFor(() => expect(editor()?.getAttribute("contenteditable")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  // OS-3446. Closest: the first test, which stops at the focus. Only here are the draft, its hook and the editor all real.
  test.each([
    ["an empty draft takes the agent's prompt", "", "Review the diff"],
    ["typed text stays", "Look at auth ", "Look at auth "],
  ])("@@a: picks the agent and keeps the focus: %s", async (_, typed, expected) => {
    Range.prototype.getClientRects = () => [new DOMRect()] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    queryResults.set("cli/profiles:listByProject", PROFILES);
    queryResults.set("agents/projectAgents:listByProject", [
      { _id: "agent_1", name: "Reviewer", appearance: { color: "#888888" }, automation: { enabled: true, prompt: { displayContent: "Review the diff" } } },
    ]);
    let finishUpload!: () => void;
    const create = vi.fn<(args: unknown) => string>(() => "thread_1");
    mutations.set("cli/messages:generateMessageAttachmentUploadUrl", () => new Promise((resolve) => { finishUpload = () => resolve("https://upload"); }));
    mutations.set("cli/messages:registerPendingUploadedAttachment", () => "https://files/s1");
    mutations.set("cli/threads/core:create", create);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "https://upload" ? Response.json({ storageId: "s1" }) : { ok: true, blob: async () => new Blob(["x"]) })));
    URL.createObjectURL = () => "blob:waiting";
    URL.revokeObjectURL = () => {};
    renderDialog();
    fireEvent.keyDown(document.body, { key: "N", shiftKey: true });
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    // CR OS-3446 round 1 #1: a file that is still uploading is in no draft yet.
    fireEvent.change(screen.getByRole("dialog").querySelector('input[type="file"]')!, { target: { files: [new File(["x"], "waiting.txt", { type: "text/plain" })] } });
    await screen.findByText("waiting.txt");
    await waitFor(() => expect(finishUpload).toBeDefined());
    const text = () => (editor() as (HTMLElement & { editor?: Editor }) | null)?.editor?.getText();
    act(() => void (editor() as HTMLElement & { editor: Editor }).editor.commands.insertContent([...(typed ? [{ type: "text", text: typed }] : []), { type: "text", text: "@@a:rev" }]));
    await screen.findByRole("button", { name: /Reviewer.*Set agent/ });
    fireEvent.keyDown(editor()!, { key: "Enter" });
    await screen.findByRole("button", { name: "Agent: Reviewer" });
    await waitFor(() => expect(text()).toBe(expected));
    await waitFor(() => expect(document.activeElement).toBe(editor()));
    // Nothing was sent, and the file goes with the next Send.
    expect(create).not.toHaveBeenCalled();
    await act(async () => finishUpload());
    await waitFor(() => {
      fireEvent.keyDown(editor()!, { key: "Enter" });
      expect(create).toHaveBeenCalledWith(expect.objectContaining({ content: expected.trim(), projectAgentId: "agent_1", attachments: [expect.objectContaining({ storageId: "s1" })] }));
    });
  });
});
