/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Id } from "@/convex/_generated/dataModel";
import { WorkflowSelector } from "@/components/blocks/workflows/workflow-selector";
import { WorkspaceSelectors } from "./base-ref-selector";

// Closest tests, base-ref-selector.test and workflow-selector.test, mock the menu, so no row is ever highlighted there.

const useQueryMock = vi.fn((): unknown => undefined);
vi.mock("convex/react", () => ({ useMutation: () => vi.fn(), useQuery: () => useQueryMock() }));
vi.mock("@/lib/navigation", () => ({ useNavigation: () => ({ push: vi.fn() }), appRoute: {} }));
vi.mock("@/hooks/browser/use-mobile", () => ({ useIsMobile: () => false, isDesktopViewport: () => true }));

// cmdk measures and scrolls its list; jsdom has neither API.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

const PROPS = {
  profileId: "profile_1",
  pathId: "path_1",
  paths: [
    { id: "path_1", path: "/repo", label: "repo", gitRemoteUrl: "git@github.com:acme/repo.git" },
    { id: "wt_1", path: "/repo-worktrees/feat-x", label: "feat-x", kind: "worktree" as const, parentPathId: "path_1", branch: "feat/x" },
  ],
  isProfileOnline: false,
  onChange: vi.fn(),
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  useQueryMock.mockReturnValue(undefined);
});

function openMenu(title: string) {
  fireEvent.keyDown(screen.getByTitle(title), { key: "Enter" });
}
const highlighted = () => screen.getAllByRole("option", { selected: true }).map((row) => row.textContent);

test("Start in opens with New worktree highlighted when it is selected, and hover still moves the highlight", () => {
  render(<WorkspaceSelectors {...PROPS} value={{ type: "branch", baseRef: undefined, startFromOrigin: false }} />);
  openMenu("Worktree: New worktree");
  expect(highlighted()).toEqual(["New worktree"]);

  fireEvent.pointerMove(screen.getByRole("option", { name: "Work locally" }));
  expect(highlighted()).toEqual(["Work locally"]);
});

test("Start in opens with the selected worktree highlighted", () => {
  render(<WorkspaceSelectors {...PROPS} value={{ type: "worktree", pathId: "wt_1" }} />);
  openMenu("Worktree: Worktree");
  expect(highlighted()).toEqual([expect.stringContaining("feat/x")]);
});

test("Base branch opens with the selected base highlighted", () => {
  window.localStorage.setItem(
    "convoy.base-ref-refs:profile_1:path_1",
    JSON.stringify({ refs: ["main", "feat/y"].map((name) => ({ name, isCurrent: false, remoteOnly: false })) })
  );
  render(<WorkspaceSelectors {...PROPS} value={{ type: "branch", baseRef: "feat/y", startFromOrigin: false }} />);
  openMenu("Base branch: From feat/y");
  expect(highlighted()).toEqual(["feat/y"]);
});

test("Workflow opens with the selected workflow highlighted", () => {
  useQueryMock.mockReturnValue([{ _id: "wf_1", name: "Plan and build" }, { _id: "wf_2", name: "Review sweep" }]);
  render(
    <WorkflowSelector
      projectId={"project_1" as Id<"projects">}
      organizationSlug="acme"
      projectAlias="app"
      onChange={vi.fn()}
      value={{ _id: "wf_2" as Id<"workflows">, name: "Review sweep" }}
    />
  );
  openMenu("Workflow: Review sweep");
  expect(highlighted()).toEqual(["Review sweep"]);
});
