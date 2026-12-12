"use client";

import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import { Extension, type Editor } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import { useMutation } from "convex/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CollaborativeDoc } from "@/components/blocks/collaboration";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";
import { ArtifactEditorSkeleton } from "@/components/blocks/tasks/task-artifact-panel-skeleton";
import { MdxInlineTableOfContents } from "@/components/mdx-editor/inline-table-of-contents";
import { tocHeadingsFromTitles, type MdxTocHeading } from "@/components/mdx-editor/lib/extract-mdx-headings";
import { MdxMobileTableOfContents } from "@/components/mdx-editor/mobile-table-of-contents";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { uploadToStorage } from "@/hooks/uploads/use-storage-upload-queue";
import { getContentType } from "@/lib/tasks/files";
import { useNavigationLocation } from "@/lib/navigation";
import { artifactContentCodec, dataImageSources } from "@/convex/lib/contracts/taskDescription";
import { errors } from "@/convex/tasks/errors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { ARTIFACT_EDITOR_EXTENSIONS } from "./code-block-view";
import { ArtifactSourceEditor } from "./artifact-source-editor";

/** `?editor=tiptap` opens Markdown artifacts in the live editor until it becomes the default (OS-2894). */
export function useLiveArtifactEditorOptIn(): boolean {
  return new URLSearchParams(useNavigationLocation().search).get("editor") === "tiptap";
}

/** The doc's headings in DOM order, with the MDX editor's ids. */
function docHeadings(doc: ProseMirrorNode): MdxTocHeading[] {
  const entries: Array<{ depth: MdxTocHeading["depth"]; title: string }> = [];
  doc.descendants((node) => {
    if (node.type.name === "heading") entries.push({ depth: node.attrs.level as MdxTocHeading["depth"], title: node.textContent });
    return !node.isTextblock;
  });
  return tocHeadingsFromTitles(entries);
}

/** Uploads an image as a project file and returns its `/files/<id>` link (docs/specs/project-files.md). */
function useProjectImageUpload(taskId: Id<"tasks">) {
  const generateUploadUrl = useMutation(api.projects.files.generateUploadUrl);
  const createProjectFile = useMutation(api.projects.files.createProjectFile);
  return useCallback(
    async (file: File) => {
      const storageId = await uploadToStorage(await generateUploadUrl({ taskId }), file, getContentType(file));
      const result = await createProjectFile({ taskId, storageId, fileName: file.name || "image" });
      if (!result.ok) throw new Error(result.error);
      return result.url;
    },
    [createProjectFile, generateUploadUrl, taskId]
  );
}

// The server refuses a step with a data: image, and a refused step would block every later save (docs/specs/task-artifacts.md#images).
const RefuseDataImages = Extension.create({
  name: "refuseDataImages",
  addProseMirrorPlugins: () => [
    new Plugin({
      filterTransaction: (tr) => {
        if (!tr.steps.some((step) => dataImageSources(step.toJSON()).length > 0)) return true;
        toast.error("Images can't be data: URLs", { id: "artifact-data-image", description: errors.ARTIFACT_DATA_IMAGE });
        return false;
      },
    }),
  ],
});
const EDITOR_EXTENSIONS = [...ARTIFACT_EDITOR_EXTENSIONS, RefuseDataImages];

const sameHeadings = (a: MdxTocHeading[], b: MdxTocHeading[]) =>
  a.length === b.length && a.every((heading, i) => heading.id === b[i].id && heading.depth === b[i].depth && heading.title === b[i].title);

/**
 * A Markdown artifact in the live Tiptap editor (docs/specs/task-artifacts.md#live-editing).
 * `markdownRef` reads the editor's current doc as Markdown, for Download. `onEditor` gets the editor, live or read copy.
 * `sourceMode` shows the doc as Markdown text, editable when the doc is live (#source-mode).
 */
