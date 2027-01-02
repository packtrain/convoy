/**
 * @vitest-environment jsdom
 */
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { AgentFilesSections, AgentMemorySection } from "./agent-file-section";

const useQueryMock = vi.hoisted(() => vi.fn());
const editMock = vi.hoisted(() => vi.fn());

const oneShotQueryMock = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({ useQuery: useQueryMock, useMutation: () => editMock, useConvex: () => ({ query: oneShotQueryMock }) }));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    agents: {
      agentFiles: { readForProjectAgent: "read", listForProjectAgent: "list", editForProjectAgent: "edit", readForAgent: "readTemplate", listForAgent: "listTemplate", editForAgent: "editTemplate" },
    },
  },
}));
vi.mock("@/lib/errors", () => ({ showConvexErrorToast: vi.fn() }));
const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { success: toastSuccess } }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function MockMdxEditor({ value, onChange, ariaLabel }: { value: string; onChange: (value: string) => void; ariaLabel?: string }) {
      // The real editor publishes the markdown it was given, on mount and on every new value.
      useEffect(() => onChange(value), [value]); // eslint-disable-line react-hooks/exhaustive-deps
      // `contentEditable` stands in for MDXEditor's editable area, which the section focuses.
      return <textarea aria-label="File content" contentEditable suppressContentEditableWarning data-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />;
    },
}));

const projectAgentId = "project_agent_1" as Id<"projectAgents">;
const threadAttribution = {
  kind: "thread" as const,
  projectId: "project_1" as Id<"projects">,
  threadId: "thread_1" as Id<"cliThreads">,
  messageId: "message_1" as Id<"cliMessages">,
  cliType: "claude-code" as const,
  agent: { projectAgentId, name: "Reviewer", color: "#22c55e" },
};

