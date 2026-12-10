"use client";

import { useState } from "react";

import { PromptContentEditor, boundedPromptEditorClassName } from "@/components/blocks/settings-catalog/settings-prompt-editor";
import { DialogFooter, TitledDialog } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { SkillFile } from "@/convex/lib/contracts/skills";

/** A path has to end in a file name — `references/` names a folder. */
function fileNameOf(path: string): string {
  return path.trim().split("/").pop() ?? "";
}

/**
 * Editor for one file of a `SkillFileList` — `file: null` adds a new one. Nothing
 * is written here: saving hands the file back to the list's owner.
 */
export function SkillFileDialog({
  file,
  takenPaths,
  pending = false,
  readOnly = false,
  onSave,
  onClose,
}: {
  file: SkillFile | null;
  /** Paths of the other files, plus reserved ones, so a collision is caught before saving. */
  takenPaths: string[];
  /** A save is running: nothing can change until it settles. */
  pending?: boolean;
  readOnly?: boolean;
  onSave: (file: SkillFile) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<SkillFile>(file ?? { path: "", content: "" });
  const [error, setError] = useState<string | null>(null);

  function handleSave() {
    const path = draft.path.trim();

    if (fileNameOf(path) === "") {
      setError("Include a file name in the path, like references/fields.md");
      return;
    }
    if (takenPaths.includes(path)) {
      setError("A file with this path already exists");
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
      onClose={onClose}
    >
      <div className="grid gap-4">
        <div className="grid gap-2">
          <label htmlFor="skill-file-path" className="text-sm font-medium leading-none">
            Path
          </label>
          <Input
            id="skill-file-path"
            value={draft.path}
            disabled={pending || readOnly}
            onChange={(event) => setDraft((current) => ({ ...current, path: event.target.value }))}
            placeholder="references/fields.md"
          />
        </div>

        <div className="grid gap-2">
          <span id="skill-file-content-label" className="text-sm font-medium leading-none">
            Content
          </span>
          <div aria-labelledby="skill-file-content-label">
            <PromptContentEditor
              value={draft.content}
              disabled={pending || readOnly}
              onChange={(value) => setDraft((current) => ({ ...current, content: value }))}
              className="h-[60vh]"
              editorClassName={boundedPromptEditorClassName}
            />
          </div>
        </div>

        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>

      <DialogFooter className="mt-0">
        <Button type="button" variant="outline" onClick={onClose}>
          {readOnly ? "Close" : "Cancel"}
        </Button>
        {readOnly ? null : (
          <Button type="button" disabled={pending} onClick={handleSave}>
            Done
          </Button>
        )}
      </DialogFooter>
    </TitledDialog>
  );
}
