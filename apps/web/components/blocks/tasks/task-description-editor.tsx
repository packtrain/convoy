"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { EditorContent, EditorContext, useEditor, type AnyExtension, type Editor, type JSONContent } from "@tiptap/react";
import { useMutation } from "convex/react";
import { toast } from "@/lib/toast";
import { Copy, MoreHorizontal } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { api } from "@/convex/_generated/api";

// --- Tiptap Core Extensions ---
import { NodeSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { Typography } from "@tiptap/extension-typography";
import { Placeholder } from "@tiptap/extension-placeholder";
import { Selection } from "@tiptap/extensions";
import { Dropcursor } from "@tiptap/extensions";
import { FileHandler } from "@tiptap/extension-file-handler";
import { getContentType } from "@/lib/tasks/files";
import {
  TASK_DESCRIPTION_SCHEMA_EXTENSIONS,
  serializeTaskDescriptionDocAsMarkdown,
} from "@/lib/tasks/task-description-markdown";

// --- UI Primitives ---
import { Spacer } from "@/components/tiptap-ui-primitive/spacer";
import {
  Toolbar,
  ToolbarGroup,
  ToolbarSeparator,
} from "@/components/tiptap-ui-primitive/toolbar";

// --- Tiptap Node styles (installed template expects these globals) ---
import "@/components/tiptap-node/blockquote-node/blockquote-node.scss";
import "@/components/tiptap-node/code-block-node/code-block-node.scss";
import "@/components/tiptap-node/horizontal-rule-node/horizontal-rule-node.scss";
import "@/components/tiptap-node/list-node/list-node.scss";
import "@/components/tiptap-node/image-node/image-node.scss";
import "@/components/tiptap-node/heading-node/heading-node.scss";
import "@/components/tiptap-node/paragraph-node/paragraph-node.scss";
import "@/components/tiptap-node/table-node/table-node.scss";

// --- Tiptap UI ---
import { HeadingDropdownMenu } from "@/components/tiptap-ui/heading-dropdown-menu";
import { ListDropdownMenu } from "@/components/tiptap-ui/list-dropdown-menu";
import { BlockquoteButton } from "@/components/tiptap-ui/blockquote-button";
import { CodeBlockButton } from "@/components/tiptap-ui/code-block-button";
import { LinkPopover } from "@/components/tiptap-ui/link-popover";
import { MarkButton } from "@/components/tiptap-ui/mark-button";
import { UndoRedoButton } from "@/components/tiptap-ui/undo-redo-button";

import { Button, ButtonGroup } from "@/components/tiptap-ui-primitive/button";
import { ImagePlusIcon } from "@/components/tiptap-icons/image-plus-icon";
import { Card, CardBody } from "@/components/tiptap-ui-primitive/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/tiptap-ui-primitive/dropdown-menu";
import { useElementWidth } from "@/hooks/browser/use-element-width";


import { cn } from "@/lib/utils";
import { getErrorMessage } from "@/lib/errors";
import { insertUploadedImages } from "@/lib/editor/image-upload-placeholders";
import { uploadToStorage } from "@/hooks/uploads/use-storage-upload-queue";
import { isForbiddenImageSrc } from "@/convex/lib/contracts/artifactImages";
import { CollaborativeDoc, type SyncedContent } from "@/components/blocks/collaboration";
import { InsertTableButton, TableMenu } from "@/components/blocks/tasks/task-description-table-controls";

// Content height above which a collapsible description is clipped. See docs/specs/task-description-editor.md.
const COLLAPSED_DESCRIPTION_HEIGHT_PX = 240;
// Below this toolbar width, secondary actions move into the More menu. See docs/specs/task-description-editor.md.
const TOOLBAR_OVERFLOW_WIDTH_PX = 560;

type ProseMirrorDoc = {
  type: "doc";
  content?: unknown;
};

function selectImageNodeFromEvent(view: EditorView, event: Event): boolean {
  const target = event.target;
  if (!(target instanceof Element)) return false;

  const img = target.closest("img");
  if (!img) return false;
  if (!view.dom.contains(img)) return false;

  // Ignore emoji images from the template.
  if (img.closest('[data-type="emoji"]')) return false;

  // Prefer coords-based lookup (more reliable than posAtDOM for atoms like images).
  // `dragstart` is a DragEvent (MouseEvent-like), so we only require clientX/clientY.
  if (
    !("clientX" in event) ||
    !("clientY" in event) ||
    typeof (event as { clientX?: unknown }).clientX !== "number" ||
    typeof (event as { clientY?: unknown }).clientY !== "number"
  ) {
    return false;
  }

  const { clientX, clientY } = event as { clientX: number; clientY: number };
  const coords = view.posAtCoords({ left: clientX, top: clientY });
  if (!coords) return false;

  const { state, dispatch } = view;
  const candidates = [coords.inside, coords.pos, coords.pos - 1, coords.pos + 1].filter(
    (n): n is number => typeof n === "number" && n >= 0
  );

  let nodePos: number | null = null;
  for (const candidate of candidates) {
    const node = state.doc.nodeAt(candidate);
    if (node?.type?.name === "image") {
      nodePos = candidate;
      break;
    }
  }
  if (nodePos == null) return false;

  // Avoid redundant transactions.
  if (state.selection instanceof NodeSelection && state.selection.from === nodePos) return true;

  dispatch(state.tr.setSelection(NodeSelection.create(state.doc, nodePos)));
  return true;
}

function isProseMirrorDoc(value: unknown): value is ProseMirrorDoc {
  if (typeof value !== "object" || value === null) return false;
  const maybe = value as Record<string, unknown>;
  return maybe.type === "doc";
}

function parseDescriptionToDoc(value: string | null | undefined): JSONContent {
  const trimmed = value?.trim();
  if (!trimmed) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isProseMirrorDoc(parsed)) {
      return parsed as JSONContent;
    }
  } catch {
    // fall through to legacy plaintext handling
  }

  // Legacy plaintext: wrap into a single paragraph
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: trimmed }],
      },
    ],
  };
}