describe("AgentMemorySection", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    editMock.mockReset();
    toastSuccess.mockReset();
  });

  test("shows the memory, its size against the cap, and who changed it last", () => {
    useQueryMock.mockReturnValue({
      path: "MEMORY.md",
      content: "- Ana owns billing",
      bytes: 18,
      updatedAt: Date.now(),
      updatedByName: "Ana",
      updatedAttribution: threadAttribution,
    });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing");
    expect(screen.getByText("18 B of 16 KB")).toBeTruthy();
    expect(screen.getByText("Reviewer for Ana")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);

    // A member's own change names them, with their card.
    cleanup();
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0, updatedAt: Date.now(), updatedBy: "user_1", updatedByName: "Ana" });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);
    expect(screen.getByRole("button", { name: "Ana" })).toBeTruthy();
  });

  test("saving overwrites MEMORY.md with a write edit", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Deploys go through #releases" } });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));

    await waitFor(() =>
      expect(editMock).toHaveBeenCalledWith({
        projectAgentId,
        edits: [{ op: "write", path: "MEMORY.md", content: "- Deploys go through #releases" }],
      })
    );
  });

  test("a thread's write shows live while the draft is untouched, and Save stays disabled", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    const { rerender } = render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- Deploys go through #releases", bytes: 49 });
    rerender(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing\n- Deploys go through #releases");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
    expect(screen.queryByText(/Memory changed since you started editing/)).toBeNull();
  });

  test("a thread's write during an edit keeps the edit, warns, and Discard drops it", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    const { rerender } = render(<AgentMemorySection owner={{ projectAgentId }} canManage />);
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Bo owns billing" } });

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- New", bytes: 24 });
    rerender(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Bo owns billing");
    expect(screen.getByText(/Memory changed since you started editing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing\n- New");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("Discard shows only while there is an edit, and puts back the saved file", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Bo owns billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing");
    expect(screen.queryByRole("button", { name: "Discard" })).toBeNull();
    // Discard unmounts itself, so focus goes back to the editor.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("File content")));
  });

  test("the wide view keeps the byte count, Discard and Save, and focus returns to its editor", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    fireEvent.click(screen.getByRole("button", { name: "Open memory editor wide view" }));
    const wide = screen.getByRole("dialog", { name: "Memory" });
    const editor = () => within(wide).getByLabelText("File content");
    fireEvent.change(editor(), { target: { value: "- Bo owns all billing" } });
    expect(within(wide).getByText("21 B of 16 KB")).toBeTruthy();

    fireEvent.click(within(wide).getByRole("button", { name: "Discard" }));
    expect(editor()).toHaveProperty("value", "- Ana owns billing");

    fireEvent.change(editor(), { target: { value: "- Bo owns all billing" } });
    fireEvent.click(within(wide).getByRole("button", { name: "Save memory" }));
    await waitFor(() =>
      expect(editMock).toHaveBeenCalledWith({ projectAgentId, edits: [{ op: "write", path: "MEMORY.md", content: "- Bo owns all billing" }] })
    );
    await waitFor(() => expect(document.activeElement).toBe(editor()));
  });

  test("over the cap, the section says how much to remove", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage />);

    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "x".repeat(16 * 1024 + 1) } });

    expect(screen.getByRole("status").textContent).toBe("Memory is over 16 KB. Remove 1 byte to save.");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("the editor is named after its section", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    render(<AgentMemorySection owner={{ agentId: "agent_1" as Id<"agents"> }} canManage />);

    expect(screen.getByLabelText("File content").dataset.label).toBe("Starting memory");
  });

  test("a save confirms with a toast, named after the section", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    const { unmount } = render(<AgentMemorySection owner={{ projectAgentId }} canManage />);
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Ana owns billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Memory saved"));
    // Save disables itself, so focus goes back to the editor.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("File content")));
    unmount();

    render(<AgentMemorySection owner={{ agentId: "agent_1" as Id<"agents"> }} canManage />);
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Ana owns billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Save starting memory" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith("Starting memory saved"));
  });

  test("a template's memory is its starting memory, read and saved through the template functions", async () => {
    const agentId = "agent_1" as Id<"agents">;
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentMemorySection owner={{ agentId }} canManage />);

    expect(useQueryMock).toHaveBeenCalledWith("readTemplate", { agentId, path: "MEMORY.md" });
    expect(useQueryMock).toHaveBeenCalledWith("read", "skip");
    expect(screen.getByText(/Facts a copy starts with/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Deploys go through #releases" } });
    fireEvent.click(screen.getByRole("button", { name: "Save starting memory" }));

    await waitFor(() => expect(editMock).toHaveBeenCalledWith({ agentId, edits: [{ op: "write", path: "MEMORY.md", content: "- Deploys go through #releases" }] }));
  });

  test("viewers get no save action", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "x", bytes: 1 });
    render(<AgentMemorySection owner={{ projectAgentId }} canManage={false} />);

    expect(screen.queryByRole("button", { name: "Save memory" })).toBeNull();
    // Reading a long file in the wide view needs no write access.
    fireEvent.click(screen.getByRole("button", { name: "Open memory editor wide view" }));
    const wide = screen.getByRole("dialog", { name: "Memory" });
    expect(within(wide).getByLabelText("File content")).toHaveProperty("value", "x");
    expect(within(wide).queryByRole("button", { name: "Save memory" })).toBeNull();
  });
});

