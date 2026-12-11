"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
import { CollaborativeDoc, type SyncedContent } from "@/components/blocks/collaboration";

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
  /** Rendered at the toolbar's end. */
  toolbarEnd?: ReactNode;
  onEditor?: (editor: Editor | null) => void;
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
    toolbarEnd,
    onEditor,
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
  const compactToolbar = toolbarWidth !== null && toolbarWidth < TOOLBAR_OVERFLOW_WIDTH_PX;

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
      const contentType = getContentType(file);
      const uploadUrl = await generateUploadUrl({});

      const result = await fetch(uploadUrl, {
        method: "POST",
        headers: { "Content-Type": contentType },
        body: file,
      });

      if (!result.ok) {
        const errorText = await result.text();
        throw new Error(`Upload failed: ${result.status} - ${errorText}`);
      }

      const { storageId } = (await result.json()) as { storageId: Id<"_storage"> };
      // Registering claims the blob for this user (OS-1901) and returns its URL.
      const url = await registerPendingUpload({ storageId });
      if (!url) {
        throw new Error("Failed to get image URL");
      }
      return url;
    },
    [generateUploadUrl, registerPendingUpload]
  );

  const uploadDataUrlAndGetUrl = useCallback(
    async (dataUrl: string): Promise<string> => {
      // data:[<mime>][;base64],<data>
      const match = /^data:([^;,]+)(;base64)?,(.*)$/i.exec(dataUrl);
      const mime = match?.[1];
      const data = match?.[3];
      if (!mime || !data) {
        throw new Error("Unsupported clipboard image format");
      }
      if (!mime.startsWith("image/")) {
        throw new Error("Clipboard data URL is not an image");
      }

      const base64 = dataUrl.includes(";base64,");
      const raw = base64 ? atob(data) : decodeURIComponent(data);
      const bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);

      const ext = mime.split("/")[1] ?? "png";
      const file = new File([bytes], `pasted-image.${ext}`, { type: mime });
      return uploadImageAndGetUrl(file);
    },
    [uploadImageAndGetUrl]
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
      FileHandler.configure({
        // Don't enable drop handling here; the sidebar already owns file DnD.
        onPaste: async (ed, files, htmlContent) => {
          const imageFiles = files.filter((f) => f.type.startsWith("image/"));

          // 1) If the browser provides real File objects (e.g. screenshot paste), upload them.
          if (imageFiles.length > 0) {
            for (const file of imageFiles) {
              await toast.busy("Uploading image…", {
                description: file.name,
                errorMessage: "Image upload failed",
              }).then(async () => {
                const url = await uploadImageAndGetUrl(file);
                ed.chain().focus().setImage({ src: url }).run();
              });
            }
            return;
          }

          // 2) If paste comes as HTML <img src="data:..."> (common when copying images from browsers),
          // extract the data URL and upload it.
          const html = typeof htmlContent === "string" ? htmlContent : "";
          if (!html) return;

          try {
            const doc = new DOMParser().parseFromString(html, "text/html");
            const img = doc.querySelector("img");
            const src = img?.getAttribute("src");
            if (!src) return;

            if (src.startsWith("data:image/")) {
              await toast.busy("Uploading image…", {
                errorMessage: "Image paste failed",
              }).then(async () => {
                const url = await uploadDataUrlAndGetUrl(src);
                ed.chain().focus().setImage({ src: url }).run();
              });
              return;
            }

            // As a fallback, if we only have an http(s) URL, insert it directly.
            // (Fetching + re-uploading can fail due to CORS.)
            if (src.startsWith("http://") || src.startsWith("https://")) {
              ed.chain().focus().setImage({ src }).run();
            }
          } catch (err) {
            const message = getErrorMessage(err, String(err));
            toast.error("Image paste failed", { description: message });
          }
        },
      }),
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

          await toast.busy("Uploading image…", {
            description: file.name,
            errorMessage: "Image upload failed",
          }).then(async () => {
            const url = await uploadImageAndGetUrl(file);
            editor.chain().focus().setImage({ src: url }).run();
          });
        }}
      />

      <EditorContext.Provider value={{ editor }}>
        {showToolbar ? (
          <Toolbar
            ref={toolbarRef}
            variant="fixed"
            className="!sticky !top-0 !h-auto !border-t-0 !border-b !border-border !bg-background rounded-t-lg"
          >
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
              <LinkPopover />
              <Button
                type="button"
                data-style="ghost"
                role="button"
                tabIndex={-1}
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
            </ToolbarGroup>

            <Spacer />
            {toolbarEnd}
          </Toolbar>
        ) : null}

        <div
          ref={contentRef}
          data-testid="description-content"
          className={cn(
            "relative min-h-30.25 cursor-text",
            isCollapsed && "overflow-hidden rounded-b-lg"
          )}
          style={isCollapsed ? { maxHeight: `${COLLAPSED_DESCRIPTION_HEIGHT_PX}px` } : undefined}
          onMouseDown={(e) => {
            // ProseMirror only handles clicks that land inside its own DOM. The
            // surrounding padding / min-height area is part of the wrapper, so clicks
            // there never place a cursor. Forward those clicks to the editor.
            if (disabled) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest(".ProseMirror")) return;
            // React bubbles events from portals (a node view's menu) that sit outside this DOM.
            if (!e.currentTarget.contains(target)) return;
            e.preventDefault();
            editor.chain().focus("end").run();
          }}
        >
          <EditorContent
            editor={editor}
            className={cn("p-3", editorContentClassName)}
          />
          {isCollapsed && (
            <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-16 items-end justify-center bg-gradient-to-b from-transparent to-background pb-2">
              <button
                type="button"
                className="pointer-events-auto cursor-pointer rounded-full border border-border bg-background/90 px-3 py-1 text-xs text-foreground shadow-xs hover:bg-accent"
                // Expand without the wrapper's focus-at-end, so mobile keyboards stay closed.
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
      {(sync) => <TaskDescriptionEditor sync={sync} value={value} disabled={disabled || !sync} collapsible />}
    </CollaborativeDoc>
  );
}
