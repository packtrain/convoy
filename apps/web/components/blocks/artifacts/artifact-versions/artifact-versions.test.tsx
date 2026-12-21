/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import type { Id } from "@/convex/_generated/dataModel";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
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
    // Focus handed to the rail while it loads holds on the rail, then moves to the selected row.
    const rail = screen.getByRole("complementary", { name: "Version history" });
    rail.focus();
    expect(document.activeElement).toBe(rail);
    convexMocks.paginated = { results: [version("v2"), version("v1")], status: "Exhausted", loadMore: vi.fn() };
    rerender(<ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={vi.fn()} compare={null} onCompareChange={vi.fn()} />);
    expect(document.activeElement?.getAttribute("aria-current")).toBe("true");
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
    // A disabled button shows no tooltip, so the reason sits in the rail.
    expect(screen.getByText("Compare needs two versions.")).toBeTruthy();

    convexMocks.paginated = { results: [current, middle, oldest], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail(null));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: middle, newer: current, pinnedId: "v3", newerIsCurrent: true });
    rerender(rail(oldest));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: current, pinnedId: "v1", newerIsCurrent: true });
    // A viewed version on a page the reopened rail hasn't loaded yet still starts the comparison.
    const paged = timed("v0", 90);
    rerender(rail(paged));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: paged, newer: current, pinnedId: "v0", newerIsCurrent: true });

    // A write that keeps missed typing records both versions at one time: the history's order breaks the tie.
    const [write, typing] = [timed("w2", 1), version("w1", { createdAt: 0 })];
    typing.createdAt = write.createdAt;
    convexMocks.paginated = { results: [write, typing], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail(null));
    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w2", newerIsCurrent: true });
  });

  test("in compare mode rows pick the pair, labeled older and newer, and the row picked last stays", () => {
    const [current, middle, oldest] = [timed("v3", 1), timed("v2", 2), timed("v1", 3)];
    convexMocks.paginated = { results: [current, middle, oldest], status: "Exhausted", loadMore: vi.fn() };
    const onSelect = vi.fn();
    const onCompareChange = vi.fn();
    const rail = (compare: ComparePair) => (
      <ArtifactVersionsRail artifactId={artifactId} selected={null} onSelect={onSelect} compare={compare} onCompareChange={onCompareChange} />
    );
    const { rerender } = render(rail({ older: oldest, newer: current, pinnedId: oldest._id, newerIsCurrent: true }));
    const rows = screen.getAllByRole("listitem");
    // One badge a row: Current in the pair reads as both.
    expect([...rows[0].querySelectorAll('[data-slot="badge"]')].map((badge) => badge.textContent)).toEqual(["Newer · Current"]);
    expect(rows[2].textContent).toContain("Older");
    // The hint names the side the next pick replaces.
    expect(screen.getByText("Pick a version to replace Newer.")).toBeTruthy();
    // Pair membership is pressed, not current: two rows can't both be current.
    expect(rows.map((row) => row.querySelector("button")?.getAttribute("aria-pressed"))).toEqual(["true", "false", "true"]);
    expect(rows.some((row) => row.querySelector("button")?.hasAttribute("aria-current"))).toBe(false);

    // The pinned side (picked last) stays; the other is replaced, and the pair is ordered older → newer.
    fireEvent.click(rows[1].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: middle, pinnedId: "v2", newerIsCurrent: false });
    expect(onSelect).not.toHaveBeenCalled();
    // Tapping the pinned row keeps the pair but still reports the pick, so a floating rail closes.
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: oldest, newer: current, pinnedId: "v1", newerIsCurrent: true });

    // A pair from older pages, after the rail reopened on the first page: still ordered by time, the pinned side kept.
    const [v45, v40] = [timed("v45", 300), timed("v40", 200)];
    rerender(rail({ older: v45, newer: v40, pinnedId: v40._id, newerIsCurrent: false }));
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: v40, newer: oldest, pinnedId: "v1", newerIsCurrent: false });
    rerender(rail({ older: v45, newer: current, pinnedId: v45._id, newerIsCurrent: true }));
    fireEvent.click(rows[2].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: v45, newer: oldest, pinnedId: "v1", newerIsCurrent: false });

    // Tied times, picked in either order and from a reopened rail: the history's order, and an unloaded row is older.
    const [write, typing] = [timed("w2", 0.5), timed("w1", 0.5)];
    typing.createdAt = write.createdAt;
    convexMocks.paginated = { results: [write, typing, oldest], status: "Exhausted", loadMore: vi.fn() };
    rerender(rail({ older: oldest, newer: write, pinnedId: write._id, newerIsCurrent: true }));
    fireEvent.click(screen.getAllByRole("listitem")[1].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w1", newerIsCurrent: true });
    rerender(rail({ older: oldest, newer: typing, pinnedId: typing._id, newerIsCurrent: false }));
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: typing, newer: write, pinnedId: "w2", newerIsCurrent: true });
    const offPage = { ...typing, _id: "w0" as Id<"artifactVersions"> };
    rerender(rail({ older: oldest, newer: offPage, pinnedId: offPage._id, newerIsCurrent: false }));
    fireEvent.click(screen.getAllByRole("listitem")[0].querySelector("button")!);
    expect(onCompareChange).toHaveBeenLastCalledWith({ older: offPage, newer: write, pinnedId: "w2", newerIsCurrent: true });

    fireEvent.click(screen.getByRole("button", { name: "Compare" }));
    expect(onCompareChange).toHaveBeenLastCalledWith(null);
  });

  // The version view's test reads one version; a comparison reads two per pair, so each case gets its own reads.
  describe("comparison", () => {
    const onExit = vi.fn();
    const onSideMissing = vi.fn();
    const view = (
      older: string | ArtifactVersion,
      newer: string | ArtifactVersion,
      contentType: "markdown" | "html" = "markdown",
      newerIsCurrent = false,
      pinned: "older" | "newer" = "newer"
    ) => {
      const sides = { older: typeof older === "string" ? version(older) : older, newer: typeof newer === "string" ? version(newer) : newer };
      const pair = { ...sides, newerIsCurrent, pinnedId: sides[pinned]._id };
      return (
        <ArtifactVersionCompareView artifactId={artifactId} contentType={contentType} pair={pair} fullWidth={false} onExit={onExit} onSideMissing={onSideMissing} />
      );
    };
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
    // Rendered, when only the Markdown spelling differs.
    const SPELLING_ONLY = "No differences in the rendered text. Source shows the Markdown changes.";
    /** Whether Previous and Next are unavailable. */
    const navigation = () => ["Previous change", "Next change"].map((name) => screen.getByRole("button", { name }).getAttribute("aria-disabled"));

    test("a late result for an earlier pair never shows", async () => {
      // v2 and v3 spell the same doc differently: no differences.
      const release = serve({ v1: "# Old", v2: "# New", v3: "New\n===" }, ["v1"]);
      const { rerender } = render(view("v1", "v3"));
      expect(screen.getByLabelText("Loading comparison")).toBeTruthy();
      rerender(view("v2", "v3"));
      expect(await screen.findByText(SPELLING_ONLY)).toBeTruthy();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByText(SPELLING_ONLY)).toBeTruthy();
      expect(screen.queryByTestId("version-doc")).toBeNull();
      // Nothing to step through; the source still shows the spelling change.
      expect(screen.getByText("No changes")).toBeTruthy();
      expect(navigation()).toEqual(["true", "true"]);
      fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
      expect(screen.getByTestId("source-diff").textContent).toBe("# New\n→New\n===\n");
      expect(screen.getByText("1 change")).toBeTruthy();

      // Current is the live doc serialized again, so the other side goes through the same serializer: an agent's own
      // spelling, a padded table, an escaped `+`, and a final newline are no changes there.
      const raw = "| a | b |\n|---|---|\n| 1 | +2 |\n\n_a_ here\n";
      const { schema, parse, serialize } = artifactContentCodec();
      serve({ v4: raw, v5: serialize(schema.nodeFromJSON(parse(raw)).toJSON()) });
      rerender(view("v4", "v5", "markdown", true));
      expect(await screen.findByText(NO_DIFFERENCES)).toBeTruthy();
      expect(screen.getByText("No changes")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Markdown source" }));
      expect(screen.getByText(NO_DIFFERENCES)).toBeTruthy();
      expect(screen.getByText("No changes")).toBeTruthy();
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
      const { rerender } = render(view("v0", "v2", "markdown", false, "older"));
      // The rail picks another pair.
      expect(await screen.findByText("The older version can't be loaded. Pick another one in Version history.")).toBeTruthy();
      // The side that loaded stays, so the next pick replaces the broken one.
      expect(onSideMissing).toHaveBeenCalledExactlyOnceWith("v2");
      onSideMissing.mockClear();
      rerender(view("v2", "v9", "markdown", false, "newer"));
      expect(await screen.findByText("The newer version can't be loaded. Pick another one in Version history.")).toBeTruthy();
      expect(onSideMissing).toHaveBeenCalledExactlyOnceWith("v2");
      // Once v2 is pinned, picking the broken row again pins it; while it stays broken, v2 is pinned back.
      onSideMissing.mockClear();
      rerender(view("v2", "v9", "markdown", false, "older"));
      expect(onSideMissing).not.toHaveBeenCalled();
      rerender(view("v2", "v9", "markdown", false, "newer"));
      await waitFor(() => expect(onSideMissing).toHaveBeenCalledExactlyOnceWith("v2"));
      // An empty version loaded fine.
      onSideMissing.mockClear();
      serve({ v0: null, v3: "", v9: null });
      rerender(view("v0", "v3", "markdown", false, "older"));
      expect(await screen.findByText("The older version can't be loaded. Pick another one in Version history.")).toBeTruthy();
      expect(onSideMissing).toHaveBeenCalledExactlyOnceWith("v3");
      onSideMissing.mockClear();
      rerender(view("v0", "v9"));
      expect(await screen.findByText("These versions can't be loaded. Pick others in Version history.")).toBeTruthy();
      expect(onSideMissing).not.toHaveBeenCalled();
    });

    test("Markdown draws the comparison on the newer doc; HTML compares source; Escape exits", async () => {
      serve({ v1: "# Old", v2: "# New" });
      const { rerender } = render(view("v1", "v2"));
      await waitFor(() => expect(screen.getByTestId("version-doc").dataset.diff).toBe("true"));
      // Both sides name their author; a narrow pane leaves it to screen readers, so the times keep the room.
      const banner = screen.getByRole("button", { name: "Exit compare" }).parentElement!;
      expect(banner.textContent?.match(/by Ann/g)).toHaveLength(2);
      expect([...banner.querySelectorAll('[class*="sr-only"]')].filter((part) => part.textContent?.includes("by Ann"))).toHaveLength(2);
      // Each side shows its clock time, to the second when both fall in one minute: agent writes come in bursts.
      // The clock is fixed: today's versions have no date.
      vi.useFakeTimers({ now: new Date("2030-06-15T12:00:00"), toFake: ["Date"] });
      onTestFinished(() => void vi.useRealTimers());
      const at = (id: string, time: string) => version(id, { createdAt: new Date(`2030-${time}`).getTime() });
      rerender(view(at("v1", "03-04T19:02:13"), at("v2", "03-04T19:05:41")));
      // A date both sides share shows once.
      await waitFor(() => expect(banner.textContent).toContain("Mar 4, 7:02 PM by Ann→to7:05 PM by Ann"));
      rerender(view(at("v1", "03-04T19:02:13"), at("v2", "03-04T19:02:41")));
      await waitFor(() => expect(banner.textContent).toContain("Mar 4, 7:02:13 PM by Ann→to7:02:41 PM by Ann"));
      rerender(view(at("v1", "03-04T19:02:13"), at("v2", "03-05T08:00:00")));
      await waitFor(() => expect(banner.textContent).toContain("Mar 4, 7:02 PM by Ann→toMar 5, 8:00 AM by Ann"));
      // Today's versions need no date.
      rerender(view(at("v1", "06-15T09:00:13"), at("v2", "06-15T09:04:00")));
      await waitFor(() => expect(banner.textContent).toContain("9:00 AM by Ann→to9:04 AM by Ann"));
      // Another year's date carries the year.
      rerender(view(version("v1", { createdAt: new Date("2029-12-31T09:00:00").getTime() }), at("v2", "06-15T09:04:00")));
      await waitFor(() => expect(banner.textContent).toContain("Dec 31, 2029, 9:00 AM by Ann→to9:04 AM by Ann"));
      vi.useRealTimers();
      rerender(view("v1", "v2"));
      await waitFor(() => expect(screen.getByTestId("version-doc").dataset.diff).toBe("true"));
      // Source keeps the pair, shows the Markdown as read, and counts its own changes.
      const toggle = screen.getByRole("button", { name: "Markdown source" });
      expect(toggle.getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByTestId("source-diff").textContent).toBe("# Old\n→# New\n");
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
      // A narrow pane's count: no change picked yet.
      expect(screen.getByText("–/2")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Markdown source" }).getAttribute("aria-pressed")).toBe("true");
      // A rewrite too long to match in time shows as one replacement of every line, without freezing the page.
      const list = (word: string) => Array.from({ length: 6000 }, (_, k) => `- ${word} item ${k}`).join("\n");
      serve({ v1: "# Old", v2: "# New", v5: list("old"), v6: list("new") });
      const started = performance.now();
      rerender(view("v5", "v6"));
      expect(await screen.findByText("1 change")).toBeTruthy();
      expect(performance.now() - started).toBeLessThan(1500);
      expect(screen.getByTestId("source-diff").textContent).toBe(`${list("old")}\n→${list("new")}\n`);
      rerender(view("v1", "v2", "html"));
      await waitFor(() => expect(screen.getByTestId("source-diff").textContent).toBe("# Old\n→# New\n"));
      // HTML is source only.
      expect(screen.queryByRole("button", { name: "Markdown source" })).toBeNull();
      expect(screen.getByTestId("source-diff").dataset.name).toBe("version.html");
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onExit).toHaveBeenCalledTimes(1);
    });
  });
});