describe("AgentFilesSections", () => {
  const summaries = [
    { path: "MEMORY.md", bytes: 0 },
    { path: "notes.md", bytes: 4 },
    { path: "runbooks/release.md", bytes: 9, heading: "Release" },
  ];
  const memory = { path: "MEMORY.md", content: "", bytes: 0 };
  const prompt = { editor: <textarea aria-label="Prompt" />, dirty: false };

  /** Memory and the list answer by query name; the skipped twin of each answers `undefined`. */
  function serve(files: unknown = summaries, memoryFile: unknown = memory) {
    useQueryMock.mockImplementation((name: string, args: unknown) => {
      if (args === "skip") return undefined;
      return name === "list" || name === "listTemplate" ? files : memoryFile;
    });
  }

  const content = () => screen.getByRole("textbox", { name: "File content" });
  const row = (name: RegExp) => screen.getByRole("button", { name });

  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    editMock.mockReset();
    oneShotQueryMock.mockReset();
    toastSuccess.mockReset();
  });

  test("lists Prompt, Memory and the other files in one column, and opens on the prompt", () => {
    serve();
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);

    const list = screen.getByRole("navigation", { name: "Agent files" });
    expect(within(list).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "PromptAGENTS.md",
      "MemoryMEMORY.md",
      "New file",
      "notes.md",
      "Delete notes.md",
      "runbooks/release.md",
      "Delete runbooks/release.md",
    ]);
    expect(row(/^Prompt/).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeTruthy();
    // Memory stays mounted, so its draft survives a switch, but only the open file shows.
    expect(screen.queryByRole("textbox", { name: "File content" })).toBeNull();
    fireEvent.click(row(/^Memory/));
    expect(content()).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "Prompt" })).toBeNull();
  });

  test("a dot marks the prompt, the memory and an open file while each has unsaved edits", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    const { rerender } = render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    expect(screen.queryAllByText("Unsaved changes")).toHaveLength(0);

    rerender(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={{ ...prompt, dirty: true }} />);
    expect(within(row(/^Prompt/)).getByText("Unsaved changes")).toBeTruthy();

    fireEvent.click(row(/^Memory/));
    fireEvent.change(content(), { target: { value: "- Ana owns billing" } });
    expect(within(row(/^Memory/)).getByText("Unsaved changes")).toBeTruthy();

    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));
    fireEvent.change(content(), { target: { value: "changed" } });
    expect(within(row(/^notes\.md/)).getByText("Unsaved changes")).toBeTruthy();
  });

  test("a template names its memory Starting memory, and its files say what projects get", () => {
    serve([]);
    render(<AgentFilesSections owner={{ agentId: "agent_1" as Id<"agents"> }} canManage prompt={prompt} />);

    expect(row(/^Starting memory/)).toBeTruthy();
    // With no files, the list says what one is for; agents write only to copies, so it promises no agent-written files.
    expect(screen.getByText("Runbooks and checklists every copy starts with.")).toBeTruthy();
  });

  test("reads a file once, when it opens, and shows it with its path in place of a dialog", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "runbooks/release.md", content: "# Release", bytes: 9 });
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);

    expect(useQueryMock).toHaveBeenCalledWith("list", { projectAgentId });
    expect(oneShotQueryMock).not.toHaveBeenCalled();
    fireEvent.click(row(/^runbooks\/release\.md/));

    await waitFor(() => expect(content()).toHaveProperty("value", "# Release"));
    expect(oneShotQueryMock).toHaveBeenCalledWith("read", { projectAgentId, path: "runbooks/release.md" });
    expect(screen.getByRole("textbox", { name: "Path" })).toHaveProperty("value", "runbooks/release.md");
    expect(screen.getByText("Files the agent reads on demand. Use / to put a file in a folder, like runbooks/release.md.")).toBeTruthy();
  });

  test("a path cannot take Memory's, a reserved name or another file's, in any case", async () => {
    serve();
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    const path = await screen.findByRole("textbox", { name: "Path" });

    for (const [typed, message] of [
      ["memory.md", "MEMORY.md has its own section on this page. Choose another path."],
      ["agents.md", "AGENTS.md is reserved. Choose another path."],
      ["notes.md", "A file with this path already exists"],
      ["runbooks/", "Include a file name in the path, like runbooks/release.md"],
    ]) {
      fireEvent.change(path, { target: { value: typed } });
      fireEvent.click(screen.getByRole("button", { name: "Save file" }));
      expect(screen.getByText(message)).toBeTruthy();
    }
    expect(editMock).not.toHaveBeenCalled();
  });

  test("a new file saves as a write, confirms with the owner's toast, and stays open under its path", async () => {
    serve();
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFilesSections owner={{ agentId: "agent_1" as Id<"agents"> }} canManage prompt={prompt} />);

    fireEvent.click(screen.getByRole("button", { name: "New file" }));
    fireEvent.change(await screen.findByRole("textbox", { name: "Path" }), { target: { value: "new.md" } });
    fireEvent.change(content(), { target: { value: "fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));

    await waitFor(() => expect(editMock).toHaveBeenCalledWith({ agentId: "agent_1", edits: [{ op: "write", path: "new.md", content: "fresh" }] }));
    expect(toastSuccess).toHaveBeenCalledWith("File saved. Workspaces get it when they update.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save file" })).toHaveProperty("disabled", true));
    expect(content()).toHaveProperty("value", "fresh");
  });

  test("a rename saves as a move, so the server's reserved-path guard applies, then writes changed content", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));

    fireEvent.change(screen.getByRole("textbox", { name: "Path" }), { target: { value: "kept.md" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "move", path: "notes.md", newPath: "kept.md" }] }));

    // The saved file is the new starting point: an edit now writes kept.md in place.
    fireEvent.change(content(), { target: { value: "changed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "write", path: "kept.md", content: "changed" }] }));

    fireEvent.change(screen.getByRole("textbox", { name: "Path" }), { target: { value: "moved.md" } });
    fireEvent.change(content(), { target: { value: "moved" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));
    await waitFor(() =>
      expect(editMock).toHaveBeenLastCalledWith({
        projectAgentId,
        edits: [
          { op: "move", path: "kept.md", newPath: "moved.md" },
          { op: "write", path: "moved.md", content: "moved" },
        ],
      })
    );
  });

  test("a failed save keeps the draft open", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    editMock.mockRejectedValue(new Error("nope"));
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));

    fireEvent.change(content(), { target: { value: "draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Save file" })).toHaveProperty("disabled", false));
    expect(content()).toHaveProperty("value", "draft");
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  test("each file's row deletes it after asking; deleting the open file goes back to the prompt", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);

    // No need to open a file to delete it.
    fireEvent.click(screen.getByRole("button", { name: "Delete runbooks/release.md" }));
    expect(await screen.findByText("Delete runbooks/release.md?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(editMock).toHaveBeenCalledWith({ projectAgentId, edits: [{ op: "delete", path: "runbooks/release.md" }] }));
    expect(toastSuccess).toHaveBeenCalledWith("File deleted");
    expect(row(/^Prompt/).getAttribute("aria-current")).toBe("true");

    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));
    // The open file's header has no delete of its own.
    expect(within(screen.getByRole("navigation", { name: "Agent files" })).getByRole("button", { name: "Delete notes.md" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Delete notes.md" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Delete notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "delete", path: "notes.md" }] }));
    await waitFor(() => expect(row(/^Prompt/).getAttribute("aria-current")).toBe("true"));
  });

  test("leaving a file with unsaved edits asks first; Keep editing stays, Discard moves on", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));
    fireEvent.change(content(), { target: { value: "draft" } });

    fireEvent.click(row(/^Prompt/));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    expect(content()).toHaveProperty("value", "draft");

    fireEvent.click(row(/^Prompt/));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(row(/^Prompt/).getAttribute("aria-current")).toBe("true"));
  });

  test("viewers open files read-only, with no new file, rename, save or delete", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    render(<AgentFilesSections owner={{ projectAgentId }} canManage={false} />);

    // A viewer's page shows the prompt above, so the list starts at Memory.
    expect(row(/^Memory/).getAttribute("aria-current")).toBe("true");
    expect(screen.queryByRole("button", { name: "New file" })).toBeNull();
    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));
    expect(screen.getByRole("textbox", { name: "Path" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "Save file" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete notes.md" })).toBeNull();
  });

  test("shows skeleton rows for the files while they load, and no Files group without access", () => {
    // `undefined` while loading; `serve` would read it as "use the default".
    useQueryMock.mockImplementation((name: string, args: unknown) => (args === "skip" || name === "list" ? undefined : memory));
    const { rerender } = render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    expect(screen.getByLabelText("Loading files")).toBeTruthy();

    serve(null);
    rerender(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />);
    expect(screen.queryByLabelText("Loading files")).toBeNull();
    expect(screen.queryByText("Files")).toBeNull();
  });

  test("reports an unsaved memory or file edit to the page, and shows the page's leave confirm", async () => {
    serve();
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep" });
    const onDirtyChange = vi.fn();
    const leaveGuard = { blockedHref: null as string | null, push: vi.fn(), reload: vi.fn(), stay: vi.fn(), leave: vi.fn() };
    const { rerender } = render(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} onDirtyChange={onDirtyChange} leaveGuard={leaveGuard} />);

    expect(screen.getByText("Agent files")).toBeTruthy();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(row(/^Memory/));
    fireEvent.change(content(), { target: { value: "- Ana owns billing" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "keep"));
    fireEvent.change(content(), { target: { value: "draft" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    rerender(<AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} onDirtyChange={onDirtyChange} leaveGuard={{ ...leaveGuard, blockedHref: "/o/acme/OS/settings/agents" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(leaveGuard.leave).toHaveBeenCalled();
  });

  // The pages mock these sections, so this is where the real Save buttons sit inside an agent form.
  test("inside the agent form, saving the memory or a file never submits the form", async () => {
    serve([{ path: "notes.md", bytes: 5 }]);
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "notes" });
    editMock.mockResolvedValue({ ok: true });
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <AgentFilesSections owner={{ projectAgentId }} canManage prompt={prompt} />
      </form>
    );

    fireEvent.click(row(/^Memory/));
    fireEvent.change(content(), { target: { value: "- Ana owns billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    fireEvent.click(row(/^notes\.md/));
    await waitFor(() => expect(content()).toHaveProperty("value", "notes"));
    fireEvent.change(content(), { target: { value: "more notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save file" }));
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(2));

    expect(onSubmit).not.toHaveBeenCalled();
  });
});
