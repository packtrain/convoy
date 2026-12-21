/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Id } from "@/convex/_generated/dataModel";
import { ArtifactDetails } from "./artifact-details";

const { useQueryMock, permissions } = vi.hoisted(() => ({ useQueryMock: vi.fn(), permissions: { canUseThreads: true } }));
vi.mock("convex/react", () => ({ useQuery: useQueryMock }));
vi.mock("@/lib/authz/use-project-permissions", () => ({ useProjectPermissions: () => permissions }));
vi.mock("@/components/blocks/tasks/task-thread-composer/task-thread-composer", () => ({ TaskThreadComposer: () => <div>Composer</div> }));
vi.mock("@/components/blocks/tasks/task-timeline", () => ({
  TimelineThreadRowCard: ({ thread }: { thread: { title: string; userName?: string } }) => <div>Card {thread.title} {thread.userName}</div>,
}));

const NOW = Date.now();
const artifact = {
  _id: "artifact_1" as Id<"artifacts">,
  projectId: "project_1" as Id<"projects">,
  name: "Plan",
  contentType: "markdown" as const,
  visibility: "team" as const,
  updatedAt: NOW,
  createdByUser: { name: "Ann", avatarUrl: null },
  updatedByUser: { name: "Ben", avatarUrl: null },
};

// No earlier test renders the details themselves: the panel test mounts a stand-in slot.
describe("ArtifactDetails (docs/specs/project-artifacts.md#artifact-sidebar)", () => {
  afterEach(cleanup);

  test("a member gets the composer and the threads as activity cards; a viewer, who can't use threads, gets neither and no thread read", () => {
    useQueryMock.mockReturnValue([{ _id: "thread_1", title: "Draft notes", ownerName: "Maya", status: "completed", cliType: "claude-code", createdAt: NOW, lastActivityAt: NOW }]);
    const props = { artifact, organizationSlug: "acme", projectAlias: "OS", onOpenHistory: vi.fn() };
    const { unmount } = render(<ArtifactDetails {...props} />);
    expect(screen.getByText("Composer")).toBeDefined();
    expect(screen.getByText("Card Draft notes Maya")).toBeDefined();
    unmount();

    useQueryMock.mockClear();
    permissions.canUseThreads = false;
    render(<ArtifactDetails {...props} />);
    expect(screen.queryByText("Threads")).toBeNull();
    expect(screen.queryByText("Composer")).toBeNull();
    expect(useQueryMock.mock.calls.every(([, args]) => args === "skip")).toBe(true);
    permissions.canUseThreads = true;
  });

  test("Updated reads as a phrase for a fresh edit and an older one", () => {
    useQueryMock.mockReturnValue([]);
    const props = { organizationSlug: "acme", projectAlias: "OS", onOpenHistory: vi.fn() };
    const { unmount } = render(<ArtifactDetails artifact={artifact} {...props} />);
    expect(screen.getByText(/by Ben/).textContent).toBe("just now by Ben");
    unmount();

    render(<ArtifactDetails artifact={{ ...artifact, updatedAt: NOW - 2 * 3_600_000 }} {...props} />);
    expect(screen.getByText(/by Ben/).textContent).toBe("2h ago by Ben");
  });
});