export function ArtifactDocEditor(props: {
  artifactId: Id<"taskArtifacts">;
  taskId: Id<"tasks">;
  content: string;
  title: string;
  readOnly: boolean;
  fullWidth: boolean;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  markdownRef: MutableRefObject<(() => string) | null>;
  onEditor?: (editor: Editor | null) => void;
  sourceMode?: boolean;
  /** Applies a pending source edit; false when it was refused and stays in the text. */
  flushSourceRef?: MutableRefObject<(() => boolean) | null>;
}) {
  const { artifactId, taskId, content, title, readOnly, fullWidth, scrollContainerRef, markdownRef, onEditor, sourceMode = false } = props;
  const isMobile = useIsMobile();
  const uploadImage = useProjectImageUpload(taskId);
  const rootRef = useRef<HTMLDivElement>(null);
  const ownFlushSourceRef = useRef<(() => boolean) | null>(null);
  const flushSourceRef = props.flushSourceRef ?? ownFlushSourceRef;
  const [{ editor, live }, setEditorState] = useState<{ editor: Editor | null; live: boolean }>({ editor: null, live: false });
  const setEditor = useCallback(
    (next: Editor | null, nextLive = false) => {
      setEditorState({ editor: next, live: nextLive });
      onEditor?.(next);
    },
    [onEditor]
  );
  // Download reads the live doc; the read-only copy downloads the stored string instead (the panel's fallback).
  const onLiveEditor = useCallback(
    (next: Editor | null) => {
      setEditor(next, true);
      // A source edit still in its pause goes into the doc first.
      markdownRef.current = next
        ? () => {
            if (flushSourceRef.current?.() === false) throw new Error(errors.ARTIFACT_DATA_IMAGE);
            return artifactContentCodec().serialize(next.getJSON());
          }
        : null;
    },
    [flushSourceRef, markdownRef, setEditor]
  );
  const [headings, setHeadings] = useState<MdxTocHeading[]>([]);
  useEffect(() => {
    if (!editor) return;
    const sync = () => setHeadings((current) => {
      const next = docHeadings(editor.state.doc);
      return sameHeadings(current, next) ? current : next;
    });
    sync();
    // `transaction`, not `update`: a read-only copy takes new content with `emitUpdate: false`.
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => transaction.docChanged && sync();
    editor.on("transaction", onTransaction);
    return () => void editor.off("transaction", onTransaction);
  }, [editor]);
  // Parsed only when shown: a live editor ignores it, and the read copy changes on every snapshot.
  const readCopyRef = useRef<{ content: string; doc: string } | null>(null);
  const readCopyDoc = () => {
    if (readCopyRef.current?.content !== content) readCopyRef.current = { content, doc: JSON.stringify(artifactContentCodec().parse(content)) };
    return readCopyRef.current.doc;
  };
  const toc = { headings, editorRootRef: rootRef, scrollContainerRef, title };

  return (
    <div ref={rootRef} className="relative flex flex-1 flex-col">
      {!isMobile && !sourceMode && <MdxInlineTableOfContents {...toc} />}
      <CollaborativeDoc
        key={artifactId}
        syncApi={api.tasks.artifactSync}
        docId={artifactId}
        readOnly={readOnly}
        loading={<ArtifactEditorSkeleton />}
      >
        {/* No live doc (a viewer, or `open` failed): the read copy, read-only, since nothing would save edits. */}
        {(sync) => (
          <TaskDescriptionEditor
            sync={sync}
            value={sync ? null : readCopyDoc()}
            disabled={readOnly || !sync}
            schemaExtensions={EDITOR_EXTENSIONS}
            ariaLabel="Artifact editor"
            placeholder="Start writing…"
            borderless
            className={cn("flex flex-1 flex-col", sourceMode && "hidden")}
            editorContentClassName={cn("px-4 py-6 md:py-10 md:pl-19 md:pr-10", !fullWidth && "mx-auto w-full max-w-240")}
            toolbarEnd={isMobile ? <MdxMobileTableOfContents {...toc} /> : null}
            onEditor={sync ? onLiveEditor : setEditor}
            uploadImage={uploadImage}
          />
        )}
      </CollaborativeDoc>
      {/* The hidden editor keeps syncing, so the text follows the live doc. */}
      {sourceMode && editor && (
        <ArtifactSourceEditor key={editor.instanceId} editor={editor} readOnly={readOnly || !live} flushRef={flushSourceRef} />
      )}
    </div>
  );
}
