"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseDiffFromFile, processFile, type FileDiffMetadata, type SelectedLineRange } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { format, isSameDay, isSameMinute, isThisYear, isToday } from "date-fns";
import { ChevronDown, ChevronUp, Code } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { ArtifactReadOnlyDoc } from "@/components/blocks/artifacts/artifact-editor";
import { usePatchDiffOptions } from "@/components/custom/diff/patch-file-sections";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAbsoluteTime } from "@/lib/format-relative-time";
import { useEscape, useVersionContent, VersionBanner, VersionContentSkeleton } from "./artifact-version-view";
import type { ComparePair } from "./artifact-versions-rail";
import { CHANGE_ATTR, versionDiffExtension } from "./version-diff";

type Props = {
  artifactId: Id<"artifacts">;
  contentType: "markdown" | "html";
  pair: ComparePair;
  fullWidth: boolean;
  onExit: () => void;
  /** One side can't be loaded: the other, by id, should stay for the next pick. */
  onSideMissing?: (keepId: Id<"artifactVersions">) => void;
};

/** What the body tells the banner, and the change it is asked to show (-1 for none). */
type ChangesProps = { active: number; onCount: (count: number) => void };

/**
 * Two versions compared, older → newer, read-only (docs/specs/project-artifacts.md#comparing-versions).
 * Each pair is read fresh, once; Current reads as the live doc's Markdown at that moment.
 */
export function ArtifactVersionCompareView(props: Props) {
  const { pair, onExit, contentType } = props;
  useEscape(onExit);
  // Kept across pairs; HTML has only source.
  const [markdownSource, setMarkdownSource] = useState(false);
  return (
    // The banner fits the pane, not the viewport: a docked rail or a narrow panel leaves it little room on a desktop.
    <div data-artifact-version-view className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      {/* A new pair remounts: no result of another pair, nor an earlier read of this one, shows. */}
      <Comparison
        key={`${pair.older._id}:${pair.newer._id}`}
        {...props}
        source={contentType === "html" || markdownSource}
        onToggleSource={contentType === "markdown" ? () => setMarkdownSource((source) => !source) : null}
      />
    </div>
  );
}

function Comparison({
  artifactId,
  contentType,
  pair,
  fullWidth,
  onExit,
  onSideMissing,
  source,
  onToggleSource,
}: Props & { source: boolean; onToggleSource: (() => void) | null }) {
  const older = useVersionContent(artifactId, pair.older._id);
  const newer = useVersionContent(artifactId, pair.newer._id);
  // While one side stays unreadable, the other stays pinned, also after a pick of the broken row.
  const keepId = older === null && newer != null ? pair.newer._id : newer === null && older != null ? pair.older._id : null;
  useEffect(() => {
    if (keepId && keepId !== pair.pinnedId) onSideMissing?.(keepId);
  }, [keepId, pair.pinnedId, onSideMissing]);
  // Counted per mode: a stale count from the other mode never shows.
  const [changes, setChanges] = useState<{ source: boolean; count: number; active: number } | null>(null);
  const shown = changes?.source === source ? changes : null;
  const onCount = useCallback(
    (count: number) => setChanges((last) => ({ source, count, active: last?.source === source && last.count === count ? last.active : -1 })),
    [source]
  );
  const active = shown?.active ?? -1;
  // Only Source pays for serializing again.
  const sourceText = useMemo(
    () => (source && older != null && newer != null ? sourcePair(older, newer, contentType === "markdown" && pair.newerIsCurrent) : null),
    [source, older, newer, contentType, pair.newerIsCurrent]
  );

  let body;
  if (older === undefined || newer === undefined) {
    body = source ? <SourceDiffSkeleton /> : <VersionContentSkeleton label="Loading comparison" contentType="markdown" fullWidth={fullWidth} />;
  } else if (older === null || newer === null) {
    const message =
      older === null && newer === null
        ? "These versions can't be loaded. Pick others in Version history."
        : `The ${older === null ? "older" : "newer"} version can't be loaded. Pick another one in Version history.`;
    body = <p className="px-4 py-6 text-sm text-muted-foreground">{message}</p>;
  } else if (source) {
    body = <SourceDiff name={contentType === "html" ? "version.html" : "version.md"} {...sourceText!} active={active} onCount={onCount} />;
  } else {
    // Against Current, equal docs serialize the same, so only two stored versions can differ in spelling alone.
    const spellingOnly = !pair.newerIsCurrent && endInNewline(older) !== endInNewline(newer);
    body = <MarkdownDiff older={older} newer={newer} spellingOnly={spellingOnly} fullWidth={fullWidth} active={active} onCount={onCount} />;
  }

  return (
    <>
      <VersionBanner className="@max-sm:gap-1 @max-sm:px-2">
        {/* Each side truncates on its own, so on phones both keep their author: two versions can share a time. */}
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <VersionLabel version={pair.older} other={pair.newer} />
          <span aria-hidden className="shrink-0">→</span>
          <span className="sr-only">to</span>
          <VersionLabel version={pair.newer} other={pair.older} newer />
          <span className="shrink-0 @max-2xl:hidden">· Read-only</span>
        </span>
        {onToggleSource ? (
          <TooltipExt content="Markdown source">
            <Button size="xs" variant={source ? "secondary" : "ghost"} className="cursor-pointer" aria-pressed={source} aria-label="Markdown source" onClick={onToggleSource}>
              <Code />
              <span className="@max-xl:hidden">Source</span>
            </Button>
          </TooltipExt>
        ) : null}
        <ChangeNavigator count={shown?.count ?? null} active={active} onGo={(next) => shown && setChanges({ ...shown, active: next })} />
        <Button size="xs" variant="ghost" className="cursor-pointer" data-version-back aria-label="Exit compare" onClick={onExit}>
          Exit<span className="@max-lg:hidden"> compare</span>
        </Button>
      </VersionBanner>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">{body}</div>
    </>
  );
}

