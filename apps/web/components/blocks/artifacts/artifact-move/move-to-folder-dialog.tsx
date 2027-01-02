"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, ChevronRight, Lock } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { FolderIcon } from "@/components/blocks/artifacts/folder-icon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { folderDistinctions } from "@/lib/artifacts/naming";
import { useMoveToFolder, type FolderMoveItem } from "./use-move-to-folder";

const ROOT_NAME = "Artifacts";

type Path = NonNullable<FunctionReturnType<typeof api.artifacts.artifactFolders.getPath>>;

/** Picks where a file or folder goes, one level at a time from where it is (docs/specs/project-artifacts.md#moving-within-the-project). Mounted while open. */
export function MoveToFolderDialog({
  projectId,
  item,
  onClose,
}: {
  projectId: Id<"projects">;
  /** As it was when the picker opened: a live folder would hide a teammate's move from the stale check. */
  item: FolderMoveItem & { folderId: string | null };
  onClose: () => void;
}) {
  const move = useMoveToFolder();
  const [isMoving, setIsMoving] = useState(false);
  // Null until the first step; the start comes from the server.
  const [walked, setWalked] = useState<(Path[number] & { distinction?: string })[] | null>(null);
  const start = useQuery(api.artifacts.artifactFolders.getPath, walked === null && item.folderId !== null ? { projectId, folderId: item.folderId } : "skip");
  // A folder that is gone starts at the root.
  const path: typeof walked | undefined = walked ?? (item.folderId === null || start === null ? [] : start);
  const here = path?.at(-1);
  // A folder that could never take the item isn't offered.
  const folders = useQuery(api.artifacts.artifactFolders.list, path ? { projectId, ...(here && { parentId: here._id }) } : "skip")?.filter(
    (folder) => !item.onlyInto || folder.visibility === item.onlyInto
  );
  const isCurrent = path !== undefined && (here?._id ?? null) === item.folderId;
  const hereName = here?.name ?? ROOT_NAME;
  const isPrivate = here?.visibility === "private";
  const turnsPrivate = isPrivate && !isCurrent && item.kind === "artifact" && !item.isPrivate;
  const noteId = useId();
  const above = [ROOT_NAME, ...(path ?? []).slice(0, -1).map((folder) => folder.name)];

  const distinctions = folderDistinctions(folders ?? []);
  const hasChoice = folders?.some((folder) => folder._id !== item.id);
  const kindLabel = item.onlyInto === "private" ? "private folders" : "folders";

  // A step replaces the button that had focus: into the new list, or back to the folder just left.
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const steppedFrom = useRef<string | null | undefined>(undefined);
  const isListed = folders !== undefined;
  useEffect(() => {
    if (!isListed || steppedFrom.current === undefined) return;
    const from = steppedFrom.current;
    steppedFrom.current = undefined;
    // The list may have loaded late, with focus moved on meanwhile: Enter there must not open a folder.
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && active !== backRef.current && !listRef.current?.contains(active)) return;
    const rows = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
    (rows.find((row) => row.dataset.folderId === from) ?? rows[0] ?? backRef.current)?.focus();
  }, [isListed, here?._id]);
  const step = (next: NonNullable<typeof walked>, from: string | null) => {
    steppedFrom.current = from;
    setWalked(next);
  };

  const confirm = async () => {
    setIsMoving(true);
    if (await move(item, { folderId: here?._id ?? null, folderName: hereName, distinction: here?.distinction, isPrivate })) onClose();
    else setIsMoving(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* No description: the title and the list speak for themselves. */}
      <DialogContent aria-describedby={undefined} className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <DialogHeader>
          <DialogTitle title={item.name} className="line-clamp-2 min-w-0 pr-6 leading-snug wrap-anywhere">Move &quot;{item.name}&quot;</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border edge-quiet">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b edge-quiet px-2">
            {path && here ? (
              <Button ref={backRef} variant="ghost" size="icon-sm" aria-label={`Back to ${above.at(-1)}`} disabled={isMoving} onClick={() => step(path.slice(0, -1), here._id)}>
                <ArrowLeft />
              </Button>
            ) : null}
            <span aria-live="polite" title={[ROOT_NAME, ...(path ?? []).map((folder) => folder.name)].join(" / ")} className="flex min-w-0 gap-1 px-1 text-sm">
              {/* The folders above give way first, the far ones before the nearest. */}
              {here ? (
                <>
                  <span className="min-w-0 shrink-[999] truncate text-muted-foreground">{(above.length > 2 ? ["…", ...above.slice(-1)] : above).join(" / ")}</span>
                  <span className="text-muted-foreground">/</span>
                </>
              ) : null}
              {path ? <span className="min-w-0 truncate font-medium">{hereName}</span> : <Skeleton className="h-4 w-28" />}
              {here?.distinction ? <span className="shrink-0 self-center text-xs text-muted-foreground">{here.distinction}</span> : null}
            </span>
            {isCurrent ? (
              <span className="ml-auto shrink-0 pr-1 text-xs text-muted-foreground">Current location</span>
            ) : null}
          </div>
          {/* A short screen shrinks the list, so the buttons stay in view; the note takes its room from the list too. */}
          <div className="flex h-64 min-h-0 flex-col">
            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1">
              {folders === undefined ? (
                <div aria-label="Loading folders">
                  {Array.from({ length: 4 }, (_, index) => (
                    <div key={index} className="flex h-9 items-center gap-2.5 px-2">
                      <Skeleton className="size-4 rounded-sm" />
                      <Skeleton className="h-4 w-40 rounded-sm" />
                    </div>
                  ))}
                </div>
              ) : !hasChoice ? (
                // Alone in the list, the moved folder would be one dimmed row without a reason.
                <p className="flex h-full items-center justify-center text-sm text-muted-foreground">No {folders.length > 0 ? "other " : ""}{kindLabel} here</p>
              ) : (
                <ul>
                  {folders.map((folder) => (
                    <li key={folder._id}>
                      <button
                        type="button"
                        // A folder can't go into itself, so there is nothing to open.
                        disabled={isMoving || folder._id === item.id}
                        data-folder-id={folder._id}
                        onClick={() => step([...(path ?? []), { _id: folder._id, name: folder.name, visibility: folder.visibility, distinction: distinctions.get(folder._id) }], null)}
                        className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent hover:[--folder-max-l:0.59] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50"
                      >
                        <FolderIcon color={folder.color} />
                        <span title={folder.name} className="min-w-0 flex-1 truncate">
                          {folder.name}
                        </span>
                        {distinctions.has(folder._id) ? <span className="shrink-0 text-xs text-muted-foreground">{distinctions.get(folder._id)}</span> : null}
                        {folder.visibility === "private" ? <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" /> : null}
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {turnsPrivate ? (
              // There is no confirm, so it says before the move what the team loses.
              <p id={noteId} className="flex shrink-0 items-start gap-2 border-t edge-quiet px-3 py-2 text-xs text-muted-foreground">
                <Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                {`Becomes private${item.isPinned ? " and leaves the team's sidebar" : ""}: only you and your agents will see it.`}
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button aria-describedby={turnsPrivate ? noteId : undefined} disabled={!path || isCurrent || isMoving} onClick={() => void confirm()}>
            Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
