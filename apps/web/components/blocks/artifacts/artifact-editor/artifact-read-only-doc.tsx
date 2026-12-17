"use client";

import { useMemo } from "react";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { cn } from "@/lib/utils";
import { ARTIFACT_EDITOR_EXTENSIONS } from "./code-block-view";

/** Markdown shown as the editor shows it, read-only and with no live doc: an earlier version, say. */
export function ArtifactReadOnlyDoc({ content, fullWidth, ariaLabel }: { content: string; fullWidth: boolean; ariaLabel: string }) {
  const value = useMemo(() => JSON.stringify(artifactContentCodec().parse(content)), [content]);
  return (
    <TaskDescriptionEditor
      sync={null}
      value={value}
      disabled
      showToolbar={false}
      schemaExtensions={ARTIFACT_EDITOR_EXTENSIONS}
      ariaLabel={ariaLabel}
      borderless
      // Not the disabled editor's dimming: over the panel it shows as a tinted box, and the banner already says Read-only.
      className="flex min-w-0 flex-1 flex-col opacity-100"
      editorContentClassName={cn("px-4 py-6 text-base md:py-10 md:pl-19 md:pr-10", !fullWidth && "mx-auto w-full max-w-240")}
    />
  );
}
