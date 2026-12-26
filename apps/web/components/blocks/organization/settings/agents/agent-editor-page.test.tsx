/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentEditorPage } from "./agent-editor-page";

// New file: project-agent-editor-page.test.tsx renders the Project agent page, which has different data and permissions.
const createMock = vi.hoisted(() => vi.fn());
vi.mock("convex/react", () => ({
  // A fresh object per call, as when a live result changes (a file save bumps `version`).
  useQuery: (ref: string) =>
    ({
      role: "owner",
      agent: { _id: "agent_1", name: "Reviewer", appearance: { color: "#22c55e" }, version: 2 },
    })[ref],
  useMutation: (ref: string) => ref === "create" ? createMock : vi.fn(),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    organizations: { members: { getMyRole: "role" } },
    agents: { core: { get: "agent", create: "create", update: "update", deleteAgent: "delete" } },
  },
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme" }) }));
const pushMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/core", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: pushMock }) }));
vi.mock("@/components/blocks/agents/agent-file-section", () => ({
  AgentFilesSections: ({ onDirtyChange, leaveGuard }: { onDirtyChange?: (dirty: boolean) => void; leaveGuard?: { blockedHref: string | null } }) => (
    <>
      <button type="button" onClick={() => onDirtyChange?.(true)}>
        Edit memory
      </button>
      <span data-testid="blocked">{leaveGuard?.blockedHref ?? ""}</span>
      <section data-testid="MEMORY.md" />
      <section data-testid="agent-other-files" />
    </>
  ),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));

describe("AgentEditorPage", () => {
  beforeAll(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });
  afterEach(() => {
    cleanup();
    pushMock.mockReset();
    createMock.mockReset();
  });

  // The version bump test edits a saved agent. Starters open the create route with no saved record.
  test.each([
    ["code-reviewer", "Code Reviewer"],
    ["bug-triage", "Bug Triage"],
    ["test-writer", "Test Writer"],
    ["docs-writer", "Docs Writer"],
  ])("opens %s as an editable draft and saves only on Create", async (starter, name) => {
    render(<AgentEditorPage mode="create" starter={starter} />);
    fireEvent.change(screen.getByDisplayValue(name), { target: { value: "My agent" } });
    expect(createMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(createMock).toHaveBeenCalledWith({
      organizationId: "org_1",
      name: "My agent",
      category: expect.stringMatching(/\S/),
      description: expect.stringMatching(/\S/),
      prompt: expect.stringMatching(/\S/),
      appearance: { color: expect.any(String) },
    }));
  });

  // The create test submits a known starter. Missing or stale links should still open a blank form.
  test.each([undefined, "unknown"])("opens a blank draft for starter %s and cancels without saving", (starter) => {
    render(<AgentEditorPage mode="create" starter={starter} />);
    expect(screen.getByRole("textbox", { name: "Agent name" }).getAttribute("value")).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(createMock).not.toHaveBeenCalled();
    expect(pushMock).toHaveBeenCalledOnce();
  });

  const page = () => <AgentEditorPage mode="detail" agentId="agent_1" />;

  test("a template's starting memory and files sit inside the agent form, above its Save and Delete", () => {
    render(page());

    const form = screen.getByRole("button", { name: "Save" }).closest("form");
    for (const path of ["MEMORY.md", "agent-other-files"]) {
      const section = screen.getByTestId(path);
      expect(section.closest("form")).toBe(form);
      for (const action of ["Save", "Delete"]) {
        expect(section.compareDocumentPosition(screen.getByRole("button", { name: action })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    }
  });

  test("with an unsaved starting memory draft, the form's Cancel waits for the leave confirm", () => {
    render(page());

    fireEvent.click(screen.getByRole("button", { name: "Edit memory" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("blocked").textContent).toMatch(/\/settings\/agents$/);
  });

  test("a version bump from a file save keeps the form's unsaved draft", () => {
    const { rerender } = render(page());
    fireEvent.change(screen.getByDisplayValue("Reviewer"), { target: { value: "Reviewer draft" } });

    rerender(page());

    expect(screen.getByDisplayValue("Reviewer draft")).toBeTruthy();
  });
});
