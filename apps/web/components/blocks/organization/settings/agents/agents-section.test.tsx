/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { AgentsSection } from "./agents-section";
import { href } from "@/lib/navigation";
import type { OrganizationAgentListItem } from "@/components/blocks/agents/agent-list-utils";

const useQueryMock = vi.hoisted(() => vi.fn());
const useMutationMock = vi.hoisted(() => vi.fn());
const deleteMutationMock = vi.hoisted(() => vi.fn());
const navigationPushMock = vi.hoisted(() => vi.fn());

vi.mock("convex/react", () => ({
  useQuery: useQueryMock,
  useMutation: useMutationMock,
}));

vi.mock("@/convex/_generated/api", () => ({
  api: {
    agents: {
      core: {
        listByOrganization: "agents.core.listByOrganization",
        deleteAgent: "agents.core.deleteAgent",
      },
    },
    organizations: {
      members: {
        getMyRole: "organizations.members.getMyRole",
      },
    },
  },
}));

vi.mock("@/lib/navigation/core", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigation: () => ({ push: navigationPushMock }),
}));

vi.mock("@/lib/errors", () => ({
  showConvexErrorToast: vi.fn(),
}));

function agent(overrides: Partial<OrganizationAgentListItem>): OrganizationAgentListItem {
  return {
    _id: "agent_1" as Id<"agents">,
    _creationTime: 1,
    organizationId: "org_1" as Id<"organizations">,
    name: "Code Reviewer",
    version: 1,
    description: "Reviews code changes",
    category: "Engineering",
    prompt: "# Code Reviewer\n\nReview code changes",
    appearance: { color: "#3b82f6" },
    createdBy: "user_1" as Id<"users">,
    updatedBy: "user_1" as Id<"users">,
    createdAt: 1,
    updatedAt: 1,
    isDeleted: false,
    ...overrides,
  };
}

function mockQueries(args: { agents: OrganizationAgentListItem[] | undefined; role: "owner" | "admin" | "member" | null | undefined }) {
  useQueryMock.mockImplementation((query) => {
    if (query === "agents.core.listByOrganization") {
      return args.agents;
    }
    if (query === "organizations.members.getMyRole") {
      return args.role;
    }
    return undefined;
  });
  useMutationMock.mockReturnValue(deleteMutationMock);
}

function renderSection() {
  return render(<AgentsSection organizationId={"org_1" as Id<"organizations">} organizationSlug="acme" />);
}

describe("AgentsSection", () => {
  afterEach(() => {
    cleanup();
    useQueryMock.mockReset();
    useMutationMock.mockReset();
    deleteMutationMock.mockReset();
    navigationPushMock.mockReset();
  });

  test("renders loading state while queries are unresolved", () => {
    mockQueries({ agents: undefined, role: undefined });

    renderSection();

    expect(screen.getByLabelText("Loading agents")).toBeDefined();
  });

  test("managers can create a blank agent or start with an example in the empty panel", () => {
    mockQueries({ agents: [], role: "owner" });
    renderSection();

    const panel = within(screen.getByRole("region", { name: "No agents yet" }));
    expect(panel.getByRole("heading", { name: "No agents yet", level: 2 })).toBeDefined();
    const create = panel.getByRole("link", { name: "Create agent" });
    expect(create.getAttribute("href")).toBe("/o/acme/settings/agents/new");
    expect(create.getAttribute("data-variant")).toBe("default");

    for (const [name, starter] of [
      ["Code Reviewer", "code-reviewer"],
      ["Bug Triage", "bug-triage"],
      ["Test Writer", "test-writer"],
      ["Docs Writer", "docs-writer"],
    ]) {
      fireEvent.click(panel.getByRole("button", { name }));
      expect(href(navigationPushMock.mock.lastCall![0])).toBe(`/o/acme/settings/agents/new?starter=${starter}`);
    }
  });

  test("members see the empty panel without create actions or examples", () => {
    mockQueries({ agents: [], role: "member" });
    renderSection();

    const panel = within(screen.getByRole("region", { name: "No agents yet" }));
    expect(panel.queryByRole("link")).toBeNull();
    expect(panel.queryByRole("button")).toBeNull();
  });

  test("members can browse agents without create actions", () => {
    mockQueries({ agents: [agent({})], role: "member" });

    renderSection();

    expect(screen.queryByRole("link", { name: /new agent|create agent/i })).toBeNull();
    expect(screen.getByRole("link", { name: /Code Reviewer/ }).getAttribute("href")).toBe(
      "/o/acme/settings/agents/agent_1"
    );
    expect(screen.queryByRole("button", { name: "Agent actions" })).toBeNull();
    expect(screen.getByText("C")).toBeDefined();
  });

  test("managers see row actions for agents", () => {
    mockQueries({ agents: [agent({})], role: "owner" });

    renderSection();

    expect(screen.queryByRole("button", { name: "Code Reviewer" })).toBeNull();
    expect(screen.getByRole("link", { name: "New agent" }).getAttribute("data-variant")).toBe("outline");
    expect(screen.getByRole("button", { name: "Agent actions" })).toBeDefined();
  });

  test("search filters by prompt preview and category", () => {
    mockQueries({
      agents: [
        agent({
          _id: "agent_1" as Id<"agents">,
          name: "Code Reviewer",
          category: "Engineering",
        }),
        agent({
          _id: "agent_2" as Id<"agents">,
          name: "Support Triage",
          category: "Support",
          prompt: "Classify customer issues",
        }),
      ],
      role: "member",
    });

    renderSection();

    fireEvent.click(
      within(screen.getByLabelText("Agent categories")).getByRole("button", {
        name: /Support/,
      })
    );
    expect(screen.getByText("Support Triage")).toBeDefined();
    expect(screen.queryByText("Code Reviewer")).toBeNull();

    fireEvent.change(screen.getByLabelText("Search agents"), {
      target: { value: "customer" },
    });
    expect(screen.getByText("Support Triage")).toBeDefined();
  });
});
