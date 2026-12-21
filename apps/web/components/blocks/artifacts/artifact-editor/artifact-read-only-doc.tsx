"use client";

import { useMemo } from "react";
import type { AnyExtension, JSONContent } from "@tiptap/react";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { cn } from "@/lib/utils";
import { ARTIFACT_EDITOR_EXTENSIONS } from "./code-block-view";

/**
 * Markdown (or a doc already parsed from it) shown as the editor shows it, read-only and with no live doc: an earlier
 * version, say. `extensions` (a comparison's decorations) are read once, at mount.
 */
export function ArtifactReadOnlyDoc({
  content,
  fullWidth,
  ariaLabel,
  extensions,
}: {
  content: string | JSONContent;
  fullWidth: boolean;
  ariaLabel: string;
  extensions?: AnyExtension[];
}) {
  const value = useMemo(() => JSON.stringify(typeof content === "string" ? artifactContentCodec().parse(content) : content), [content]);
  const schemaExtensions = useMemo(() => [...ARTIFACT_EDITOR_EXTENSIONS, ...(extensions ?? [])], [extensions]);
  return (
    <TaskDescriptionEditor
      sync={null}
      value={value}
      disabled
      showToolbar={false}
      schemaExtensions={schemaExtensions}
      ariaLabel={ariaLabel}
      borderless
      // Not the disabled editor's dimming: over the panel it shows as a tinted box, and the banner already says Read-only.
      className="flex min-w-0 flex-1 flex-col opacity-100"
      editorContentClassName={cn("px-4 py-6 text-base md:py-10 md:pl-19 md:pr-10", !fullWidth && "mx-auto w-full max-w-240")}
    />
  );
}
