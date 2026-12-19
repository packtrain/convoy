"use client";

import { useMemo } from "react";
import { MultiFileDiff } from "@pierre/diffs/react";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { ArtifactReadOnlyDoc } from "@/components/blocks/artifacts/artifact-editor";
import { usePatchDiffOptions } from "@/components/custom/diff/patch-file-sections";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format-relative-time";
import { useEscape, useVersionContent, VersionBanner, VersionContentSkeleton } from "./artifact-version-view";
import { versionDiffExtension } from "./version-diff";

type Props = {
  artifactId: Id<"artifacts">;
  contentType: "markdown" | "html";
  pair: { older: ArtifactVersion; newer: ArtifactVersion };
  fullWidth: boolean;
  onExit: () => void;
};

/**
 * Two versions compared, older → newer, read-only (docs/specs/project-artifacts.md#comparing-versions).
 * Each pair is read fresh, once; Current reads as the live doc's Markdown at that moment.
 */
export function ArtifactVersionCompareView(props: Props) {
  const { pair, onExit } = props;
  useEscape(onExit);
  return (
    <div data-artifact-version-view className="flex min-h-0 min-w-0 flex-1 flex-col">
      <VersionBanner>
        {/* Each side truncates on its own, so on phones both keep their author: two versions can share a time. */}
        <span className="flex min-w-0 flex-1 items-center gap-1">
          <VersionLabel version={pair.older} />
          <span aria-hidden className="shrink-0">→</span>
          <span className="sr-only">to</span>
          <VersionLabel version={pair.newer} />
          <span className="shrink-0 max-sm:hidden">· Read-only</span>
        </span>
        <Button size="xs" variant="ghost" className="cursor-pointer" data-version-back aria-label="Exit compare" onClick={onExit}>
          Exit<span className="max-sm:hidden"> compare</span>
        </Button>
      </VersionBanner>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {/* A new pair remounts: no result of another pair, nor an earlier read of this one, shows. */}
        <Comparison key={`${pair.older._id}:${pair.newer._id}`} {...props} />
      </div>
    </div>
  );
}

function Comparison({ artifactId, contentType, pair, fullWidth }: Props) {
  const older = useVersionContent(artifactId, pair.older._id);
  const newer = useVersionContent(artifactId, pair.newer._id);
  if (older === undefined || newer === undefined) {
    return contentType === "html" ? <SourceDiffSkeleton /> : <VersionContentSkeleton label="Loading comparison" contentType="markdown" fullWidth={fullWidth} />;
  }
  if (older === null || newer === null) {
    const message = older === null && newer === null ? "These versions can't be loaded." : `The ${older === null ? "older" : "newer"} version can't be loaded.`;
    return <p className="px-4 py-6 text-sm text-muted-foreground">{message}</p>;
  }
  return contentType === "html" ? <HtmlSourceDiff older={older} newer={newer} /> : <MarkdownDiff older={older} newer={newer} fullWidth={fullWidth} />;
}

function VersionLabel({ version }: { version: ArtifactVersion }) {
  return (
    <span className="min-w-0 truncate">
      <time title={formatAbsoluteTime(version.createdAt)}>{formatRelativeTime(version.createdAt)}</time> by{" "}
      {getAuthorLabel(version.authorName, version.attribution)}
    </span>
  );
}

const NoDifferences = () => <p className="px-4 py-6 text-sm text-muted-foreground">No differences. These versions have the same content.</p>;

function MarkdownDiff({ older, newer, fullWidth }: { older: string; newer: string; fullWidth: boolean }) {
  // Each side is parsed once: the newer doc goes to the editor as is.
  const diff = useMemo(() => {
    const { schema, parse } = artifactContentCodec();
    const olderJson = parse(older);
    const newerJson = parse(newer);
    return schema.nodeFromJSON(olderJson).eq(schema.nodeFromJSON(newerJson)) ? null : { newerJson, extensions: [versionDiffExtension(olderJson)] };
  }, [older, newer]);
  if (!diff) return <NoDifferences />;
  return <ArtifactReadOnlyDoc content={diff.newerJson} fullWidth={fullWidth} ariaLabel="Version comparison" extensions={diff.extensions} />;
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

/** HTML compares as source, never run. */
function HtmlSourceDiff({ older, newer }: { older: string; newer: string }) {
  const options = usePatchDiffOptions("unified", true);
  if (older === newer) return <NoDifferences />;
  return <MultiFileDiff oldFile={{ name: "older.html", contents: older }} newFile={{ name: "newer.html", contents: newer }} options={options} className="min-w-0" />;
}
