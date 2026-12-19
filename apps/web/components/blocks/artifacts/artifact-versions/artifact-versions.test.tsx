/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import type { Id } from "@/convex/_generated/dataModel";
import { ArtifactVersionCompareView, ArtifactVersionView, ArtifactVersionsRail, type ComparePair } from ".";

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
  // A comparison passes the parsed doc; it shows as JSON here.
  ArtifactReadOnlyDoc: ({ content, extensions }: { content: unknown; extensions?: unknown[] }) => (
    <div data-testid="version-doc" data-diff={String(Boolean(extensions?.length))}>
      {typeof content === "string" ? content : JSON.stringify(content)}
    </div>
  ),
}));
vi.mock("@pierre/diffs/react", () => ({
  // The selected lines are the active change.
  FileDiff: ({ fileDiff, selectedLines }: { fileDiff: { name: string; deletionLines: string[]; additionLines: string[] }; selectedLines: unknown }) => (
    <pre data-testid="source-diff" data-name={fileDiff.name} data-selected={JSON.stringify(selectedLines)}>
      {`${fileDiff.deletionLines.join("")}→${fileDiff.additionLines.join("")}`}
    </pre>
  ),
}));
vi.mock("@/components/custom/diff/patch-file-sections", () => ({ usePatchDiffOptions: () => ({}) }));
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
    render(<ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={onSelect} compare={null} onCompareChange={vi.fn()} />);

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
    const { rerender } = render(<ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={vi.fn()} compare={null} onCompareChange={vi.fn()} />);
    expect(screen.getByText("No history yet. Versions start with the next edit.")).toBeTruthy();

    convexMocks.paginated = { results: [], status: "LoadingFirstPage", loadMore: vi.fn() };
    rerender(<ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={vi.fn()} compare={null} onCompareChange={vi.fn()} />);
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
  // Not in "the rail lists versions…": these need versions at distinct times, and compare mode's own props.
  // Newest first, minutes apart: pairs order by time, not by row.
  const timed = (id: string, minutesAgo: number) => version(id, { createdAt: Date.now() - minutesAgo * 60_000 });

  test("Compare needs two versions, then pairs the viewed version, or the one before Current, with Current", () => {
    const [current, middle, oldest] = [timed("v3", 1), timed("v2", 2), timed("v1", 3)];
    convexMocks.paginated = { results: [current], status: "Exhausted", loadMore: vi.fn() };
    const onCompareChange = vi.fn();
    const rail = (selected: ArtifactVersion | null) => (
      <ArtifactVersionsRail artifactId={artifactId} selected={selected} onSelect={vi.fn()} compare={null} onCompareChange={onCompareChange} />
    );
    const { rerender } = render(rail(null));
    expect((screen.getByRole("button", { name: "Compare" }) as HTMLButtonElement).disabled).toBe(true);

    convexMocks.paginated = { results: [current, middle, oldest], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail(null));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: middle, newer: current, pinnedId: "v3" });
    rerender(rail(oldest));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: current, pinnedId: "v1" });
    // A viewed version on a page the reopened rail hasn't loaded yet still starts the comparison.
    const paged = timed("v0", 90);
    rerender(rail(paged));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: paged, newer: current, pinnedId: "v0" });

    // A write that keeps missed typing records both versions at one time: the history's order breaks the tie.
    const [write, typing] = [timed("w2", 1), version("w1", { createdAt: 0 })];
    typing.createdAt = write.createdAt;
    convexMocks.paginated = { results: [write, typing], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail(null));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w2" });
  });

  test("in compare mode rows pick the pair, labeled older and newer, and the row picked last stays", () => {
    const [current, middle, oldest] = [timed("v3", 1), timed("v2", 2), timed("v1", 3)];
    convexMocks.paginated = { results: [current, middle, oldest], status: "Exhausted", loadMore: vi.fn() };
    const onSelect = vi.fn();
    const onCompareChange = vi.fn();
    const rail = (compare: ComparePair) => (
      <ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={onSelect} compare={compare} onCompareChange={onCompareChange} />
    );
    const { rerender } = render(rail({ older: oldest, newer: current, pinnedId: oldest._id }));
    const rows = screen.getAllByRole("listitem");
    expect(rows[0].textContent).toContain("Newer");
    expect(rows[2].textContent).toContain("Older");
    // Pair membership is pressed, not current: two rows can't both be current.
    expect(rows.map((row) => row.querySelector("button")?.getAttribute("aria-pressed"))).toEqual(["true", "false", "true"]);
    expect(rows.some((row) => row.querySelector("button")?.hasAttribute("aria-current"))).toBe(false);

    // The pinned side (picked last) stays; the other is replaced, and the pair is ordered older → newer.
    fireEvent.click(rows[1].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: middle, pinnedId: "v2" });
    expect(onSelect).not.toHaveBeenCalled();
    // Tapping the pinned row keeps the pair but still reports the pick, so a floating rail closes.
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: current, pinnedId: "v1" });

    // A pair from older pages, after the rail reopened on the first page: still ordered by time, the pinned side kept.
    const [v45, v40] = [timed("v45", 300), timed("v40", 200)];
    rerender(rail({ older: v45, newer: v40, pinnedId: v40._id }));
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: v40, newer: oldest, pinnedId: "v1" });
    rerender(rail({ older: v45, newer: current, pinnedId: v45._id }));
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: v45, newer: oldest, pinnedId: "v1" });

    // Tied times, picked in either order and from a reopened rail: the history's order, and an unloaded row is older.
    const [write, typing] = [timed("w2", 0.5), timed("w1", 0.5)];
    typing.createdAt = write.createdAt;
    convexMocks.paginated = { results: [write, typing, oldest], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail({ older: oldest, newer: write, pinnedId: write._id }));
    fireEvent.click(screen.getAllByRole("listitem")[1].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w1" });
    rerender(rail({ older: oldest, newer: typing, pinnedId: typing._id }));
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w2" });
    const offPage = { ...typing, _id: "w0" as Id<"artifactVersions"> };
    rerender(rail({ older: oldest, newer: offPage, pinnedId: offPage._id }));
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: offPage, newer: write, pinnedId: "w2" });

    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith(null);
  });

  // The version view's test reads one version; a comparison reads two per pair, so each case gets its own reads.
  describe("comparison", () => {
    const onExit = vi.fn();
    const view = (older: string, newer: string, contentType: "markdown" | "html" = "markdown") => (
      <ArtifactVersionCompareView artifactId={artifactId} contentType={contentType} pair={{ older: version(older), newer: version(newer) }} fullWidth={false} onExit={onExit} />
    );
    /** Answers each read from `contents`; a read listed in `held` waits until released. */
    const serve = (contents: Record<string, string | null>, held: string[] = []) => {
      const releases: Array<() => void> = [];
      convexMocks.query.mockImplementation(async (_query: unknown, { versionId }: { versionId: string }) => {
        if (held.includes(versionId)) {
          held.splice(held.indexOf(versionId), 1);
          await new Promise<void>((resolve) => releases.push(resolve));
        }
        return contents[versionId] === null ? null : { content: contents[versionId] };
      });
      return () => releases.splice(0).forEach((release) => release());
    };
    const NO_DIFFERENCES = "No differences. These versions have the same content.";
    /** Whether Previous and Next are unavailable. */
    const navigation = () => ["Previous change", "Next change"].map((name) => screen.getByRole("button", { name }).getAttribute("aria-disabled"));

    test("a late result for an earlier pair never shows", async () => {
      // v2 and v3 spell the same doc differently: no differences.
      const release = serve({ v1: "# Old", v2: "# New", v3: "New\n===" }, ["v1"]);
      const { rerender } = render(view("v1", "v3"));
      expect(screen.getByLabelText("Loading comparison")).toBeTruthy();
      rerender(view("v2", "v3"));
      expect(await screen.findByText(NO_DIFFERENCES)).toBeTruthy();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByText(NO_DIFFERENCES)).toBeTruthy();
      expect(screen.queryByTestId("version-doc")).toBeNull();
      // Nothing to step through; the source still shows the spelling change.
      expect(screen.getByText("No changes")).toBeTruthy();
      expect(navigation()).toEqual(["true", "true"]);
      fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
      expect(screen.getByTestId("source-diff").textContent).toBe("# New→New\n===");
      expect(screen.getByText("1 change")).toBeTruthy();
    });

    test("coming back to a pair reads it again, so a changed Current shows its own comparison", async () => {
      const contents: Record<string, string | null> = { v1: "# Old", v2: "# Two", v3: "# New" };
      serve(contents);
      const { rerender } = render(view("v1", "v3"));
      expect((await screen.findByTestId("version-doc")).textContent).toContain('"text":"New"');
      const release = serve(contents, ["v2"]);
      rerender(view("v2", "v3"));
      contents.v3 = "# Newest";
      rerender(view("v1", "v3"));
      expect(screen.getByLabelText("Loading comparison")).toBeTruthy();
      expect((await screen.findByTestId("version-doc")).textContent).toContain('"text":"Newest"');
      release();
    });

    test("an unreadable side says which one, or both", async () => {
      serve({ v0: null, v2: "# New", v9: null });
      const { rerender } = render(view("v0", "v2"));
      expect(await screen.findByText("The older version can't be loaded.")).toBeTruthy();
      rerender(view("v2", "v9"));
      expect(await screen.findByText("The newer version can't be loaded.")).toBeTruthy();
      rerender(view("v0", "v9"));
      expect(await screen.findByText("These versions can't be loaded.")).toBeTruthy();
    });

    test("Markdown draws the comparison on the newer doc; HTML compares source; Escape exits", async () => {
      serve({ v1: "# Old", v2: "# New" });
      const { rerender } = render(view("v1", "v2"));
      await waitFor(() => expect(screen.getByTestId("version-doc").dataset.diff).toBe("true"));
      // Both sides keep their author at every width: two versions can share a time.
      const banner = screen.getByRole("button", { name: "Exit compare" }).parentElement!;
      expect(banner.textContent?.match(/by Ann/g)).toHaveLength(2);
      expect([...banner.querySelectorAll('[class*="hidden"]')].some((hidden) => hidden.textContent?.includes("Ann"))).toBe(false);
      // Source keeps the pair, shows the Markdown as read, and counts its own changes.
      const toggle = screen.getByRole("button", { name: "Markdown source" });
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("source-diff").textContent).toBe("# Old→# New");
      expect(screen.getByTestId("source-diff").dataset.name).toBe("version.md");
      expect(screen.getByText("1 change")).toBeTruthy();
      expect(screen.getByTestId("source-diff").dataset.selected).toBe("null");
      fireEvent.click(screen.getByRole("button", { name: "Next change" }));
      expect(screen.getByText("1 of 1")).toBeTruthy();
      expect(JSON.parse(screen.getByTestId("source-diff").dataset.selected!)).toEqual({ start: 1, side: "deletions", end: 1, endSide: "additions" });
      expect(navigation()).toEqual(["true", "true"]);
      // A new pair keeps the mode and counts again.
      serve({ v1: "# Old", v2: "# New", v3: "A\n\nSame.\n\nB", v4: "X\n\nSame.\n\nY" });
      rerender(view("v3", "v4"));
      expect(await screen.findByText("2 changes")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Markdown source" }).getAttribute("aria-pressed")).toBe("true");
      // A rewrite too long to match in time shows as one replacement of every line, without freezing the page.
      const list = (word: string) => Array.from({ length: 6000 }, (_, k) => `- ${word} item ${k}`).join("\n");
      serve({ v1: "# Old", v2: "# New", v5: list("old"), v6: list("new") });
      const started = performance.now();
      rerender(view("v5", "v6"));
      expect(await screen.findByText("1 change")).toBeTruthy();
      expect(performance.now() - started).toBeLessThan(1500);
      expect(screen.getByTestId("source-diff").textContent).toBe(`${list("old")}→${list("new")}`);
      rerender(view("v1", "v2", "html"));
      await waitFor(() => expect(screen.getByTestId("source-diff").textContent).toBe("# Old→# New"));
      // HTML is source only.
      expect(screen.queryByRole("button", { name: "Markdown source" })).toBeNull();
      expect(screen.getByTestId("source-diff").dataset.name).toBe("version.html");
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onExit).toHaveBeenCalledTimes(1);
    });
  });
});