/**
 * "2 of 7" with Previous and Next; no count while loading. An unavailable button is `aria-disabled`, not `disabled`:
 * it keeps focus, so a keyboard user stepping to the last change isn't dropped to the page.
 */
function ChangeNavigator({ count, active, onGo }: { count: number | null; active: number; onGo: (active: number) => void }) {
  // In a narrow pane, just the numbers: "2/7".
  const [label, short] =
    count === null ? ["", ""] : count === 0 ? ["No changes", "0"] : active < 0 ? [`${count} change${count === 1 ? "" : "s"}`, `–/${count}`] : [`${active + 1} of ${count}`, `${active + 1}/${count}`];
  const step = (name: string, Icon: typeof ChevronUp, target: number) => {
    const unavailable = !count || target < 0 || target >= count;
    return (
      <TooltipExt content={name}>
        <Button
          size="icon-xs"
          variant="ghost"
          className="cursor-pointer aria-disabled:cursor-default aria-disabled:opacity-50"
          aria-label={name}
          aria-disabled={unavailable}
          onClick={() => !unavailable && onGo(target)}
        >
          <Icon />
        </Button>
      </TooltipExt>
    );
  };
  return (
    <span className="flex shrink-0 items-center">
      {step("Previous change", ChevronUp, active <= 0 ? -1 : active - 1)}
      <span aria-live="polite" className="px-1 tabular-nums whitespace-nowrap">
        <span className="@max-md:hidden">{label}</span>
        <span className="@md:hidden">{short}</span>
      </span>
      {step("Next change", ChevronDown, active + 1)}
    </span>
  );
}

/**
 * Clock time, so a burst of writes stays apart: to the second when both sides share a minute. The date shows unless
 * it's today or the older side already shows it. A narrow pane leaves the author to screen readers.
 */
function VersionLabel({ version, other, newer = false }: { version: ArtifactVersion; other: ArtifactVersion; newer?: boolean }) {
  const { createdAt } = version;
  const time = isSameMinute(createdAt, other.createdAt) ? "pp" : "p";
  const date = isToday(createdAt) || (newer && isSameDay(createdAt, other.createdAt)) ? "" : isThisYear(createdAt) ? "MMM d, " : "MMM d, yyyy, ";
  return (
    <span className="min-w-0 truncate">
      <time title={formatAbsoluteTime(createdAt)}>{format(createdAt, date + time)}</time>
      <span className="@max-md:sr-only"> by {getAuthorLabel(version.authorName, version.attribution)}</span>
    </span>
  );
}

const NoDifferences = ({ spellingOnly = false }: { spellingOnly?: boolean }) => (
  <p className="px-4 py-6 text-sm text-muted-foreground">
    {spellingOnly ? "No differences in the rendered text. Source shows the Markdown changes." : "No differences. These versions have the same content."}
  </p>
);

/**
 * Both sides' source as the line diff reads it, ending in one newline. Current is the live doc serialized again,
 * so against it the other side is too: an agent's own spelling would otherwise show as changed.
 */
function sourcePair(older: string, newer: string, reserialize: boolean) {
  const { schema, parse, serialize } = artifactContentCodec();
  const text = (side: string) => endInNewline(reserialize ? serialize(schema.nodeFromJSON(parse(side)).toJSON()) : side);
  return { older: text(older), newer: text(newer) };
}

const endInNewline = (text: string) => text.replace(/\n*$/, "\n");

/** A ring on the active change's pieces, around a block's bleed (`--diff-ring`). A row's goes inside its cells: a row draws no shadow, and neighbors cover a cell's. */
const activeChangeStyle = (active: number) => {
  const piece = `[data-version-compare] [${CHANGE_ATTR}="${active}"]`;
  return `${piece}:not(tr) { box-shadow: var(--diff-ring, 0 0 0 2px var(--ring)) !important; } ${piece} > :is(td, th) { box-shadow: inset 0 0 0 2px var(--ring) !important; }`;
};

