"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation } from "convex/react";
import { RotateCcw } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ArtifactVersion } from "@/convex/artifacts/lib/validators";
import { getAuthorLabel } from "@/convex/cli/lib/runtimes/registry";
import { ArtifactReadOnlyDoc } from "@/components/blocks/artifacts/artifact-editor";
import { HtmlArtifactFrame } from "@/components/blocks/artifacts/html-artifact-frame";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { showConvexErrorToast } from "@/lib/errors";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format-relative-time";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * An earlier version, read-only, with Back to current and (for editors) Restore this version.
 * Its content is read once: a closed version never changes (docs/specs/project-artifacts.md#versions).
 */
export function ArtifactVersionView({
  artifactId,
  contentType,
  version,
  canRestore,
  fullWidth,
  onBack,
}: {
  artifactId: Id<"artifacts">;
  contentType: "markdown" | "html";
  version: ArtifactVersion;
  canRestore: boolean;
  fullWidth: boolean;
  onBack: () => void;
}) {
  const restore = useMutation(api.artifacts.artifacts.restoreArtifactVersion);
  const content = useVersionContent(artifactId, version._id);
  const [isRestoring, setIsRestoring] = useState(false);
  // Picking another version remounts this view; a restore finishing after that must not leave the new pick.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  useEscape(onBack);

  const handleRestore = async () => {
    setIsRestoring(true);
    try {
      if (!(await restore({ artifactId, versionId: version._id }))) {
        toast.info("Content already matches; nothing changed");
        return;
      }
      toast.success("Version restored");
      if (mounted.current) onBack();
    } catch (error) {
      showConvexErrorToast(error, "Could not restore this version");
    } finally {
      if (mounted.current) setIsRestoring(false);
    }
  };

  return (
    <div data-artifact-version-view className="flex min-h-0 min-w-0 flex-1 flex-col">
      <VersionBanner>
        {/* Short, time first: at phone widths the buttons leave it little room. */}
        <span className="min-w-0 flex-1 truncate">
          Version from <time title={formatAbsoluteTime(version.createdAt)}>{formatRelativeTime(version.createdAt)}</time> by{" "}
          {getAuthorLabel(version.authorName, version.attribution)} · Read-only
        </span>
        <Button size="xs" variant="ghost" className="cursor-pointer" data-version-back aria-label="Back to current" onClick={onBack}>
          Back<span className="max-sm:hidden"> to current</span>
        </Button>
        {canRestore ? (
          <Button size="xs" className="cursor-pointer" aria-label="Restore this version" onClick={handleRestore} disabled={isRestoring || content == null}>
            <RotateCcw /> Restore<span className="max-sm:hidden"> this version</span>
          </Button>
        ) : null}
      </VersionBanner>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {content === undefined ? (
          <VersionContentSkeleton label="Loading version" contentType={contentType} fullWidth={fullWidth} />
        ) : content === null ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">This version can&apos;t be loaded.</p>
        ) : contentType === "html" ? (
          <HtmlArtifactFrame html={content} title={version.name} />
        ) : (
          <ArtifactReadOnlyDoc content={content} fullWidth={fullWidth} ariaLabel="Artifact version" />
        )}
      </div>
    </div>
  );
}

/** A version's content, read once (a closed version never changes): undefined while loading, null when unreadable. */
export function useVersionContent(artifactId: Id<"artifacts">, versionId: Id<"artifactVersions">): string | null | undefined {
  const convex = useConvex();
  const [loaded, setLoaded] = useState<{ versionId: Id<"artifactVersions">; content: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    convex
      .query(api.artifacts.artifacts.getTaskArtifact, { artifactId, versionId })
      .then((artifact) => !cancelled && setLoaded({ versionId, content: artifact?.content ?? null }))
      .catch(() => !cancelled && setLoaded({ versionId, content: null }));
    return () => {
      cancelled = true;
    };
  }, [convex, artifactId, versionId]);
  return loaded?.versionId === versionId ? loaded.content : undefined;
}

/** Escape leaves the version view, unless something on top (a menu, the ToC) claimed it. */
export function useEscape(onEscape: () => void) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onEscape();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onEscape]);
}

/** One line at a fixed height: a floating history rail starts just below it (top-10). */
export function VersionBanner({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex h-10 shrink-0 items-center gap-2 border-b border-border bg-muted px-4 text-xs", className)}>{children}</div>;
}

/** HTML fills the pane; the read-only doc has no toolbar, so text lines at its padding. */
export function VersionContentSkeleton({ label, contentType, fullWidth }: { label: string; contentType: "markdown" | "html"; fullWidth: boolean }) {
  if (contentType === "html") return <Skeleton aria-label={label} className="m-4 flex-1 rounded-md" />;
  return (
    <div aria-label={label} className={cn("space-y-3 px-4 py-6 md:py-10 md:pl-19 md:pr-10", !fullWidth && "mx-auto w-full max-w-240")}>
      <Skeleton className="h-8 w-64 max-w-full rounded-sm" />
      <Skeleton className="h-4 w-full rounded-sm" />
      <Skeleton className="h-4 w-5/6 rounded-sm" />
      <Skeleton className="h-4 w-2/3 rounded-sm" />
    </div>
  );
}
