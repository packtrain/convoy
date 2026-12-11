/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AgentEditorPage } from "./agent-editor-page";

// New file: project-agent-editor-page.test.tsx renders the Project agent page, which has different data and permissions.
vi.mock("convex/react", () => ({
  // A fresh object per call, as when a live result changes (a file save bumps `version`).
  useQuery: (ref: string) =>
    ({
      role: "owner",
      agent: { _id: "agent_1", name: "Reviewer", appearance: { color: "#22c55e" }, version: 2 },
    })[ref],
  useMutation: () => vi.fn(),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    organizations: { members: { getMyRole: "role" } },
    agents: { core: { get: "agent", create: "create", update: "update", deleteAgent: "delete" } },
  },
}));
vi.mock("@/lib/routing/current-org-project-context", () => ({ useCurrentOrgProject: () => ({ organizationId: "org_1", organizationSlug: "acme" }) }));
const pushMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: pushMock }) }));
vi.mock("@/components/blocks/agents/agent-file-section", () => ({
  AgentFilesSections: ({ onDirtyChange, leaveGuard }: { onDirtyChange?: (dirty: boolean) => void; leaveGuard?: { blockedHref: string | null } }) => (
    <>
      <button type="button" onClick={() => onDirtyChange?.(true)}>
        Edit soul
      </button>
      <span data-testid="blocked">{leaveGuard?.blockedHref ?? ""}</span>
      <section data-testid="SOUL.md" />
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
  });

  const page = () => <AgentEditorPage mode="detail" agentId="agent_1" />;

  test("a template's soul, starting memory and files sit inside the agent form, above its Save and Delete", () => {
    render(page());

    const form = screen.getByRole("button", { name: "Save" }).closest("form");
    for (const path of ["SOUL.md", "MEMORY.md", "agent-other-files"]) {
      const section = screen.getByTestId(path);
      expect(section.closest("form")).toBe(form);
      for (const action of ["Save", "Delete"]) {
        expect(section.compareDocumentPosition(screen.getByRole("button", { name: action })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    }
  });

  test("with an unsaved soul or starting memory draft, the form's Cancel waits for the leave confirm", () => {
    render(page());

    fireEvent.click(screen.getByRole("button", { name: "Edit soul" }));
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