function serializeEditorContent(editor: { getJSON: () => JSONContent; isEmpty: boolean }): string | null {
  if (editor.isEmpty) return null;
  return JSON.stringify(editor.getJSON());
}

/** A pasted `data:` image as a file, decoded by the browser byte for byte; null when it isn't an image. */
async function dataUrlToFile(dataUrl: string): Promise<File | null> {
  // The Response's own bytes and type: under jsdom on Node 24 its Blob has no arrayBuffer().
  const response = await fetch(dataUrl);
  const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  return type.startsWith("image/") ? new File([await response.arrayBuffer()], `pasted-image.${type.split("/")[1].split("+")[0]}`, { type }) : null;
}

/** Pasted HTML without the images a browser would read as `data:`: Tiptap's own filter misses ` data:` and a tab in the scheme. */
function withoutDataImages(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const refused = [...doc.querySelectorAll("img")].filter((img) => isForbiddenImageSrc(img.getAttribute("src")));
  if (refused.length === 0) return html;
  refused.forEach((img) => img.remove());
  return doc.body.innerHTML;
}

/** Either joins a live doc through `sync`, or saves the whole document, debounced, through `onSave`. */
type TaskDescriptionEditorMode =
  | { sync: SyncedContent | null; onSave?: never }
  | { onSave: (value: string | null) => void; sync?: never };

