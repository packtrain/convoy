"use client";

import { FileText, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { SkillFileDialog } from "./skill-file-dialog";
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
import { EmptyState } from "@/components/custom/empty-state";
import { SettingsTwoColumnSection } from "@/components/custom/settings-layout";
import { Button } from "@/components/ui/button";
import type { SkillFile } from "@/convex/lib/contracts/skills";

/**
 * A file list with an editor dialog, shared by the Skill form (a local draft) and
 * the Project agent page (each save is a mutation). A save that returns a promise
 * holds the dialog pending, and a rejected one keeps it open.
 */
export function SkillFileList({
  files,
  sectionPaths = [],
  reservedPaths,
  disabled = false,
  readOnly = false,
  description = "Additional files an agent can read on demand. Folders live in the path.",
  emptyDescription = "Additional files an agent reads on demand.",
  pathPlaceholder,
  loadFile,
  onSave,
  onDelete,
}: {
  /** Content may be left out when `loadFile` reads it on open. */
  files: { path: string; content?: string }[];
  /** Paths another section of the page owns; no file in the list may take them. */
  sectionPaths?: string[];
  /** Paths no file may take yet; see `SkillFileDialog`. */
  reservedPaths?: string[];
  disabled?: boolean;
  /** Files open to read, with no add, save or delete. */
  readOnly?: boolean;
  description?: string;
  emptyDescription?: string;
  pathPlaceholder?: string;
  loadFile?: (path: string) => Promise<SkillFile>;
  /** `previousPath` is the opened file's path, null for a new one. */
  onSave: (file: SkillFile, previousPath: string | null) => void | Promise<void>;
  onDelete: (path: string) => void | Promise<void>;
}) {
  // `null` closed; `{ file: null }` is the add dialog.
  const [editing, setEditing] = useState<{ file: SkillFile | null } | null>(null);
  const [pathToDelete, setPathToDelete] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // Radix has no trigger to return focus to: the opener gets it back, or Add file once its row is gone.
  const returnFocus = useRef<HTMLElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const isOpen = editing !== null || pathToDelete !== null;
  const wasOpen = useRef(false);
  useEffect(() => {
    const closed = wasOpen.current && !isOpen;
    wasOpen.current = isOpen;
    if (!closed) return;
    const target = returnFocus.current?.isConnected ? returnFocus.current : addButton.current;
    returnFocus.current = null;
    target?.focus();
  }, [isOpen]);

  // A delete settles after the confirm closes; when the list empties, the empty state's Add file is a new button.
  const focusAddAfterDelete = useRef(false);
  useEffect(() => {
    if (!focusAddAfterDelete.current) return;
    focusAddAfterDelete.current = false;
    addButton.current?.focus();
  }, [files.length]);

  function rememberOpener() {
    // Safari never focuses a clicked button, so the body is no opener.
    const active = document.activeElement;
    returnFocus.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }

  const sorted = [...files].sort((left, right) => left.path.localeCompare(right.path));
  const editingPath = editing?.file?.path ?? null;

  async function open(file: { path: string; content?: string }) {
    rememberOpener();
    if (!loadFile) return setEditing({ file: { path: file.path, content: file.content ?? "" } });
    setPending(true);
    try {
      setEditing({ file: await loadFile(file.path) });
    } catch {
      // The caller already said why.
    } finally {
      setPending(false);
    }
  }

  function handleSave(saved: SkillFile) {
    const saving = onSave(saved, editingPath);
    if (!saving) return setEditing(null);
    setPending(true);
    // The caller already said why a save failed.
    saving.then(
      () => setEditing(null),
      () => undefined
    ).finally(() => setPending(false));
  }

  return (
    <SettingsTwoColumnSection title="Files" description={description}>
      <div className="grid gap-3" data-testid="skill-file-list">
        {sorted.length > 0 ? (
          <>
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-background">
              {sorted.map((file) => (
                <li key={file.path} className="flex items-center gap-3 px-4 py-2.5">
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer truncate text-left text-sm hover:underline"
                    disabled={disabled || pending}
                    onClick={() => void open(file)}
                  >
                    {file.path}
                  </button>
                  {readOnly ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${file.path}`}
                      disabled={disabled}
                      onClick={() => {
                        rememberOpener();
                        setPathToDelete(file.path);
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {readOnly ? null : (
              <Button
                ref={addButton}
                type="button"
                variant="outline"
                size="settings"
                className="justify-self-start"
                disabled={disabled || pending}
                onClick={() => {
                  rememberOpener();
                  setEditing({ file: null });
                }}
              >
                <Plus className="size-4" />
                Add file
              </Button>
            )}
          </>
        ) : (
          <EmptyState
            icon={FileText}
            title="No additional files"
            description={emptyDescription}
            action={
              readOnly ? undefined : (
                <Button
                  ref={addButton}
                  type="button"
                  variant="secondary"
                  disabled={disabled || pending}
                  onClick={() => {
                    rememberOpener();
                    setEditing({ file: null });
                  }}
                >
                  <Plus className="size-4" />
                  Add file
                </Button>
              )
            }
          />
        )}
      </div>

      <AlertDialog open={pathToDelete !== null} onOpenChange={(open) => (open ? null : setPathToDelete(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete file?</AlertDialogTitle>
            <AlertDialogDescription>{pathToDelete ? `Delete ${pathToDelete}?` : "Delete this file?"}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pathToDelete) {
                  focusAddAfterDelete.current = true;
                  void Promise.resolve(onDelete(pathToDelete)).catch(() => (focusAddAfterDelete.current = false));
                }
                returnFocus.current = null;
                setPathToDelete(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {editing ? (
        <SkillFileDialog
          key={editingPath ?? "new-file"}
          file={editing.file}
          takenPaths={files.filter((file) => file.path !== editingPath).map((file) => file.path)}
          sectionPaths={sectionPaths}
          reservedPaths={reservedPaths}
          pathPlaceholder={pathPlaceholder}
          pending={pending}
          readOnly={readOnly}
          onSave={handleSave}
          // A pending save owns the dialog, so its result never lands on a later one.
          onClose={() => (pending ? undefined : setEditing(null))}
        />
      ) : null}
    </SettingsTwoColumnSection>
  );
}
