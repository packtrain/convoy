/**
 * @vitest-environment jsdom
 */
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { SkillFile } from "@/convex/lib/contracts/skills";
import { AgentFileSection, AgentOtherFilesSection } from "./agent-file-section";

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
// The dialog hands back the file the person typed, `saved.md` unless the test sets another path.
const dialogResult = vi.hoisted(() => ({ file: { path: "saved.md", content: "saved" } }));
vi.mock("@/components/blocks/organization/settings/skills/skill-file-dialog", () => ({
  SkillFileDialog: ({ file, takenPaths, readOnly, onSave }: { file: SkillFile | null; takenPaths: string[]; readOnly?: boolean; onSave: (file: SkillFile) => void }) => (
    <div data-testid="file-dialog" data-taken={takenPaths.join(",")} data-read-only={String(Boolean(readOnly))}>
      {file?.content}
      <button type="button" onClick={() => onSave(dialogResult.file)}>
        Save from dialog
      </button>
    </div>
  ),
}));

vi.mock("next/dynamic", () => ({
  default: () =>
    function MockMdxEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
      // The real editor publishes the markdown it was given, on mount and on every new value.
      useEffect(() => onChange(value), [value]); // eslint-disable-line react-hooks/exhaustive-deps
      return <textarea aria-label="File content" value={value} onChange={(event) => onChange(event.target.value)} />;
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

describe("AgentFileSection", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    editMock.mockReset();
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
    render(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing");
    expect(screen.getByText("18 B of 16 KB")).toBeTruthy();
    expect(screen.getByText("Reviewer for Ana")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("saving overwrites MEMORY.md with a write edit", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);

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
    const { rerender } = render(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- Deploys go through #releases", bytes: 49 });
    rerender(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing\n- Deploys go through #releases");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
    expect(screen.queryByText(/Memory changed since you started editing/)).toBeNull();
  });

  test("a thread's write during an edit keeps the edit, warns, and Reload drops it", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    const { rerender } = render(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Bo owns billing" } });

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- New", bytes: 24 });
    rerender(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage />);

    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Bo owns billing");
    expect(screen.getByText(/Memory changed since you started editing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.getByLabelText("File content")).toHaveProperty("value", "- Ana owns billing\n- New");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("the soul section saves SOUL.md under its own name", async () => {
    useQueryMock.mockReturnValue({ path: "SOUL.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFileSection path="SOUL.md" owner={{ projectAgentId }} canManage />);

    expect(useQueryMock).toHaveBeenCalledWith("read", { projectAgentId, path: "SOUL.md" });
    expect(screen.getByText("Soul")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "You speak like a pirate." } });
    fireEvent.click(screen.getByRole("button", { name: "Save soul" }));

    await waitFor(() =>
      expect(editMock).toHaveBeenCalledWith({ projectAgentId, edits: [{ op: "write", path: "SOUL.md", content: "You speak like a pirate." }] })
    );
  });

  test("a template's memory is its starting memory, read and saved through the template functions", async () => {
    const agentId = "agent_1" as Id<"agents">;
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentFileSection path="MEMORY.md" owner={{ agentId }} canManage />);

    expect(useQueryMock).toHaveBeenCalledWith("readTemplate", { agentId, path: "MEMORY.md" });
    expect(useQueryMock).toHaveBeenCalledWith("read", "skip");
    expect(screen.getByText("Starting memory")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("File content"), { target: { value: "- Deploys go through #releases" } });
    fireEvent.click(screen.getByRole("button", { name: "Save starting memory" }));

    await waitFor(() => expect(editMock).toHaveBeenCalledWith({ agentId, edits: [{ op: "write", path: "MEMORY.md", content: "- Deploys go through #releases" }] }));
  });

  test("viewers get no save action", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "x", bytes: 1 });
    render(<AgentFileSection path="MEMORY.md" owner={{ projectAgentId }} canManage={false} />);

    expect(screen.queryByRole("button", { name: "Save memory" })).toBeNull();
  });
});

describe("AgentOtherFilesSection", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    editMock.mockReset();
    oneShotQueryMock.mockReset();
    dialogResult.file = { path: "saved.md", content: "saved" };
  });

  const summaries = [
    { path: "SOUL.md", bytes: 0 },
    { path: "MEMORY.md", bytes: 0 },
    { path: "notes.md", bytes: 4 },
    { path: "runbooks/release.md", bytes: 9, heading: "Release" },
  ];

  test("lists the other files from the summaries and reads one only when it opens", async () => {
    useQueryMock.mockReturnValue(summaries);
    oneShotQueryMock.mockResolvedValue({ path: "runbooks/release.md", content: "# Release", bytes: 9 });
    render(<AgentOtherFilesSection owner={{ projectAgentId }} canManage />);

    expect(useQueryMock).toHaveBeenCalledWith("list", { projectAgentId });
    expect(screen.queryByRole("button", { name: "MEMORY.md" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "runbooks/release.md" }));

    expect((await screen.findByTestId("file-dialog")).textContent).toContain("# Release");
    expect(oneShotQueryMock).toHaveBeenCalledWith("read", { projectAgentId, path: "runbooks/release.md" });
    // Soul and memory count as taken, so the dialog cannot create or rename onto them.
    expect(screen.getByTestId("file-dialog").dataset.taken).toBe("notes.md,SOUL.md,MEMORY.md");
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