export function TaskDescriptionEditor(props: TaskDescriptionEditorMode & {
  value: string | null | undefined;
  disabled?: boolean;
  debounceMs?: number;
  placeholder?: string;
  className?: string;
  editorContentClassName?: string;
  showToolbar?: boolean;
  borderless?: boolean;
  /** Clip long content until the user clicks Show more or focuses the editor. */
  collapsible?: boolean;
  /** Schema-affecting extensions, shared with the server's codec. */
  schemaExtensions?: AnyExtension[];
  ariaLabel?: string;
  toolbarPaste?: ReactNode;
  /** Rendered at the toolbar's end. */
  toolbarEnd?: ReactNode;
  /** Rendered between the toolbar and the content, outside its click-to-focus area. */
  beforeContent?: ReactNode;
  onEditor?: (editor: Editor | null) => void;
  /** Uploads a pasted, picked or dropped image and returns its URL; given, the editor also takes image drops. Default: a task attachment, no drops. */
  uploadImage?: (file: File) => Promise<string>;
}) {
  const {
    value,
    onSave,
    sync,
    disabled = false,
    // Long enough to sit through a normal typing pause; blur and unmount still
    // flush, so nothing waits on it. See docs/specs/task-activity-log.md#coalescing.
    debounceMs = 3000,
    placeholder = "What is this task about?",
    className,
    editorContentClassName,
    showToolbar = true,
    borderless = false,
    collapsible = false,
    schemaExtensions = TASK_DESCRIPTION_SCHEMA_EXTENSIONS,
    ariaLabel = "Task description editor",
    toolbarPaste,
    toolbarEnd,
    beforeContent,
    onEditor,
    uploadImage,
  } = props;

  const generateUploadUrl = useMutation(api.tasks.attachments.generateTaskAttachmentUploadUrl);
  const registerPendingUpload = useMutation(api.tasks.attachments.registerPendingUploadedAttachment);

  const isFocusedRef = useRef(false);
  const isSettingContentRef = useRef(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const [isPickingImage, setIsPickingImage] = useState(false);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const toolbarWidth = useElementWidth(toolbarRef);
  // The end content (a facepile, say) takes room from the actions.
  const toolbarEndRef = useRef<HTMLDivElement>(null);
  const toolbarEndWidth = useElementWidth(toolbarEndRef) ?? 0;
  const compactToolbar = toolbarWidth !== null && toolbarWidth - toolbarEndWidth < TOOLBAR_OVERFLOW_WIDTH_PX + (toolbarPaste ? 40 : 0);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // undefined = no pending save; null = pending "clear description"; string = pending JSON string
  const pendingValueRef = useRef<string | null | undefined>(undefined);
  const lastSentValueRef = useRef<string | null>(value ?? null);

  // Only used for editor initialization. External changes are handled via the sync effect below.
  const [initialContent] = useState<JSONContent>(() => sync?.content ?? parseDescriptionToDoc(value));
  const contentRef = useRef<HTMLDivElement>(null);
  const [isExpanded, setIsExpanded] = useState(!collapsible);
  const [isOverflowing, setIsOverflowing] = useState(false);

  const flush = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingValueRef.current;
    pendingValueRef.current = undefined;

    // No pending save request
    if (pending === undefined) return;

    // Save "clear description"
    if (pending === null) {
      if (lastSentValueRef.current !== null) {
        lastSentValueRef.current = null;
        onSave?.(null);
      }
      return;
    }

    if (pending !== lastSentValueRef.current) {
      lastSentValueRef.current = pending;
      onSave?.(pending);
    }
  }, [onSave]);

  const scheduleSave = useCallback(
    (next: string | null) => {
      pendingValueRef.current = next;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        flush();
      }, debounceMs);
    },
    [debounceMs, flush]
  );

  const uploadImageAndGetUrl = useCallback(
    async (file: File): Promise<string> => {
      if (uploadImage) return uploadImage(file);
      const storageId = await uploadToStorage(await generateUploadUrl({}), file, getContentType(file));
      // Registering claims the blob for this user (OS-1901) and returns its URL.
      const url = await registerPendingUpload({ storageId });
      if (!url) {
        throw new Error("Failed to get image URL");
      }
      return url;
    },
    [generateUploadUrl, registerPendingUpload, uploadImage]
  );

  const handlePickImage = useCallback(() => {
    // Keep toolbar button visually "active" while the native picker is open.
    setIsPickingImage(true);
    const handleFocus = () => {
      setIsPickingImage(false);
      window.removeEventListener("focus", handleFocus);
    };
    window.addEventListener("focus", handleFocus);
    imageInputRef.current?.click();
  }, []);

  // The paste handler is fixed at creation; it reaches the editor through this.
  const editorRef = useRef<Editor | null>(null);
  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    editorProps: {
      attributes: {
        autocomplete: "off",
        autocorrect: "off",
        autocapitalize: "off",
        "aria-label": ariaLabel,
        "data-task-description-editor": "true",
        // Keep `tiptap` so the template's `.tiptap.ProseMirror` styles apply (incl. dropcursor positioning)
        class: "tiptap task-description-editor",
      },
      // An image paste uploads (docs/specs/task-artifacts.md#images). Other HTML, like spreadsheet cells or a page with text, pastes as content.
      handlePaste: (view, event) => {
        const data = event.clipboardData;
        const current = editorRef.current;
        if (!data || !current) return false;
        const html = data.getData("text/html");
        const body = html ? new DOMParser().parseFromString(html, "text/html").body : null;
        const onlyImage = body && !body.textContent?.trim() && body.querySelectorAll("img").length === 1 ? body.querySelector("img") : null;
        if (html && !onlyImage) return false;
        const src = onlyImage?.getAttribute("src");
        const files = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
        const { from, to } = view.state.selection;
        if (files.length > 0) {
          void insertUploadedImages(current, { from, to }, files, uploadImageAndGetUrl);
          return true;
        }
        // Tiptap's image refuses data: sources, so a browser's data: <img> is uploaded instead.
        if (!src || !isForbiddenImageSrc(src)) return false;
        void dataUrlToFile(src.replace(/[\t\n\r]/g, "").trim())
          .then(async (file) => {
            if (file) return insertUploadedImages(current, { from, to }, [file], uploadImageAndGetUrl);
            toast.error("Image paste failed", { description: "The pasted data isn't an image." });
          })
          .catch((error) => toast.error("Image paste failed", { description: getErrorMessage(error, String(error)) }));
        return true;
      },
      transformPastedHTML: withoutDataImages,
      handleClick: (view, _pos, event) => {
        // Fallback path: if ProseMirror doesn't report the clicked node as "image",
        // still try to select based on the DOM target.
        return selectImageNodeFromEvent(view, event);
      },
      handleClickOn: (view, _pos, node, nodePos, event) => {
        if (node.type.name !== "image") return false;

        // Ignore emoji images from the template.
        const target = event.target;
        if (target instanceof Element && target.closest('[data-type="emoji"]')) return false;

        const { state, dispatch } = view;
        if (state.selection instanceof NodeSelection && state.selection.from === nodePos) return true;

        dispatch(state.tr.setSelection(NodeSelection.create(state.doc, nodePos)));
        // Returning true prevents ProseMirror from placing a text cursor on mouseup.
        return true;
      },
      handleDOMEvents: {
        mousedown: (view, event) => {
          // Only for primary button. Returning `false` keeps native drag behavior.
          if (event instanceof MouseEvent && event.button !== 0) return false;
          // Make the outline appear immediately before dragging starts.
          selectImageNodeFromEvent(view, event);
          return false;
        },
        dragstart: (view, event) => {
          // Backup: ensure selection is still set when the drag begins.
          selectImageNodeFromEvent(view, event);
          return false;
        },
      },
    },
    extensions: [
      // Schema-affecting extensions are shared with the server; the rest only add behavior.
      ...schemaExtensions,
      Typography,
      Dropcursor.configure({
        color: "var(--tt-brand-color-500)",
        width: 2,
        class: "prosemirror-dropcursor",
      }),
      // Drops only with an own uploader: the task sidebar already owns file DnD.
      ...(uploadImage
        ? [FileHandler.configure({ onDrop: (ed, files, pos) => void insertUploadedImages(ed, { from: pos, to: pos }, files, uploadImage) })]
        : []),
      Selection,
      Placeholder.configure({ placeholder }),
      ...(sync?.extensions ?? []),
    ],
    content: initialContent,
    onUpdate: ({ editor: ed }) => {
      // A synced doc sends its own steps (docs/specs/task-description-editor.md#live-editing).
      if (isSettingContentRef.current || sync) return;
      const serialized = serializeEditorContent(ed);
      scheduleSave(serialized);
    },
    onFocus: () => {
      isFocusedRef.current = true;
      setIsExpanded(true);
    },
    onBlur: () => {
      isFocusedRef.current = false;
      flush();
    },
  });

  const handleCopyMarkdown = useCallback(async () => {
    if (!editor) return;

    if (!navigator.clipboard?.writeText) {
      toast.error("Clipboard is unavailable");
      return;
    }

    try {
      const markdown = serializeTaskDescriptionDocAsMarkdown(editor.getJSON());
      await navigator.clipboard.writeText(markdown);
      toast.success("Copied as Markdown");
    } catch (err) {
      const message = getErrorMessage(err, String(err));
      toast.error("Markdown copy failed", { description: message });
    }
  }, [editor]);

  const renderCopyMarkdownButton = (text?: string) => (
    <Button
      type="button"
      data-style="ghost"
      role="button"
      tabIndex={-1}
      aria-label="Copy as markdown"
      tooltip={text ? undefined : "Copy as Markdown"}
      onPointerDown={(e) => {
        // Match other toolbar buttons: don't steal focus from the editor.
        e.preventDefault();
      }}
      onClick={(e) => {
        if (e.defaultPrevented) return;
        void handleCopyMarkdown();
      }}
    >
      <Copy className="tiptap-button-icon" />
      {text ? <span className="tiptap-button-text">{text}</span> : null}
    </Button>
  );

  // Keep lastSentValueRef in sync with server value
  useEffect(() => {
    if (!isFocusedRef.current) {
      lastSentValueRef.current = value ?? null;
    }
  }, [value]);

  // If the server value changes externally while not focused, reflect it in the editor.
  useEffect(() => {
    if (!editor || sync) return;
    if (isFocusedRef.current) return;
    // Our own save echoed back: setContent would only move upload placeholders to the top.
    if ((value ?? null) === serializeEditorContent(editor)) return;

    const nextDoc = parseDescriptionToDoc(value);

    isSettingContentRef.current = true;
    editor.commands.setContent(nextDoc, { emitUpdate: false });
    isSettingContentRef.current = false;
  }, [editor, sync, value]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (isExpanded || !content) return;
    const measure = () =>
      setIsOverflowing(content.scrollHeight > COLLAPSED_DESCRIPTION_HEIGHT_PX);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [editor, isExpanded, value]);

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // `useEditor` sets `editable` only at creation; permission can load or change after the doc.
  // A layout effect, so the remounted toolbar buttons (keyed below) read the new value. The empty
  // transaction re-runs editor-state selectors, such as a code block's language picker.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed || editor.isEditable === !disabled) return;
    editor.setEditable(!disabled, false);
    editor.view.dispatch(editor.state.tr);
  }, [editor, disabled]);

  useEffect(() => {
    if (!editor || !onEditor) return;
    onEditor(editor);
    return () => onEditor(null);
  }, [editor, onEditor]);

  // Flush any pending save on unmount.
  useEffect(() => {
    return () => {
      flush();
    };
  }, [flush]);

  if (!editor) return null;

  const isCollapsed = !isExpanded && isOverflowing;

  return (
    <div
      className={cn(
        "tiptap-theme bg-background",
        borderless
          ? "rounded-none border-0 focus-within:border-0"
          : "rounded-lg border border-border focus-within:border-foreground/20",
        disabled ? "opacity-80" : "",
        className
      )}
      data-vaul-no-drag
      onClick={(e) => e.stopPropagation()}
    >
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          // Reset input so selecting the same file again works
          e.target.value = "";
          setIsPickingImage(false);
          if (!file) return;
          await insertUploadedImages(editor, editor.state.selection, [file], uploadImageAndGetUrl);
        }}
      />

      <EditorContext.Provider value={{ editor }}>
        {showToolbar ? (
          <Toolbar
            ref={toolbarRef}
            aria-label="Formatting"
            variant="fixed"
            className="!sticky !top-0 !h-auto !border-t-0 !border-b !border-border !bg-background rounded-t-lg"
          >
            {/* The buttons read editability on mount and on selection changes only; the toolbar element stays. */}
            <Fragment key={disabled ? "read-only" : "editable"}>
            {compactToolbar ? null : (
              <>
                <ToolbarGroup>
                  <UndoRedoButton action="undo" />
                  <UndoRedoButton action="redo" />
                </ToolbarGroup>

                <ToolbarSeparator />
              </>
            )}

            <ToolbarGroup>
              <HeadingDropdownMenu levels={[1, 2, 3, 4]} />
              <ListDropdownMenu types={["bulletList", "orderedList", "taskList"]} />
              {compactToolbar ? null : (
                <>
                  <BlockquoteButton />
                  <CodeBlockButton />
                </>
              )}
            </ToolbarGroup>

            <ToolbarSeparator />

            <ToolbarGroup>
              <MarkButton type="bold" />
              <MarkButton type="italic" />
              {compactToolbar ? null : (
                <>
                  <MarkButton type="strike" />
                  <MarkButton type="underline" />
                  <MarkButton type="highlight" />
                </>
              )}
              <LinkPopover data-editor-link="" />
              <Button
                type="button"
                data-style="ghost"
                role="button"
                tabIndex={-1}
                data-editor-image=""
                aria-label="Insert image"
                tooltip="Image"
                disabled={disabled}
                data-disabled={disabled}
                data-active-state={isPickingImage ? "on" : "off"}
                onPointerDown={(e) => {
                  // Match other toolbar buttons: don't steal focus from the editor.
                  e.preventDefault();
                }}
                onClick={(e) => {
                  if (e.defaultPrevented) return;
                  handlePickImage();
                }}
              >
                <ImagePlusIcon className="tiptap-button-icon" />
              </Button>
              {compactToolbar ? null : <InsertTableButton />}
            </ToolbarGroup>

            <ToolbarSeparator />

            <ToolbarGroup>
              {compactToolbar ? (
                <DropdownMenu modal open={isMoreMenuOpen} onOpenChange={setIsMoreMenuOpen}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      data-style="ghost"
                      role="button"
                      tabIndex={-1}
                      aria-label="More formatting"
                      tooltip="More"
                      data-active-state={isMoreMenuOpen ? "on" : "off"}
                      onPointerDown={(e) => {
                        // Like the heading menu: keep editor focus and open on click.
                        e.preventDefault();
                      }}
                      onClick={() => setIsMoreMenuOpen((open) => !open)}
                    >
                      <MoreHorizontal className="tiptap-button-icon" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <Card>
                      <CardBody>
                        <ButtonGroup>
                          <DropdownMenuItem asChild>
                            <UndoRedoButton action="undo" text="Undo" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <UndoRedoButton action="redo" text="Redo" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <BlockquoteButton text="Quote" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <CodeBlockButton text="Code block" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <MarkButton type="strike" text="Strikethrough" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <MarkButton type="underline" text="Underline" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <MarkButton type="highlight" text="Highlight" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            <InsertTableButton text="Table" />
                          </DropdownMenuItem>
                          <DropdownMenuItem asChild>
                            {renderCopyMarkdownButton("Copy as Markdown")}
                          </DropdownMenuItem>
                        </ButtonGroup>
                      </CardBody>
                    </Card>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : (
                renderCopyMarkdownButton()
              )}
              {toolbarPaste}
            </ToolbarGroup>

            <Spacer />
            {toolbarEnd ? (
              <div ref={toolbarEndRef} data-toolbar-end className="flex items-center">
                {toolbarEnd}
              </div>
            ) : null}
            </Fragment>
          </Toolbar>
        ) : null}

        {beforeContent}
        <div
          ref={contentRef}
          data-testid="description-content"
          className={cn(
            "relative min-h-30.25 cursor-text",
            isCollapsed && "overflow-hidden rounded-b-lg"
          )}
          style={isCollapsed ? { maxHeight: `${COLLAPSED_DESCRIPTION_HEIGHT_PX}px` } : undefined}
          onMouseDown={(e) => {
            if (disabled) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest(".ProseMirror")) return;
            // React bubbles events from portals (a node view's menu) that sit outside this DOM.
            if (!e.currentTarget.contains(target)) return;
            e.preventDefault();
            const { left, right, top, bottom } = editor.view.dom.getBoundingClientRect();
            if (e.clientY >= top && e.clientY < bottom && (e.clientX < left || e.clientX >= right)) {
              // Hit-test just inside the column so wrapped lines keep the click height.
              const hit = editor.view.posAtCoords({
                left: e.clientX < left ? left + 1 : right - 1,
                top: e.clientY,
              });
              if (!hit) return;
              let { pos } = hit;
              // After a wrapping space the browser draws the caret on the next line.
              if (e.clientX >= right && pos > 0 && editor.state.doc.textBetween(pos - 1, pos) === " ") {
                const next = editor.view.coordsAtPos(pos);
                const previous = editor.view.coordsAtPos(pos, -1);
                if (previous.bottom <= next.top && e.clientY < next.top) pos--;
              }
              editor.chain().focus(pos, { scrollIntoView: false }).run();
              return;
            }
            editor.chain().focus("end").run();
          }}
        >
          <EditorContent
            editor={editor}
            className={cn("p-3", editorContentClassName)}
          />
          {disabled ? null : <TableMenu editor={editor} />}
          {isCollapsed && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-16 items-end justify-center bg-gradient-to-b from-transparent to-background pb-2">
              <button
                type="button"
                className="pointer-events-auto cursor-pointer rounded-full border border-border bg-background/90 px-3 py-1 text-xs text-foreground shadow-xs hover:bg-accent"
                // Expand without the wrapper's focus handler, so mobile keyboards stay closed.
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setIsExpanded(true)}
              >
                Show more
              </button>
            </div>
          )}
        </div>
      </EditorContext.Provider>
    </div>
  );
}

/** The description on an existing task, live-synced with everyone who has it open. */
export function SyncedTaskDescriptionEditor(props: {
  taskId: Id<"tasks">;
  value: string | null | undefined;
  disabled: boolean;
  loading: ReactNode;
}) {
  const { taskId, value, disabled, loading } = props;
  return (
    <CollaborativeDoc key={taskId} syncApi={api.tasks.sync} docId={taskId} readOnly={disabled} loading={loading}>
      {/* No live doc (a viewer, or `open` failed): the read copy, read-only, since nothing would save edits. */}
      {(sync, presence) => <TaskDescriptionEditor sync={sync} value={value} disabled={disabled || !sync} collapsible toolbarEnd={presence} />}
    </CollaborativeDoc>
  );
}
