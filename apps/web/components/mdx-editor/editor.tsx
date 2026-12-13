"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import {
  MDXEditor,
  AdmonitionDirectiveDescriptor,
  type IconKey,
  type MDXEditorMethods,
  codeBlockPlugin,
  codeMirrorPlugin,
  directivesPlugin,
  diffSourcePlugin,
  headingsPlugin,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
  quotePlugin,
  tablePlugin,
  thematicBreakPlugin,
} from "@mdxeditor/editor";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Check,
  Copy,
  ExternalLink,
  Link2Off,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { useTheme } from "next-themes";

import { codeBlockLanguages, createCodeBlockEditorDescriptor } from "./code-block-editor";
import { kitToolbarPlugin } from "./toolbar";
import {
  denormalizeMarkdownFromMdxEditor,
  normalizeMarkdownForMdxEditor,
} from "./lib/normalize-markdown";
import { cn } from "@/lib/utils";

export type MdxEditorKitProps = {
  value: string;
  onChange: (value: string) => void;
  baselineMarkdown?: string;
  className?: string;
  /** Defaults to the resolved app theme. */
  theme?: "light" | "dark";
  showDiffMode?: boolean;
  stickyToolbar?: boolean;
  toolbar?: boolean;
  density?: "default" | "compact";
  disabled?: boolean;
  /** Accessible name of the editable area; MDXEditor's own is "editable markdown". */
  ariaLabel?: string;
  placeholder?: string;
};

function renderMdxIcon(name: IconKey) {
  switch (name) {
    case "open_in_new":
      return <ExternalLink className="size-4" />;
    case "edit":
      return <Pencil className="size-4" />;
    case "content_copy":
      return <Copy className="size-4" />;
    case "check":
      return <Check className="size-4" />;
    case "link_off":
      return <Link2Off className="size-4" />;
    case "close":
      return <X className="size-4" />;
    case "add_row":
    case "add_column":
      return <Plus className="size-4" />;
    case "more_horiz":
      return <MoreHorizontal className="size-4" />;
    case "delete_small":
      return <Trash2 className="size-4" />;
    case "insert_row_above":
      return <BetweenHorizontalStart className="size-4" />;
    case "insert_row_below":
      return <BetweenHorizontalEnd className="size-4" />;
    case "insert_col_left":
      return <BetweenVerticalStart className="size-4" />;
    case "insert_col_right":
      return <BetweenVerticalEnd className="size-4" />;
    case "format_align_left":
      return <AlignLeft className="size-4" />;
    case "format_align_center":
      return <AlignCenter className="size-4" />;
    case "format_align_right":
      return <AlignRight className="size-4" />;
    default:
      return <span className="block size-4" aria-hidden="true" />;
  }
}

