/**
 * @vitest-environment jsdom
 */
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { AgentFilesSections, AgentMemorySection, AgentOtherFilesSection } from "./agent-file-section";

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
// The dialog hands back the file the person typed, `saved.md` unless the test sets another path.
const dialogResult = vi.hoisted(() => ({ file: { path: "saved.md", content: "saved" } }));
vi.mock("@/components/blocks/organization/settings/skills/skill-file-dialog", () => ({
  SkillFileDialog: ({
    file,
    takenPaths,
    sectionPaths = [],
    reservedPaths = [],
    readOnly,
    onSave,
  }: {
    file: SkillFile | null;
    takenPaths: string[];
    sectionPaths?: string[];
    reservedPaths?: string[];
    readOnly?: boolean;
    onSave: (file: SkillFile) => void;
  }) => (
    <div data-testid="file-dialog" data-taken={takenPaths.join(",")} data-section={sectionPaths.join(",")} data-reserved={reservedPaths.join(",")} data-read-only={String(Boolean(readOnly))}>
      {file?.content}
      <button type="button" onClick={() => onSave(dialogResult.file)}>
        Save from dialog
      </button>
    </div>
  ),
}));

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
    expect(screen.getByText("Starting memory")).toBeTruthy();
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

describe("AgentOtherFilesSection", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    editMock.mockReset();
    oneShotQueryMock.mockReset();
    toastSuccess.mockReset();
    dialogResult.file = { path: "saved.md", content: "saved" };
  });

  test("a template's files say what projects get, and each save or delete confirms with a toast", async () => {
    useQueryMock.mockReturnValue(summaries);
    editMock.mockResolvedValue({ ok: true });
    render(<AgentOtherFilesSection owner={{ agentId: "agent_1" as Id<"agents"> }} canManage />);

    expect(screen.getByText("Files every project gets on install. Updating a copy overwrites them; files only the project has are kept.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("File saved. Projects get it when they update."));

    fireEvent.click(screen.getByRole("button", { name: "Delete notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenLastCalledWith("File deleted"));
  });

  const summaries = [
    { path: "MEMORY.md", bytes: 0 },
    { path: "notes.md", bytes: 4 },
    { path: "runbooks/release.md", bytes: 9, heading: "Release" },
  ];

  test("a template's empty state does not promise agent-written files, since agents write only to copies", () => {
    useQueryMock.mockReturnValue([]);
    render(<AgentOtherFilesSection owner={{ agentId: "agent_1" as Id<"agents"> }} canManage />);

    expect(screen.getByText("Runbooks and checklists every copy starts with.")).toBeTruthy();
  });

  test("lists the other files from the summaries and reads one only when it opens", async () => {
    useQueryMock.mockReturnValue(summaries);
    oneShotQueryMock.mockResolvedValue({ path: "runbooks/release.md", content: "# Release", bytes: 9 });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);

    expect(useQueryMock).toHaveBeenCalledWith("list", { projectAgentId });
    expect(screen.queryByRole("button", { name: "MEMORY.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "runbooks/release.md" }));

    expect((await screen.findByTestId("file-dialog")).textContent).toContain("# Release");
    expect(oneShotQueryMock).toHaveBeenCalledWith("read", { projectAgentId, path: "runbooks/release.md" });
    // Memory has its own section and four names are reserved, so the dialog cannot create or rename onto them.
    expect(screen.getByTestId("file-dialog").dataset.taken).toBe("notes.md");
    expect(screen.getByTestId("file-dialog").dataset.section).toBe("MEMORY.md");
    expect(screen.getByTestId("file-dialog").dataset.reserved).toBe("SOUL.md,AGENTS.md,USER.md,IDENTITY.md");
  });

  test("a rename saves as a move, so the server's reserved-path guard applies, then writes the content", async () => {
    useQueryMock.mockReturnValue(summaries);
    oneShotQueryMock.mockResolvedValue({ path: "runbooks/release.md", content: "# Release", bytes: 9 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);

    fireEvent.click(screen.getByRole("button", { name: "runbooks/release.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));

    await waitFor(() =>
      expect(editMock).toHaveBeenCalledWith({
        projectAgentId,
        edits: [
          { op: "move", path: "runbooks/release.md", newPath: "saved.md" },
          { op: "write", path: "saved.md", content: "saved" },
        ],
      })
    );
  });

  test("an unchanged rename is only a move; an edit in place is only a write; a new file is a write", async () => {
    useQueryMock.mockReturnValue(summaries);
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep", bytes: 4 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);

    dialogResult.file = { path: "kept.md", content: "keep" };
    fireEvent.click(screen.getByRole("button", { name: "notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "move", path: "notes.md", newPath: "kept.md" }] }));

    dialogResult.file = { path: "notes.md", content: "changed" };
    fireEvent.click(screen.getByRole("button", { name: "notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "write", path: "notes.md", content: "changed" }] }));

    dialogResult.file = { path: "new.md", content: "fresh" };
    fireEvent.click(screen.getByRole("button", { name: "Add file" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));
    await waitFor(() => expect(editMock).toHaveBeenLastCalledWith({ projectAgentId, edits: [{ op: "write", path: "new.md", content: "fresh" }] }));
  });

  test("delete removes the file", async () => {
    useQueryMock.mockReturnValue(summaries);
    editMock.mockResolvedValue({ ok: true });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);

    fireEvent.click(screen.getByRole("button", { name: "Delete notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(editMock).toHaveBeenCalledWith({ projectAgentId, edits: [{ op: "delete", path: "notes.md" }] }));
  });

  test("viewers open a file read-only and get no add or delete", async () => {
    useQueryMock.mockReturnValue(summaries);
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "keep", bytes: 4 });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage={false} />);

    expect(screen.queryByRole("button", { name: "Add file" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete notes.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "notes.md" }));
    expect((await screen.findByTestId("file-dialog")).dataset.readOnly).toBe("true");
  });

  test("shows a list-shaped skeleton while loading, and nothing without access", () => {
    useQueryMock.mockReturnValue(undefined);
    const { rerender } = render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);
    expect(screen.getByLabelText("Loading files")).toBeTruthy();

    useQueryMock.mockReturnValue(null);
    rerender(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);
    expect(screen.queryByLabelText("Loading files")).toBeNull();
    expect(screen.queryByText("Files")).toBeNull();
  });
});

describe("AgentFilesSections", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
  });

  test("reports an unsaved memory edit to the page, and shows the page's leave confirm", () => {
    useQueryMock.mockImplementation((name: string) => (name === "list" ? [] : { path: "MEMORY.md", content: "", bytes: 0 }));
    const onDirtyChange = vi.fn();
    const leaveGuard = { blockedHref: null as string | null, push: vi.fn(), stay: vi.fn(), leave: vi.fn() };
    const { rerender } = render(<AgentFilesSections owner={{ projectAgentId }} canManage onDirtyChange={onDirtyChange} leaveGuard={leaveGuard} />);

    expect(screen.getByText("Agent files")).toBeTruthy();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Ana owns billing" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    rerender(<AgentFilesSections owner={{ projectAgentId }} canManage onDirtyChange={onDirtyChange} leaveGuard={{ ...leaveGuard, blockedHref: "/o/acme/OS/settings/agents" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
    expect(leaveGuard.leave).toHaveBeenCalled();
  });

  // The pages mock these sections, so this is where the real Save buttons sit inside an agent form.
  test("inside the agent form, saving the memory or a file never submits the form", async () => {
    useQueryMock.mockImplementation((name: string) => (name === "list" ? [{ path: "notes.md", bytes: 5 }] : { path: "MEMORY.md", content: "", bytes: 0 }));
    oneShotQueryMock.mockResolvedValue({ path: "notes.md", content: "notes" });
    editMock.mockResolvedValue({ ok: true });
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <AgentFilesSections owner={{ projectAgentId }} canManage />
      </form>
    );

    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Ana owns billing" } });
    fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
    fireEvent.click(screen.getByRole("button", { name: "notes.md" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save from dialog" }));
    await waitFor(() => expect(editMock).toHaveBeenCalledTimes(2));

    expect(onSubmit).not.toHaveBeenCalled();
  });
});
