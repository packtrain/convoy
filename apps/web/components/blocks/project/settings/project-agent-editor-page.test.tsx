/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProjectAgentEditorPage } from "./project-agent-editor-page";

// New file: no test renders this page; agent-form.test.tsx renders the form alone and cannot see the page's sections.
vi.mock("convex/react", () => ({
  // A fresh object per call, as when a live result changes (a file save sets `locallyEdited`).
  useQuery: (ref: string) =>
    ({
      org: { _id: "org_1" },
      project: { _id: "project_1" },
      agent: { _id: "agent_1", name: "Reviewer", appearance: { color: "#22c55e" }, locallyEdited: true },
    })[ref],
  useMutation: () => vi.fn(),
}));
vi.mock("@/convex/_generated/api", () => ({
  api: {
    organizations: { core: { getBySlug: "org" } },
    projects: { core: { getByAlias: "project" } },
    agents: { projectAgents: { get: "agent", create: "create", update: "update", deleteProjectAgent: "delete" } },
  },
}));
vi.mock("@/lib/auth/hooks", () => ({ useAppConvexAuth: () => ({ isAuthenticated: true }) }));
vi.mock("@/lib/authz/use-project-permissions", () => ({ useProjectPermissions: () => ({ canManageProjectAgents: true }) }));
const pushMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: pushMock }) }));
vi.mock("@/components/blocks/agents/agent-automation-fields", () => ({
  AgentAutomationFields: () => null,
  automationToDraft: () => ({}),
  draftToAutomation: () => undefined,
}));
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

describe("ProjectAgentEditorPage", () => {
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

  test("soul, memory and the files list sit inside the agent form, above its Save and Delete", () => {
    render(<ProjectAgentEditorPage mode="detail" projectAgentId="agent_1" organizationSlug="acme" projectAlias="OS" />);

    const form = screen.getByRole("button", { name: "Save" }).closest("form");
    for (const path of ["SOUL.md", "MEMORY.md", "agent-other-files"]) {
      const section = screen.getByTestId(path);
      expect(section.closest("form")).toBe(form);
      for (const action of ["Save", "Delete"]) {
        expect(section.compareDocumentPosition(screen.getByRole("button", { name: action })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    }
  });

  test("with an unsaved soul or memory draft, the form's Cancel waits for the leave confirm", () => {
    render(<ProjectAgentEditorPage mode="detail" projectAgentId="agent_1" organizationSlug="acme" projectAlias="OS" />);

    fireEvent.click(screen.getByRole("button", { name: "Edit soul" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(pushMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("blocked").textContent).toBe("/o/acme/OS/settings/agents");
  });

  test("a live update that changes no form field, such as a file save, keeps the form's unsaved draft", () => {
    const page = () => <ProjectAgentEditorPage mode="detail" projectAgentId="agent_1" organizationSlug="acme" projectAlias="OS" />;
    const { rerender } = render(page());
    fireEvent.change(screen.getByDisplayValue("Reviewer"), { target: { value: "Reviewer draft" } });

    rerender(page());

    expect(screen.getByDisplayValue("Reviewer draft")).toBeTruthy();
  });
});
