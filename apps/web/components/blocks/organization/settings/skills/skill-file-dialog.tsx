"use client";

import { useId, useRef, useState } from "react";

import { ExpandablePromptEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DialogFooter, TitledDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SkillFile } from "@/convex/lib/contracts/skills";

/** A path has to end in a file name — `references/` names a folder. */
function fileNameOf(path: string): string {
  return path.trim().split("/").pop() ?? "";
}

/** Why a trimmed file path cannot be saved, or null. Section and reserved paths match in any case, as the server does. */
export function filePathError(
  path: string,
  { takenPaths, sectionPaths = [], reservedPaths = [], pathPlaceholder }: { takenPaths: string[]; sectionPaths?: string[]; reservedPaths?: string[]; pathPlaceholder: string }
): string | null {
  if (fileNameOf(path) === "") return `Include a file name in the path, like ${pathPlaceholder}`;
  const matching = (paths: string[]) => paths.find((candidate) => candidate.toLowerCase() === path.toLowerCase());
  const sectionPath = matching(sectionPaths);
  if (sectionPath) return `${sectionPath} has its own section on this page. Choose another path.`;
  const reserved = matching(reservedPaths);
  if (reserved) return `${reserved} is reserved. Choose another path.`;
  if (takenPaths.includes(path)) return "A file with this path already exists";
  return null;
}

/**
 * Editor for one file of a `SkillFileList` — `file: null` adds a new one. Nothing
 * is written here: saving hands the file back to the list's owner.
 */
export function SkillFileDialog({
  file,
  takenPaths,
  sectionPaths = [],
  reservedPaths = [],
  pathPlaceholder = "references/fields.md",
  pending = false,
  readOnly = false,
  onSave,
  onClose,
}: {
  file: SkillFile | null;
  /** Paths of the other files, so a collision is caught before saving. */
  takenPaths: string[];
  /** Paths another section of the page owns; matched in any case, as the server does. */
  sectionPaths?: string[];
  /** Paths no file may take yet, matched in any case: "AGENTS.md is reserved". */
  reservedPaths?: string[];
  pathPlaceholder?: string;
  /** A save is running: nothing can change until it settles. */
  pending?: boolean;
  readOnly?: boolean;
  onSave: (file: SkillFile) => void;
  onClose: () => void;
}) {
  const initial = file ?? { path: "", content: "" };
  const [draft, setDraft] = useState<SkillFile>(initial);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const errorId = useId();
  const pathInput = useRef<HTMLInputElement>(null);
  // The nested confirm has no trigger, so Keep editing returns focus here by hand.
  const focusBeforeConfirm = useRef<HTMLElement | null>(null);
  const dirty = !readOnly && (draft.path !== initial.path || draft.content !== initial.content);

  function close() {
    if (!dirty) return onClose();
    focusBeforeConfirm.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmDiscard(true);
  }

  function fail(message: string) {
    setError(message);
    pathInput.current?.focus();
  }

  function handleSave() {
    const path = draft.path.trim();
    const problem = filePathError(path, { takenPaths, sectionPaths, reservedPaths, pathPlaceholder });
    if (problem) {
      fail(problem);
      return;
    }

    onSave({ path, content: draft.content });
  }

  return (
    <TitledDialog
      open
      title={file === null ? "Create file" : readOnly ? "View file" : "Edit file"}
      description="Path and content for one file."
      descriptionClassName="sr-only"
      size="5xl"
      onClose={close}
    >
      <div className="grid grid-cols-1 gap-4">
        <div className="grid grid-cols-1 gap-2">
          <label htmlFor="skill-file-path" className="text-sm font-medium leading-none">
            Path
          </label>
          <Input
            ref={pathInput}
            id="skill-file-path"
            value={draft.path}
            disabled={pending || readOnly}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setError(null);
              setDraft((current) => ({ ...current, path: event.target.value }));
            }}
            placeholder={pathPlaceholder}
          />
          {error ? (
            <p id={errorId} className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-1 gap-2">
          <ExpandablePromptEditor
            label={
              <span id="skill-file-content-label" className="text-sm font-medium leading-none">
                Content
              </span>
            }
            ariaLabel="Content"
            dialogTitle={draft.path.trim() || "New file"}
            wideViewAriaLabel="Open file editor wide view"
            value={draft.content}
            disabled={pending || readOnly}
            onChange={(value) => setDraft((current) => ({ ...current, content: value }))}
            className="h-[45vh] sm:h-[60vh]"
            editorClassName={boundedPromptEditorClassName}
            wrapInline={(editor) => <div aria-labelledby="skill-file-content-label">{editor}</div>}
          />
        </div>
      </div>

      <DialogFooter className="mt-0">
        <Button type="button" variant="outline" onClick={close}>
          {readOnly ? "Close" : "Cancel"}
        </Button>
        {readOnly ? null : (
          <Button type="button" disabled={pending} onClick={handleSave}>
            Done
          </Button>
        )}
      </DialogFooter>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (focusBeforeConfirm.current?.isConnected) focusBeforeConfirm.current.focus();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>Your edits to this file will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onClose}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TitledDialog>
  );
}
