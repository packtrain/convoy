"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, ChevronRight, Folder, Lock } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useMoveToFolder, type FolderMoveItem } from "./use-move-to-folder";

const ROOT_NAME = "Artifacts";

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
  const [walked, setWalked] = useState<FunctionReturnType<typeof api.artifacts.artifactFolders.getPath>>(null);
  const start = useQuery(api.artifacts.artifactFolders.getPath, walked === null && item.folderId !== null ? { projectId, folderId: item.folderId } : "skip");
  // A folder that is gone starts at the root.
  const path = walked ?? (item.folderId === null || start === null ? [] : start);
  const here = path?.at(-1);
  // A folder that could never take the item isn't offered.
  const folders = useQuery(api.artifacts.artifactFolders.list, path ? { projectId, ...(here && { parentId: here._id }) } : "skip")?.filter(
    (folder) => !item.onlyInto || folder.visibility === item.onlyInto
  );
  const isCurrent = path !== undefined && (here?._id ?? null) === item.folderId;
  const hereName = here?.name ?? ROOT_NAME;
  const isPrivate = here?.visibility === "private";
  const above = path?.at(-2)?.name ?? ROOT_NAME;

  const confirm = async () => {
    setIsMoving(true);
    if (await move(item, { folderId: here?._id ?? null, folderName: hereName, isPrivate })) onClose();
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
              <Button variant="ghost" size="icon-sm" aria-label={`Back to ${above}`} disabled={isMoving} onClick={() => setWalked(path.slice(0, -1))}>
                <ArrowLeft />
              </Button>
            ) : null}
            <span aria-live="polite" title={[ROOT_NAME, ...(path ?? []).map((folder) => folder.name)].join(" / ")} className="min-w-0 truncate px-1 text-sm font-medium">
              {path ? hereName : <Skeleton className="h-4 w-28" />}
            </span>
            {isCurrent ? (
              <span className="ml-auto shrink-0 pr-1 text-xs text-muted-foreground">Current location</span>
            ) : isPrivate && item.kind === "artifact" && !item.isPrivate ? (
              // There is no confirm, so it says before the move that the team loses the file.
              <span className="ml-auto flex shrink-0 items-center gap-1 pr-1 text-xs text-muted-foreground">
                <Lock className="size-3" aria-hidden="true" /> Becomes private here
              </span>
            ) : null}
          </div>
          {/* A short screen shrinks the list, so the buttons stay in view. */}
          <div className="h-64 overflow-y-auto p-1">
            {folders === undefined ? (
              <div aria-label="Loading folders">
                {Array.from({ length: 4 }, (_, index) => (
                  <div key={index} className="flex h-9 items-center gap-2.5 px-2">
                    <Skeleton className="size-4 rounded-sm" />
                    <Skeleton className="h-4 w-40 rounded-sm" />
                  </div>
                ))}
              </div>
            ) : folders.length === 0 ? (
              <p className="flex h-full items-center justify-center text-sm text-muted-foreground">No folders here</p>
            ) : (
              <ul>
                {folders.map((folder) => (
                  <li key={folder._id}>
                    <button
                      type="button"
                      // A folder can't go into itself, so there is nothing to open.
                      disabled={isMoving || folder._id === item.id}
                      onClick={() => setWalked([...(path ?? []), { _id: folder._id, name: folder.name, visibility: folder.visibility }])}
                      className="flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none disabled:opacity-50"
                    >
                      <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span title={folder.name} className="min-w-0 flex-1 truncate">
                        {folder.name}
                      </span>
                      {folder.visibility === "private" ? <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" /> : null}
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!path || isCurrent || isMoving} onClick={() => void confirm()}>
            Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
