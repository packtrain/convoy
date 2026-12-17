/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import type { Id } from "@/convex/_generated/dataModel";
import { ArtifactVersionView, ArtifactVersionsRail } from ".";

const convexMocks = vi.hoisted(() => ({
  paginated: { results: [] as unknown[], status: "Exhausted" as string, loadMore: vi.fn() },
  query: vi.fn(),
  // useConvex returns one client for the provider's life.
  client: null as unknown,
  restore: vi.fn<(args: unknown) => Promise<boolean | null>>(async () => true),
}));
vi.mock("convex/react", () => ({
  usePaginatedQuery: () => convexMocks.paginated,
  useConvex: () => (convexMocks.client ??= { query: convexMocks.query }),
  useMutation: () => convexMocks.restore,
}));
vi.mock("@/components/blocks/artifacts/artifact-editor", () => ({
  ArtifactReadOnlyDoc: ({ content }: { content: string }) => <div data-testid="version-doc">{content}</div>,
}));
const toastMocks = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/toast", () => ({ toast: toastMocks }));

const artifactId = "artifact_1" as Id<"artifacts">;
const version = (id: string, overrides: Partial<ArtifactVersion> = {}): ArtifactVersion => ({
  _id: id as Id<"artifactVersions">,
  artifactId,
  name: "Plan",
  createdBy: "user_1" as Id<"users">,
  reason: "edit",
  createdAt: Date.now() - 60_000,
  authorName: "Ann",
  authorAvatarUrl: null,
  ...overrides,
});

// No test covers these components; the panel test only checks how the panel mounts them.
describe("artifact versions", () => {
  beforeEach(() => {
    convexMocks.paginated = { results: [], status: "Exhausted", loadMore: vi.fn() };
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  test("the rail lists versions newest first with Current on the first, and selecting the current one passes null", () => {
    // An API-key write outside a thread: an agent's, with no attribution.
    const agent = version("v2", { reason: "agent" });
    const mine = version("v1");
    convexMocks.paginated = { results: [agent, mine], status: "CanLoadMore", loadMore: vi.fn() };
    const onSelect = vi.fn();
    render(<ArtifactVersionsRail artifactId={artifactId} selectedId={null} onSelect={onSelect} />);

    const rows = screen.getAllByRole("listitem").slice(0, 2);
    expect(rows[0].textContent).toContain("Current");
    expect(rows[0].textContent).toContain("Agent write");
    expect(rows[1].textContent).not.toContain("Current");
    expect(rows[1].textContent).toContain("Ann");
    // An agent's write shows an agent avatar, never the member's photo.
    expect(rows[0].textContent).not.toContain("AN");
    expect(rows[1].textContent).toContain("AN");
    expect(rows[0].querySelector("button")?.getAttribute("aria-current")).toBe("true");

    fireEvent.click(rows[1].querySelector("button")!);
    expect(onSelect).toHaveBeenLastCalledWith(mine);
    fireEvent.click(rows[0].querySelector("button")!);
    expect(onSelect).toHaveBeenLastCalledWith(null);

    fireEvent.click(screen.getByRole("button", { name: "Show older versions" }));
    expect(convexMocks.paginated.loadMore).toHaveBeenCalled();
  });

  test("the rail says when there is no history, and shows row skeletons while loading", () => {
    const { rerender } = render(<ArtifactVersionsRail artifactId={artifactId} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByText("No history yet. Versions start with the next edit.")).toBeTruthy();

    convexMocks.paginated = { results: [], status: "LoadingFirstPage", loadMore: vi.fn() };
    rerender(<ArtifactVersionsRail artifactId={artifactId} selectedId={null} onSelect={vi.fn()} />);
    expect(screen.getByLabelText("Loading versions")).toBeTruthy();
  });

  test("a version is read once and restores, then goes back to current; without edit access there is no Restore", async () => {
    convexMocks.query.mockResolvedValue({ content: "old text" });
    const onBack = vi.fn();
    const v1 = version("v1");
    const { rerender } = render(
      <ArtifactVersionView artifactId={artifactId} contentType="markdown" version={v1} canRestore fullWidth={false} onBack={onBack} />
    );

    expect((await screen.findByTestId("version-doc")).textContent).toBe("old text");
    expect(convexMocks.query).toHaveBeenCalledTimes(1);
    expect(convexMocks.query.mock.calls[0][1]).toEqual({ artifactId, versionId: "v1" });
    expect(document.body.textContent).toMatch(/Version from .* by Ann · Read-only/);

    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(onBack).toHaveBeenCalled());
    expect(convexMocks.restore).toHaveBeenCalledWith({ artifactId, versionId: "v1" });
    expect(toastMocks.success).toHaveBeenCalledWith("Version restored");

    // A version holding today's content restores nothing, and says so.
    convexMocks.restore.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(toastMocks.info).toHaveBeenCalledWith("Content already matches; nothing changed"));
    expect(toastMocks.success).toHaveBeenCalledTimes(1);
    onBack.mockClear();

    // A restore that finishes after another version was picked leaves that one on screen.
    let finish = () => {};
    convexMocks.restore.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve(true))));
    fireEvent.click(screen.getByRole("button", { name: "Restore this version" }));
    rerender(<ArtifactVersionView key="v2" artifactId={artifactId} contentType="markdown" version={version("v2")} canRestore fullWidth={false} onBack={onBack} />);
    finish();
    await waitFor(() => expect(convexMocks.restore).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onBack).not.toHaveBeenCalled();

    rerender(<ArtifactVersionView artifactId={artifactId} contentType="markdown" version={v1} canRestore={false} fullWidth={false} onBack={onBack} />);
    expect(screen.queryByRole("button", { name: "Restore this version" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to current" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    // Escape goes back to current too.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onBack).toHaveBeenCalledTimes(2);
  });
});
