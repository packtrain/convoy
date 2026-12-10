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
vi.mock("@/lib/navigation", async (importOriginal) => ({ ...(await importOriginal<object>()), useNavigation: () => ({ push: vi.fn() }) }));
vi.mock("@/components/blocks/agents/agent-file-section", () => ({
  AgentFileSection: ({ path }: { path: string }) => <section data-testid={path} />,
  AgentOtherFilesSection: () => <section data-testid="agent-other-files" />,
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
  afterEach(cleanup);

  const page = () => <AgentEditorPage mode="detail" agentId="agent_1" />;

  test("a template's soul, starting memory and files sit outside the agent form", () => {
    render(page());

    expect(screen.getByRole("button", { name: "Save" }).closest("form")).not.toBeNull();
    for (const path of ["SOUL.md", "MEMORY.md", "agent-other-files"]) {
      expect(screen.getByTestId(path).closest("form")).toBeNull();
    }
  });

  test("a version bump from a file save keeps the form's unsaved draft", () => {
    const { rerender } = render(page());
    fireEvent.change(screen.getByDisplayValue("Reviewer"), { target: { value: "Reviewer draft" } });

    rerender(page());

    expect(screen.getByDisplayValue("Reviewer draft")).toBeTruthy();
  });
});
