/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { WorkspaceSelectors } from "./base-ref-selector";
import type { BaseRefPathEntry } from "@/lib/threads/base-ref-selection";

vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(async () => "op_1"),
  useQuery: () => undefined,
}));

// Inline the dropdown primitives so the (normally portal'd, closed) content
// renders and rows are clickable — same approach as workflow-selector.test.
vi.mock("@/components/ai-elements/model-selector-dropdown", () => ({
  ModelSelectorDropdown: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownInput: (props: ComponentProps<"input">) => <input {...props} />,
  ModelSelectorDropdownList: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownEmpty: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownGroup: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ModelSelectorDropdownSeparator: () => <hr />,
  ModelSelectorDropdownItem: ({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) => (
    <div role="option" aria-selected={false} onClick={onSelect}>
      {children}
    </div>
  ),
  ModelSelectorDropdownName: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));

const AHEAD_MAIN_REFS = JSON.stringify({
  refs: [
    { name: "main", isCurrent: false, remoteOnly: false, ahead: 2, isDefault: true },
    { name: "feat/y", isCurrent: false, remoteOnly: false, ahead: 0 },
  ],
});

const PATHS: BaseRefPathEntry[] = [
  { id: "path_1", path: "/repo", label: "repo", gitRemoteUrl: "git@github.com:acme/repo.git" },
  { id: "wt_1", path: "/repo-worktrees/feat-x", label: "feat-x", kind: "worktree", parentPathId: "path_1", branch: "feat/x" },
];

const BASE_PROPS = {
  profileId: "profile_1",
  pathId: "path_1",
  paths: PATHS,
  isProfileOnline: false,
  onChange: vi.fn(),
};

describe("WorkspaceSelectors", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  test("default selection shows the local environment and the locally checked-out branch", () => {
    window.localStorage.setItem(
      "convoy.base-ref-refs:profile_1:path_1",
      JSON.stringify({ refs: [{ name: "main", isCurrent: true, remoteOnly: false }] })
    );
    render(<WorkspaceSelectors {...BASE_PROPS} value={undefined} />);

    expect(screen.getByTitle("Worktree: Work locally")).toBeDefined();
    expect(screen.getByTitle("Worktree: Work locally").querySelector("span")?.className).toContain("@2xl/composer-bar:inline");
    expect(screen.getByTitle("Branch checked out locally: main")).toBeDefined();
  });

  test("existing-worktree selection shows the worktree environment and its branch", () => {
    render(<WorkspaceSelectors {...BASE_PROPS} value={{ type: "worktree", pathId: "wt_1" }} />);

    expect(screen.getByTitle("Worktree: Worktree")).toBeDefined();
    expect(screen.getByTitle("Worktree branch: feat/x")).toBeDefined();
  });

  test("worktree environment uses a folder icon so the branch icon stays unique when labels hide", () => {
    render(<WorkspaceSelectors {...BASE_PROPS} value={{ type: "worktree", pathId: "wt_1" }} />);

    expect(screen.getByTitle("Worktree: Worktree").querySelector(".lucide-folder-git-2")).not.toBeNull();
    expect(screen.getByTitle("Worktree: Worktree").querySelector(".lucide-git-branch")).toBeNull();
    expect(screen.getByTitle("Worktree branch: feat/x").querySelector(".lucide-git-branch")).not.toBeNull();
  });

  test("new-worktree selection exposes an editable base-branch trigger", () => {
    render(<WorkspaceSelectors {...BASE_PROPS} value={{ type: "branch", baseRef: undefined, startFromOrigin: false }} />);

    expect(screen.getByTitle("Worktree: New worktree")).toBeDefined();
    expect(screen.getByTitle("Base branch: Default branch")).toBeDefined();
  });

  test("renders nothing for paths without a git origin", () => {
    const { container } = render(
      <WorkspaceSelectors
        {...BASE_PROPS}
        paths={[{ id: "path_1", path: "/plain", label: "plain" }]}
        value={undefined}
      />
    );

    expect(container.firstChild).toBeNull();
  });

  test("New worktree starts from the last Start from origin choice (OS-2992)", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={{ type: "branch", baseRef: "feat/y", startFromOrigin: false }} />
    );
    fireEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenLastCalledWith({ type: "branch", baseRef: "feat/y", startFromOrigin: true, branch: undefined });

    rerender(<WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={undefined} />);
    fireEvent.click(screen.getByRole("option", { name: "New worktree" }));
    expect(onChange).toHaveBeenLastCalledWith({ type: "branch", baseRef: undefined, startFromOrigin: true, branch: undefined });
  });

  test("picking a base with unpushed commits asks first; Start from origin applies it from origin (OS-2992)", () => {
    window.localStorage.setItem("convoy.base-ref-refs:profile_1:path_1", AHEAD_MAIN_REFS);
    const onChange = vi.fn();
    render(<WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={{ type: "branch", baseRef: "feat/y", startFromOrigin: false }} />);

    fireEvent.click(screen.getByRole("option", { name: "main" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog").textContent).toContain("main has 2 commits that aren't on origin/main");

    fireEvent.click(screen.getByRole("button", { name: "Start from origin" }));
    expect(onChange).toHaveBeenCalledWith({ type: "branch", baseRef: "main", startFromOrigin: true, branch: undefined });
  });

  test("New worktree on a default branch with unpushed commits asks first; Keep local base keeps it (OS-2992)", () => {
    window.localStorage.setItem("convoy.base-ref-refs:profile_1:path_1", AHEAD_MAIN_REFS);
    const onChange = vi.fn();
    render(<WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={undefined} />);

    fireEvent.click(screen.getByRole("option", { name: "New worktree" }));
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Keep local base" }));
    expect(onChange).toHaveBeenCalledWith({ type: "branch", baseRef: undefined, startFromOrigin: false, branch: undefined });
  });

  test("turning Start from origin off on a base with unpushed commits asks first; Cancel keeps it on (OS-2992)", () => {
    window.localStorage.setItem("convoy.base-ref-refs:profile_1:path_1", AHEAD_MAIN_REFS);
    const onChange = vi.fn();
    render(<WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={{ type: "branch", baseRef: "main", startFromOrigin: true }} />);

    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByRole("alertdialog")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  // The tests above are a personal profile's; a team Space has no local checkout to start from (OS-2687).
  test("a Space offers no Work locally, starts from origin with no question, and lists only branches GitHub has", () => {
    window.localStorage.setItem("convoy.base-ref-refs:profile_1:path_1", JSON.stringify({ refs: [
      ...(JSON.parse(AHEAD_MAIN_REFS) as { refs: object[] }).refs.map((ref) => ({ ...ref, onOrigin: true })),
      { name: "feat/only-here", isCurrent: false, remoteOnly: false },
      { name: "feat/remote", isCurrent: false, remoteOnly: true },
      // Origin has it, though the local branch tracks nothing (CR round 2 #5).
      { name: "release", isCurrent: false, remoteOnly: false, onOrigin: true },
    ] }));
    const onChange = vi.fn();
    render(<WorkspaceSelectors {...BASE_PROPS} onChange={onChange} value={undefined} worktreeOnly />);

    expect(screen.queryByRole("option", { name: /Work locally/ })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Starts from origin.")).toBeDefined();
    expect(screen.queryByRole("option", { name: /feat\/only-here/ })).toBeNull();
    expect(screen.getByRole("option", { name: /feat\/remote/ })).toBeDefined();
    expect(screen.getByRole("option", { name: /^release/ })).toBeDefined();
    // main is ahead of origin, but a Space fetches it from origin, so nothing is asked.
    fireEvent.click(screen.getByRole("option", { name: /^main/ }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onChange).toHaveBeenCalledWith({ type: "branch", baseRef: "main", startFromOrigin: true, branch: undefined });
  });
});