function MarkdownDiff({ older, newer, spellingOnly, fullWidth, active, onCount }: { older: string; newer: string; spellingOnly: boolean; fullWidth: boolean } & ChangesProps) {
  const ref = useRef<HTMLDivElement>(null);
  // Each side is parsed once: the newer doc goes to the editor as is. The plugin reports the count as it draws.
  const diff = useMemo(() => {
    const { schema, parse } = artifactContentCodec();
    const olderJson = parse(older);
    const newerJson = parse(newer);
    return schema.nodeFromJSON(olderJson).eq(schema.nodeFromJSON(newerJson)) ? null : { newerJson, extensions: [versionDiffExtension(olderJson, onCount)] };
  }, [older, newer, onCount]);
  useEffect(() => {
    if (!diff) onCount(0);
  }, [diff, onCount]);
  useEffect(() => {
    if (active >= 0) ref.current?.querySelector(`[${CHANGE_ATTR}="${active}"]`)?.scrollIntoView({ block: "center" });
  }, [active]);
  if (!diff) return <NoDifferences spellingOnly={spellingOnly} />;
  return (
    <div ref={ref} data-version-compare className="contents">
      {active >= 0 ? <style>{activeChangeStyle(active)}</style> : null}
      <ArtifactReadOnlyDoc content={diff.newerJson} fullWidth={fullWidth} ariaLabel="Version comparison" extensions={diff.extensions} />
    </div>
  );
}

/** The source diff's rows. */
function SourceDiffSkeleton() {
  return (
    <div aria-label="Loading comparison" className="space-y-2 p-4">
      {["w-3/4", "w-1/2", "w-5/6", "w-2/3", "w-1/3"].map((width) => (
        <Skeleton key={width} className={`h-4 ${width} rounded-sm`} />
      ))}
    </div>
  );
}

/** About as long as the rendered comparison's budget; past it, the source shows as one replacement. */
const SOURCE_DIFF_MS = 200;

const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));

/**
 * The line diff, given up after SOURCE_DIFF_MS: a long rewrite would otherwise freeze the page for seconds. Then every
 * line shows as replaced, in the patch the diff itself writes for two unalike files.
 */
function lineDiff(name: string, older: string, newer: string): FileDiffMetadata {
  const files = [{ name, contents: older }, { name, contents: newer }] as const;
  try {
    // `timeout` passes through to jsdiff, whose result is then empty, so the parse throws.
    return parseDiffFromFile(...files, { timeout: SOURCE_DIFF_MS } as Parameters<typeof parseDiffFromFile>[2], true);
  } catch {
    const side = (text: string, sign: string) =>
      linesOf(text).map((line) => `${sign}${line}\n`).join("") + (text && !text.endsWith("\n") ? "\\ No newline at end of file\n" : "");
    const range = (text: string) => `${linesOf(text).length ? 1 : 0},${linesOf(text).length}`;
    const patch = `--- ${name}\n+++ ${name}\n@@ -${range(older)} +${range(newer)} @@\n${side(older, "-")}${side(newer, "+")}`;
    return processFile(patch, { oldFile: files[0], newFile: files[1], throwOnError: true })!;
  }
}

/** Source as read, never run: HTML, or Markdown in source mode. Each block of changed lines is a change. */
function SourceDiff({ name, older, newer, active, onCount }: { name: string; older: string; newer: string } & ChangesProps) {
  const diffOptions = usePatchDiffOptions("unified", true);
  // Square word highlights, like the rendered diff's.
  const options = useMemo(() => ({ ...diffOptions, unsafeCSS: "[data-diff-span] { border-radius: 0; }" }), [diffOptions]);
  const ref = useRef<HTMLDivElement>(null);
  const { fileDiff, ranges } = useMemo(() => {
    const fileDiff = lineDiff(name, older, newer);
    const ranges = fileDiff.hunks.flatMap((hunk) =>
      hunk.hunkContent.flatMap((content): SelectedLineRange[] => {
        if (content.type !== "change") return [];
        // Line numbers start at 1; deleted lines show first.
        const deleted = { line: content.deletionLineIndex + 1, count: content.deletions, side: "deletions" as const };
        const added = { line: content.additionLineIndex + 1, count: content.additions, side: "additions" as const };
        const first = deleted.count ? deleted : added;
        const last = added.count ? added : deleted;
        return [{ start: first.line, side: first.side, end: last.line + last.count - 1, endSide: last.side }];
      })
    );
    return { fileDiff, ranges };
  }, [name, older, newer]);
  useEffect(() => onCount(ranges.length), [ranges, onCount]);
  const range = ranges[active] ?? null;
  useEffect(() => {
    if (!range) return;
    // The diff renders in its own shadow root.
    const rows = ref.current?.querySelector("diffs-container")?.shadowRoot;
    rows?.querySelector(`[data-line-type="change-${range.side === "deletions" ? "deletion" : "addition"}"][data-line="${range.start}"]`)?.scrollIntoView({ block: "center" });
  }, [range]);
  if (older === newer) return <NoDifferences />;
  return (
    <div ref={ref} className="min-w-0">
      <FileDiff fileDiff={fileDiff} options={options} selectedLines={range} className="min-w-0" />
    </div>
  );
}
