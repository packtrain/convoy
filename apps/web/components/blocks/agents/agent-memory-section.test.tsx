/**
 * @vitest-environment jsdom
 */
import { useEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { AgentMemorySection } from "./agent-memory-section";

const useQueryMock = vi.hoisted(() => vi.fn());
const editMock = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({ useQuery: useQueryMock, useMutation: () => editMock }));
vi.mock("@/convex/_generated/api", () => ({
  api: { agents: { agentFiles: { readForProjectAgent: "read", editForProjectAgent: "edit" } } },
}));
vi.mock("@/lib/errors", () => ({ showConvexErrorToast: vi.fn() }));
vi.mock("next/dynamic", () => ({
  default: () =>
    function MockMdxEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
      // The real editor publishes the markdown it was given, on mount and on every new value.
      useEffect(() => onChange(value), [value]); // eslint-disable-line react-hooks/exhaustive-deps
      return <textarea aria-label="Memory content" value={value} onChange={(event) => onChange(event.target.value)} />;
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
    render(<AgentMemorySection projectAgentId={projectAgentId} canManage />);

    expect(screen.getByLabelText("Memory content")).toHaveProperty("value", "- Ana owns billing");
    expect(screen.getByText("18 B of 16 KB")).toBeTruthy();
    expect(screen.getByText("Reviewer for Ana")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("saving overwrites MEMORY.md with a write edit", async () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "", bytes: 0 });
    editMock.mockResolvedValue({ ok: true });
    render(<AgentMemorySection projectAgentId={projectAgentId} canManage />);

    fireEvent.change(screen.getByLabelText("Memory content"), { target: { value: "- Deploys go through #releases" } });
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
    const { rerender } = render(<AgentMemorySection projectAgentId={projectAgentId} canManage />);

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- Deploys go through #releases", bytes: 49 });
    rerender(<AgentMemorySection projectAgentId={projectAgentId} canManage />);

    expect(screen.getByLabelText("Memory content")).toHaveProperty("value", "- Ana owns billing\n- Deploys go through #releases");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
    expect(screen.queryByText(/Memory changed since you started editing/)).toBeNull();
  });

  test("a thread's write during an edit keeps the edit, warns, and Reload drops it", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing", bytes: 18 });
    const { rerender } = render(<AgentMemorySection projectAgentId={projectAgentId} canManage />);
    fireEvent.change(screen.getByLabelText("Memory content"), { target: { value: "- Bo owns billing" } });

    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "- Ana owns billing\n- New", bytes: 24 });
    rerender(<AgentMemorySection projectAgentId={projectAgentId} canManage />);

    expect(screen.getByLabelText("Memory content")).toHaveProperty("value", "- Bo owns billing");
    expect(screen.getByText(/Memory changed since you started editing/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.getByLabelText("Memory content")).toHaveProperty("value", "- Ana owns billing\n- New");
    expect(screen.getByRole("button", { name: "Save memory" })).toHaveProperty("disabled", true);
  });

  test("viewers get no save action", () => {
    useQueryMock.mockReturnValue({ path: "MEMORY.md", content: "x", bytes: 1 });
    render(<AgentMemorySection projectAgentId={projectAgentId} canManage={false} />);

    expect(screen.queryByRole("button", { name: "Save memory" })).toBeNull();
  });
});
