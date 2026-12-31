"use client";

import { ConvexError } from "convex/values";
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { Extension, type Editor } from "@tiptap/react";
import { Plugin } from "@tiptap/pm/state";
import { useMutation } from "convex/react";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { CollaborativeDoc } from "@/components/blocks/collaboration";
import { TaskDescriptionEditor } from "@/components/blocks/tasks/task-description-editor";
import { ArtifactEditorSkeleton } from "@/components/blocks/artifacts/task-artifact-panel-skeleton";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useElementWidth } from "@/hooks/browser/use-element-width";
import { uploadToStorage } from "@/hooks/uploads/use-storage-upload-queue";
import { getContentType } from "@/lib/tasks/files";
import { readLocalString, writeLocalString } from "@/lib/browser/local-storage";
import { artifactContentCodec } from "@/convex/lib/contracts/taskDescription";
import { dataImageSources } from "@/convex/lib/contracts/artifactImages";
import { errors } from "@/convex/artifacts/errors";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { ARTIFACT_EDITOR_EXTENSIONS } from "./code-block-view";
import { MarkdownPaste } from "./markdown-paste";
import { ArtifactSlashMenu } from "./slash-menu";
import { ArtifactSourceEditor } from "./artifact-source-editor";
import { InlineTableOfContents } from "./inline-table-of-contents";
import { MobileTableOfContents } from "./mobile-table-of-contents";
import { tocHeadingsFromTitles, type TocHeading } from "./toc-headings";

/** The doc's headings in DOM order. */
function docHeadings(doc: ProseMirrorNode): TocHeading[] {
  const entries: Array<{ depth: TocHeading["depth"]; title: string }> = [];
  doc.descendants((node) => {
    if (node.type.name === "heading") entries.push({ depth: node.attrs.level as TocHeading["depth"], title: node.textContent });
    return !node.isTextblock;
  });
  return tocHeadingsFromTitles(entries);
}

/** Uploads an image as a project file and returns its `/files/<id>` link (docs/specs/project-files.md). */
function useProjectImageUpload(projectId: Id<"projects">) {
  const generateUploadUrl = useMutation(api.projects.files.generateUploadUrl);
  const createProjectFile = useMutation(api.projects.files.createProjectFile);
  return useCallback(
    async (file: File) => {
      const storageId = await uploadToStorage(await generateUploadUrl({ projectId }), file, getContentType(file));
      const result = await createProjectFile({ projectId, storageId, fileName: file.name || "image" });
      if (!result.ok) throw new ConvexError(result.error);
      return result.url;
    },
    [createProjectFile, generateUploadUrl, projectId]
  );
}

// The server refuses a step with a data: image, and a refused step would block every later save (docs/specs/task-artifacts.md#images).
const RefuseDataImages = Extension.create({
  name: "refuseDataImages",
  addProseMirrorPlugins: () => [
    new Plugin({
      filterTransaction: (tr) => {
        if (!tr.steps.some((step) => dataImageSources(step.toJSON()).length > 0)) return true;
        toast.error("Images can't be data: URLs", { id: "artifact-data-image", description: "Add the image with Insert image, or paste the image file itself." });
        return false;
      },
    }),
  ],
});
const EDITOR_EXTENSIONS = [...ARTIFACT_EDITOR_EXTENSIONS, RefuseDataImages, ArtifactSlashMenu];

// The MDXEditor-era key, so a pin set there still applies.
const TOC_PINNED_STORAGE_KEY = "convoy.mdx-editor.toc-pinned";
const PINNED_TOC_WIDTH = 240;
/** The pinned sidebar plus a readable editor beside it. */
const MIN_PINNED_EDITOR_WIDTH = 720;
/** `max-w-240`, the narrow measure below. */
const NARROW_MEASURE_WIDTH = 960;
const CRAMPED_EDITOR_WIDTH = 480;

const sameHeadings = (a: TocHeading[], b: TocHeading[]) =>
  a.length === b.length && a.every((heading, i) => heading.id === b[i].id && heading.depth === b[i].depth && heading.title === b[i].title);

/**
 * A Markdown artifact in the live Tiptap editor (docs/specs/task-artifacts.md#live-editing).
 * `markdownRef` reads the editor's current doc as Markdown, for Download. `onEditor` gets the editor, live or read copy.
 * `sourceMode` shows the doc as Markdown text, editable when the doc is live (#source-mode).
 */
