"use client";

import { useState, type FormEvent, type HTMLAttributes } from "react";
import { useMutation } from "convex/react";
import { Copy, Folder, FolderInput, Link2, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { DropTarget } from "@/components/blocks/artifacts/artifact-move";
import { PageBreadcrumb, type PageBreadcrumbParent } from "@/components/custom/page-breadcrumb";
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
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { copyArtifactLink } from "@/lib/artifacts/share-link";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, href, type RouteTarget } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";

// Folders on the Artifacts page (docs/specs/project-artifacts.md#artifacts-page).

export type ArtifactFolder = FunctionReturnType<typeof api.artifacts.artifactFolders.list>[number];
type FolderPath = NonNullable<FunctionReturnType<typeof api.artifacts.artifactFolders.getPath>>;

/** What makes an item draggable; empty for viewers. */
export type DragProps = Pick<HTMLAttributes<HTMLElement>, "draggable" | "onDragStart">;

// The server enforces it (convex/artifacts/lib/normalize.ts).
const MAX_FOLDER_NAME_LENGTH = 120;

// Only where the input can hover: a touch tablet at `md` width would tap invisible buttons.
export const HOVER_ONLY = "[@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100";

export async function copyId(id: string, label: "Artifact" | "Folder") {
  try {
    await navigator.clipboard.writeText(id);
    toast.success(`${label} ID copied to clipboard`);
  } catch {
    toast.error(`Could not copy the ${label.toLowerCase()} ID`);
  }
}

/** `Artifacts > … > parent > folder`; phones show only the parent and the folder. Undefined while the path loads. Each link takes drops. */
export function FolderBreadcrumb({
  path,
  organizationSlug,
  projectAlias,
  dropTarget,
}: {
  path: FolderPath | undefined;
  organizationSlug: string;
  projectAlias: string;
  dropTarget: (folderId: Id<"artifactFolders"> | null, folderName: string) => DropTarget;
}) {
  const dropItemProps = (folderId: Id<"artifactFolders"> | null, folderName: string) => {
    const { isOver, dropProps } = dropTarget(folderId, folderName);
    // The padding makes a line of text easier to hit.
    return { ...dropProps, className: cn("-mx-1 -my-2 rounded-md px-1 py-2", isOver && "ring-2 ring-ring") };
  };
  const root: PageBreadcrumbParent = {
    label: "Artifacts",
    href: appRoute.projectArtifacts(organizationSlug, projectAlias),
    itemProps: dropItemProps(null, "Artifacts"),
  };
  if (!path) return <PageBreadcrumb className="flex-1" parents={[root]} page={<Skeleton className="h-4 w-28" />} />;
  const link = (folderId: string) => appRoute.projectArtifacts(organizationSlug, projectAlias, folderId);
  const current = path[path.length - 1];
  const above = path.slice(0, -1);
  const hidden = above.length > 2 ? above.slice(0, -1) : [];
  const shown = above.slice(hidden.length);
  const nearestHidden = hidden.at(-1);
  const parents: PageBreadcrumbParent[] = [
    root,
    // One step up from what shows; that page's breadcrumb has the rest.
    ...(nearestHidden
      ? [
          {
            label: "…",
            title: hidden.map((folder) => folder.name).join(" / "),
            ariaLabel: `${nearestHidden.name}, folder above`,
            href: link(nearestHidden._id),
            itemProps: dropItemProps(nearestHidden._id, nearestHidden.name),
          },
        ]
      : []),
    ...shown.map(({ _id, name }) => ({ label: name, title: name, href: link(_id), className: "max-w-48 shrink", itemProps: dropItemProps(_id, name) })),
  ];
  return (
    <PageBreadcrumb
      className="flex-1"
      parents={parents.map((parent, index) => (index === parents.length - 1 ? parent : { ...parent, className: cn(parent.className, "max-md:hidden") }))}
      page={
        <h1 title={current.name} aria-current="page" className="min-w-0 truncate text-sm font-medium text-foreground">
          {current.name}
        </h1>
      }
    />
  );
}