export function MdxEditor({
  value,
  onChange,
  baselineMarkdown,
  className,
  theme,
  showDiffMode = true,
  stickyToolbar = false,
  toolbar = true,
  density = "default",
  disabled = false,
  ariaLabel,
  placeholder,
}: MdxEditorKitProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const { resolvedTheme } = useTheme();
  const editorTheme = theme ?? (resolvedTheme === "light" ? "light" : "dark");
  const [overlayContainer, setOverlayContainer] = useState<HTMLElement | null>(null);
  const normalizedValue = useMemo(() => normalizeMarkdownForMdxEditor(value), [value]);
  const editorRef = useRef<MDXEditorMethods>(null);
  const lastAppliedMarkdownRef = useRef(normalizedValue);
  const normalizedBaselineMarkdown = useMemo(
    () =>
      baselineMarkdown ? normalizeMarkdownForMdxEditor(baselineMarkdown) : normalizedValue,
    [baselineMarkdown, normalizedValue]
  );
  useEffect(() => {
    if (lastAppliedMarkdownRef.current === normalizedValue) {
      return;
    }

    editorRef.current?.setMarkdown(normalizedValue);
    lastAppliedMarkdownRef.current = normalizedValue;
  }, [normalizedValue]);

  useEffect(() => {
    const element = rootRef.current;

    if (!element) {
      return;
    }

    setOverlayContainer(element);

    const handleClick = (event: MouseEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        return;
      }

      if (!(event.target instanceof Element)) {
        return;
      }

      const anchor = event.target.closest<HTMLAnchorElement>(".mdxeditor a[href]");

      if (!anchor || !element.contains(anchor)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      window.open(anchor.href, "_blank", "noopener,noreferrer");
    };

    element.addEventListener("click", handleClick, true);

    return () => {
      element.removeEventListener("click", handleClick, true);
    };
  }, []);

  return (
    <div
      ref={rootRef}
      data-density={density}
      aria-disabled={disabled}
      className={cn(
        "mdx-editor-kit relative flex flex-col",
        editorTheme === "light" ? "mdx-editor-kit--light" : "mdx-editor-kit--dark",
        className
      )}
    >
      <div className="min-h-0 flex-1 flex flex-col">
        <MDXEditor
          ref={editorRef}
          // Read-only for the keyboard as well as the mouse; the content still scrolls and selects.
          readOnly={disabled}
          className={cn(
            "bg-card",
            disabled && "opacity-80 [&_.mdxeditor-toolbar]:pointer-events-none"
          )}
          contentEditableClassName={cn(
            "mdx-editor-kit__content text-base leading-[1.7] text-foreground [&_p]:my-0 [&_p+*]:mt-4 [&_h1]:mt-0 [&_h1]:text-[2rem] [&_h1]:font-semibold [&_h1]:leading-[1.08] [&_h1]:tracking-[-0.03em] [&_h1+*]:mt-4 [&_h1+p]:mt-4 [&_h2]:text-[1.5rem] [&_h2]:font-semibold [&_h2]:leading-[1.12] [&_h2]:tracking-[-0.03em] [&_h2+*]:mt-3 [&_h2+p]:mt-3 [&_h3]:text-[1.2rem] [&_h3]:font-semibold [&_h3]:leading-[1.18] [&_h3]:tracking-[-0.03em] [&_h3+*]:mt-3 [&_h3+p]:mt-3 [&_h4]:text-[1.05rem] [&_h4]:font-semibold [&_h4]:leading-[1.24] [&_h4]:tracking-[-0.01em] [&_h4+*]:mt-2 [&_h4+p]:mt-2 [&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:my-1 [&_blockquote]:my-4 [&_blockquote]:border-l-4 [&_blockquote]:border-l-accent [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground [&_blockquote_p]:m-0 [&_mark]:rounded-[0.2em] [&_mark]:bg-highlight [&_mark]:px-[0.12em] [&_mark]:text-inherit"
          )}
          iconComponentFor={renderMdxIcon}
          placeholder={placeholder}
          translation={(key, defaultValue, interpolations = {}) =>
            key === "contentArea.editableMarkdown" && ariaLabel
              ? ariaLabel
              : Object.entries(interpolations).reduce((text, [name, part]) => text.replaceAll(`{{${name}}}`, String(part)), defaultValue)
          }
          markdown={normalizedValue}
          onChange={(markdown, initialMarkdownNormalize) => {
            const publishedMarkdown = initialMarkdownNormalize
              ? value
              : denormalizeMarkdownFromMdxEditor(markdown);
            lastAppliedMarkdownRef.current = normalizeMarkdownForMdxEditor(publishedMarkdown);
            onChange(publishedMarkdown);
          }}
          overlayContainer={overlayContainer}
          plugins={[
            directivesPlugin({
              directiveDescriptors: [AdmonitionDirectiveDescriptor],
            }),
            headingsPlugin(),
            listsPlugin(),
            quotePlugin(),
            tablePlugin(),
            thematicBreakPlugin(),
            linkPlugin(),
            linkDialogPlugin({
              showLinkTitleField: false,
            }),
            markdownShortcutPlugin(),
            codeBlockPlugin({
              codeBlockEditorDescriptors: [createCodeBlockEditorDescriptor()],
              defaultCodeBlockLanguage: "txt",
            }),
            codeMirrorPlugin({
              codeBlockLanguages,
            }),
            diffSourcePlugin({
              diffMarkdown: normalizedBaselineMarkdown,
              viewMode: "rich-text",
            }),
            ...(toolbar
              ? [
                  kitToolbarPlugin({
                    showDiffMode,
                    stickyToolbar,
                  }),
                ]
              : []),
          ]}
        />
      </div>
    </div>
  );
}

export type MdxEditorProps = MdxEditorKitProps;