export function ArtifactDocEditor(props: {
  artifactId: Id<"artifacts">;
  projectId: Id<"projects">;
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
  /** Whether the narrow measure can bind, i.e. the text column is wider than it; the width toggle hides when not. */
  onCanNarrowChange?: (canNarrow: boolean) => void;
  /** Rendered between the toolbar and the doc, on the doc's measure. */
  titleInput?: ReactNode;
}) {
  const { artifactId, projectId, content, title, readOnly, fullWidth, scrollContainerRef, markdownRef, onEditor, sourceMode = false } = props;
  const isMobile = useIsMobile();
  const uploadImage = useProjectImageUpload(projectId);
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
  const [headings, setHeadings] = useState<TocHeading[]>([]);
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
  const [tocPinned, setTocPinnedState] = useState(() => readLocalString(TOC_PINNED_STORAGE_KEY) === "true");
  const setTocPinned = useCallback((next: boolean) => {
    setTocPinnedState(next);
    writeLocalString(TOC_PINNED_STORAGE_KEY, String(next));
  }, []);
  // Too narrow for the sidebar and a readable editor beside it: the rail stands in, and the preference stays.
  const editorWidth = useElementWidth(rootRef);
  const roomToPin = editorWidth === null || editorWidth >= MIN_PINNED_EDITOR_WIDTH;
  const pinned = tocPinned && roomToPin && !isMobile && !sourceMode;
  const textColumnWidth = editorWidth === null ? null : editorWidth - (pinned ? PINNED_TOC_WIDTH : 0);
  const canNarrow = textColumnWidth === null || textColumnWidth > NARROW_MEASURE_WIDTH;
  // A narrow editor (beside docked comments) gives the text its side gutters.
  const cramped = textColumnWidth !== null && textColumnWidth < CRAMPED_EDITOR_WIDTH;
  const { onCanNarrowChange } = props;
  useEffect(() => onCanNarrowChange?.(canNarrow), [canNarrow, onCanNarrowChange]);
  const measureClassName = cn(
    "px-4",
    cramped ? "md:pr-4" : "md:pr-10",
    pinned || cramped ? "md:pl-10" : "md:pl-19",
    !fullWidth && "mx-auto w-full max-w-240"
  );

  return (
    <div ref={rootRef} className={cn("relative flex flex-1 flex-col", pinned && "md:flex-row")}>
      {/* Keyed on the editor: the live editor replacing a read copy applies the URL hash again. Hidden, not
          unmounted, in source mode, so coming back doesn't apply it a second time. */}
      {!isMobile && (
        <div hidden={sourceMode} className="contents">
          <InlineTableOfContents key={editor?.instanceId} {...toc} pinned={tocPinned && roomToPin} onPinnedChange={roomToPin ? setTocPinned : undefined} />
        </div>
      )}
      <CollaborativeDoc
        key={artifactId}
        syncApi={api.artifacts.artifactSync}
        docId={artifactId}
        readOnly={readOnly}
        loading={<ArtifactEditorSkeleton fullWidth={fullWidth} tocPinned={pinned} />}
      >
        {/* No live doc (a viewer, or `open` failed): the read copy, read-only, since nothing would save edits. */}
        {(sync, presence) => (
          <TaskDescriptionEditor
            sync={sync}
            value={sync ? null : readCopyDoc()}
            disabled={readOnly || !sync}
            schemaExtensions={EDITOR_EXTENSIONS}
            ariaLabel="Artifact editor"
            placeholder="Start writing…"
            borderless
            className={cn("flex min-w-0 flex-1 flex-col", sourceMode && "hidden")}
            beforeContent={
              props.titleInput ? <div className={cn(measureClassName, "pt-6 md:pt-10")}>{props.titleInput}</div> : undefined
            }
            editorContentClassName={cn(measureClassName, "py-6 text-base md:py-10", props.titleInput && "pt-6 md:pt-6")}
            toolbarPaste={editor && sync && !readOnly && !sourceMode ? <MarkdownPaste editor={editor} /> : null}
            toolbarEnd={
              <>
                {presence}
                {isMobile ? <MobileTableOfContents {...toc} /> : null}
              </>
            }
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
