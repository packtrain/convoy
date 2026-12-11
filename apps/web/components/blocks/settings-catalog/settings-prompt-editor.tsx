"use client";

import { useState, type ReactElement, type ReactNode, type Ref } from "react";

import dynamic from "next/dynamic";
import { Info, Maximize2 } from "lucide-react";

import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogTitleBar,
  DialogTrigger,
} from "@/components/ui/dialog";
import { FormControl, FormLabel } from "@/components/ui/form";
import { cn } from "@/lib/utils";

const MdxEditor = dynamic(
  () => import("@/components/mdx-editor").then((mod) => mod.MdxEditor),
  {
    ssr: false,
    loading: () => (
      <div className="space-y-3 p-3" aria-label="Loading editor">
        <Skeleton className="h-8 w-64 max-w-full rounded-sm" />
        <Skeleton className="h-4 w-full rounded-sm" />
        <Skeleton className="h-4 w-5/6 rounded-sm" />
      </div>
    ),
  }
);

export const boundedPromptEditorClassName =
  "h-full min-h-0 overflow-hidden [&_.mdx-editor-kit__content]:!min-h-0 [&_.mdxeditor]:overflow-hidden [&_.mdxeditor-rich-text-editor]:overflow-y-auto [&_.mdxeditor-source-editor]:min-h-0 [&_.mdxeditor-source-editor]:flex-1 [&_.mdxeditor-source-editor]:overflow-y-auto";

interface PromptContentEditorProps {
  value: string;
  disabled?: boolean;
  className?: string;
  editorClassName?: string;
  ariaLabel?: string;
  placeholder?: string;
  ref?: Ref<HTMLDivElement>;
  onChange: (value: string) => void;
}

export function PromptContentEditor({
  ref,
  value,
  disabled = false,
  className,
  editorClassName,
  ariaLabel,
  placeholder,
  onChange,
}: PromptContentEditorProps) {
  return (
    <div
      ref={ref}
      className={cn(
        "flex flex-col overflow-hidden rounded-lg border border-border bg-background",
        disabled && "opacity-80",
        className
      )}
    >
      <MdxEditor
        value={value}
        onChange={onChange}
        showDiffMode={false}
        stickyToolbar
        density="compact"
        disabled={disabled}
        ariaLabel={ariaLabel}
        placeholder={placeholder}
        className={cn("flex-1", editorClassName)}
      />
    </div>
  );
}

/** A mono file name over an editor, like Memory's `MEMORY.md`, with an optional note behind an info icon. */
export function FileTag({ name, note }: { name: string; note?: string }) {
  const tag = <span className="font-mono text-xs text-muted-foreground">{name}</span>;
  if (!note) return tag;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {tag}
      <FileNote note={note} />
    </span>
  );
}

/** What a file is for, in a tooltip on an info icon; screen readers get the note as the button's name. */
export function FileNote({ note }: { note: string }) {
  return (
    <TooltipExt content={note}>
      <button
        type="button"
        className="inline-flex size-5 cursor-help items-center justify-center rounded text-muted-foreground/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Info aria-hidden className="size-3.5" />
        <span className="sr-only">{note}</span>
      </button>
    </TooltipExt>
  );
}

interface ExpandablePromptEditorProps {
  /** Left of the expand button, e.g. a form label. */
  label: ReactNode;
  ariaLabel: string;
  dialogTitle: string;
  wideViewAriaLabel: string;
  value: string;
  disabled: boolean;
  placeholder?: string;
  className?: string;
  editorClassName?: string;
  /** Under the editor, inline and in the wide view, so its actions work from both. */
  footer?: ReactNode;
  /** The box of whichever editor is mounted, inline or wide. */
  editorRef?: Ref<HTMLDivElement>;
  wrapInline?: (editor: ReactElement) => ReactNode;
  onChange: (value: string) => void;
}

/** A prompt editor with a wide view. Read-only editors still expand, so long files can be read. */
export function ExpandablePromptEditor({
  label,
  ariaLabel,
  dialogTitle,
  wideViewAriaLabel,
  value,
  disabled,
  placeholder,
  className,
  editorClassName,
  footer,
  editorRef,
  wrapInline = (editor) => editor,
  onChange,
}: ExpandablePromptEditorProps) {
  // Render a single MDX editor instance at a time: inline while collapsed, in the
  // dialog while expanded. Avoids mounting two editors and syncing them by ref.
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        {label}
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={wideViewAriaLabel}
              className="size-7 text-muted-foreground"
            >
              <Maximize2 className="size-3.5" />
            </Button>
          </DialogTrigger>
          <DialogContent className="flex h-[90vh] w-[min(1200px,calc(100vw-2rem))] max-w-[min(1200px,calc(100vw-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1200px,calc(100vw-2rem))]">
            <DialogTitleBar className="h-11 pb-3">
              <DialogTitle>{dialogTitle}</DialogTitle>
            </DialogTitleBar>
            <div className="flex min-h-0 flex-1 border-t border-border">
              <PromptContentEditor
                ref={editorRef}
                value={value}
                disabled={disabled}
                ariaLabel={ariaLabel}
                placeholder={placeholder}
                onChange={onChange}
                className="min-h-0 flex-1 rounded-none border-0"
                editorClassName={boundedPromptEditorClassName}
              />
            </div>
            {footer ? (
              <div className="flex flex-col gap-2 border-t border-border px-4 py-3">
                {footer}
              </div>
            ) : null}
          </DialogContent>
        </Dialog>
      </div>
      {wrapInline(
        open ? (
          // Placeholder keeps layout stable while the single editor instance lives
          // in the wide dialog.
          <div
            aria-hidden
            className={cn(
              "rounded-lg border border-border bg-muted/30",
              className
            )}
          />
        ) : (
          <PromptContentEditor
            ref={editorRef}
            value={value}
            disabled={disabled}
            ariaLabel={ariaLabel}
            placeholder={placeholder}
            onChange={onChange}
            className={className}
            editorClassName={editorClassName}
          />
        )
      )}
      {open ? null : footer}
    </>
  );
}

interface SettingsPromptEditorProps {
  label: string;
  /** A `FileTag` in place of the label; the editor is then named `dialogTitle`, like the section. */
  tag?: string;
  tagNote?: string;
  dialogTitle?: string;
  wideViewAriaLabel?: string;
  value: string;
  disabled: boolean;
  className?: string;
  editorClassName?: string;
  onChange: (value: string) => void;
}

/** `ExpandablePromptEditor` as a react-hook-form field. */
export function SettingsPromptEditor({
  label,
  dialogTitle = "Prompt",
  wideViewAriaLabel = "Open prompt editor wide view",
  tag,
  tagNote,
  ...props
}: SettingsPromptEditorProps) {
  return (
    <ExpandablePromptEditor
      {...props}
      label={tag ? <FileTag name={tag} note={tagNote} /> : <FormLabel>{label}</FormLabel>}
      ariaLabel={tag ? dialogTitle : label}
      dialogTitle={dialogTitle}
      wideViewAriaLabel={wideViewAriaLabel}
      wrapInline={(editor) => <FormControl>{editor}</FormControl>}
    />
  );
}