/** One folder: a short card in the grid, a row in the list. It takes drops. Rename, Move and Delete are null for viewers, who can't drag it either. */
export function FolderItem({
  folder,
  layout,
  link,
  drop,
  dragProps,
  onRename,
  onMove,
  onDelete,
}: {
  folder: ArtifactFolder;
  layout: "grid" | "list";
  link: RouteTarget;
  drop: DropTarget;
  dragProps: DragProps;
  onRename: (() => void) | null;
  onMove: (() => void) | null;
  onDelete: (() => void) | null;
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const isGrid = layout === "grid";
  return (
    <div
      {...drop.dropProps}
      className={cn(
        "group relative",
        isGrid ? "rounded-xl" : "transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50",
        // The card's background would cover an inset ring.
        drop.isOver && (isGrid ? "ring-2 ring-ring" : "bg-accent ring-2 ring-ring ring-inset")
      )}
    >
      <AppLink
        href={link}
        aria-label={`${folder.name}, folder`}
        {...dragProps}
        className={cn(
          "flex items-center py-3",
          isGrid
            ? "gap-2 rounded-xl border edge-quiet bg-card pr-11 pl-3.5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            : "gap-3 pr-20 pl-4"
        )}
      >
        <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span title={folder.name} className="min-w-0 truncate text-sm font-medium">
          {folder.name}
        </span>
      </AppLink>
      <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${folder.name}`}
            className={cn("absolute top-1/2 -translate-y-1/2 text-muted-foreground", isGrid ? "right-2" : "right-3", !isMenuOpen && HOVER_ONLY)}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {onRename ? (
            <DropdownMenuItem onSelect={onRename}>
              <Pencil /> Rename…
            </DropdownMenuItem>
          ) : null}
          {onMove ? (
            <DropdownMenuItem onSelect={onMove}>
              <FolderInput /> Move to…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => void copyArtifactLink(href(link))}>
            <Link2 /> Copy link
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void copyId(folder._id, "Folder")}>
            <Copy /> Copy ID
          </DropdownMenuItem>
          {onDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2 /> Delete…
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** What the page's folder dialog does: names a new folder in `parentId` (the root without one), renames one, or deletes one. */
export type FolderDialogTarget =
  | { kind: "create"; projectId: Id<"projects">; parentId?: Id<"artifactFolders"> }
  | { kind: "rename"; folder: ArtifactFolder }
  | { kind: "delete"; folder: ArtifactFolder };

/** Mounted while a target is set, so each opening starts from its own name. */
export function FolderDialog({ target, onClose }: { target: FolderDialogTarget; onClose: () => void }) {
  return target.kind === "delete" ? <DeleteFolderDialog folder={target.folder} onClose={onClose} /> : <FolderNameDialog target={target} onClose={onClose} />;
}

function FolderNameDialog({ target, onClose }: { target: Exclude<FolderDialogTarget, { kind: "delete" }>; onClose: () => void }) {
  const createFolder = useMutation(api.artifacts.artifactFolders.create);
  const renameFolder = useMutation(api.artifacts.artifactFolders.rename);
  const currentName = target.kind === "create" ? "" : target.folder.name;
  const [name, setName] = useState(currentName);
  const [isSaving, setIsSaving] = useState(false);
  const trimmed = name.trim();
  const isInvalid = trimmed === "" || trimmed === currentName;
  const copy =
    target.kind === "create"
      ? { title: "New folder", action: "Create", done: "Folder created", failure: "Could not create the folder" }
      : { title: "Rename folder", action: "Rename", done: "Folder renamed", failure: "Could not rename the folder" };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isInvalid || isSaving) return;
    setIsSaving(true);
    try {
      if (target.kind === "create") await createFolder({ projectId: target.projectId, parentId: target.parentId, name: trimmed });
      else await renameFolder({ folderId: target.folder._id, name: trimmed });
      toast.success(copy.done);
      onClose();
    } catch (error) {
      showConvexErrorToast(error, copy.failure);
      setIsSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* No description: the name field speaks for itself. */}
      <DialogContent aria-describedby={undefined}>
        <form onSubmit={(event) => void save(event)}>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Input
              aria-label="Folder name"
              placeholder="Folder name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              onFocus={(event) => event.target.select()}
              maxLength={MAX_FOLDER_NAME_LENGTH}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={isInvalid || isSaving}>
              {copy.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteFolderDialog({ folder, onClose }: { folder: ArtifactFolder; onClose: () => void }) {
  const removeFolder = useMutation(api.artifacts.artifactFolders.remove);
  const remove = () => {
    removeFolder({ folderId: folder._id })
      .then(() => toast.success("Folder deleted"))
      .catch((error) => showConvexErrorToast(error, "Could not delete the folder"));
  };
  return (
    <AlertDialog open onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete folder?</AlertDialogTitle>
          <AlertDialogDescription>
            &quot;{folder.name}&quot; will be deleted for everyone in the workspace. Only an empty folder can be deleted. Private files
            left by former members move out of it and stay private.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={remove}>
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
