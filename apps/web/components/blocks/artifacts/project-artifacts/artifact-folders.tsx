"use client";

import { useEffect, useRef, useState, type FormEvent, type HTMLAttributes } from "react";
import { useMutation, useQuery } from "convex/react";
import { Copy, FolderInput, FolderUp, Link2, Lock, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { DropTarget } from "@/components/blocks/artifacts/artifact-move";
import { FolderIcon } from "@/components/blocks/artifacts/folder-icon";
import { ColorPicker } from "@/components/custom/color-picker";
import { PageBreadcrumb, type PageBreadcrumbParent } from "@/components/custom/page-breadcrumb";
import { TooltipExt } from "@/components/custom/tooltip-ext";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DAY, folderLocation, folderPathLabel, MAX_FOLDER_NAME_LENGTH, ROOT_NAME } from "@/lib/artifacts/naming";
import { copyArtifactLink } from "@/lib/artifacts/share-link";
import { errors } from "@/convex/artifacts/errors";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, href, shouldHandleInPlaceNavigation, type RouteTarget } from "@/lib/navigation";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { deleteLabel, iconUnderCheckbox, ItemCheckbox, moveLabel, SELECTED_ITEM, selectLinkProps, SelectMenuItem, type ItemSelect } from "./artifact-selection";

// Folders on the Artifacts page (docs/specs/project-artifacts.md#artifacts-page).

export type ArtifactFolder = FunctionReturnType<typeof api.artifacts.artifactFolders.list>[number];
type FolderPath = NonNullable<FunctionReturnType<typeof api.artifacts.artifactFolders.getPath>>;

/** What makes an item draggable; empty for viewers. */
export type DragProps = Pick<HTMLAttributes<HTMLElement>, "draggable" | "onDragStart">;

// Only where the input can hover: a touch tablet at `md` width would tap invisible buttons.
export const HOVER_ONLY = "[@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100";
// Room for the `...` of a folder, only while HOVER_ONLY shows it: until then the name has the full width.
const MENU_ROOM = {
  grid: { open: "pr-10", closed: "pr-10 [@media(hover:hover)]:pr-3.5 group-hover:pr-10 group-focus-within:pr-10" },
  list: { open: "pr-12", closed: "pr-12 [@media(hover:hover)]:pr-4 group-hover:pr-12 group-focus-within:pr-12" },
} as const;
// The link that fills a card or row. One height and frame for folders and the way up.
const ITEM_LINK = {
  grid: "flex h-full items-center gap-2 rounded-xl border edge-quiet py-3 pl-3.5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  list: "flex items-center gap-3 py-3 pl-4",
} as const;
const itemFrame = (layout: keyof typeof ITEM_LINK, isOver: boolean) =>
  cn(
    "group relative",
    layout === "grid" ? "rounded-xl" : "transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50",
    // The card's background would cover an inset ring.
    isOver && (layout === "grid" ? "ring-2 ring-ring" : "bg-accent ring-2 ring-ring ring-inset [--folder-max-l:0.59]")
  );

export async function copyId(id: string, label: "Artifact" | "Folder") {
  try {
    await navigator.clipboard.writeText(id);
    toast.success(`${label} ID copied to clipboard`);
  } catch {
    toast.error(`Could not copy the ${label.toLowerCase()} ID`);
  }
}

const PRIVATE_NOTE = "Private: only you and your agents";
const lockIcon = <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" />;

/** The folder a search result is in. */
export function ItemLocation({ name, title = name, color, className }: { name: string | undefined; title?: string; color: string | undefined; className?: string }) {
  if (name === undefined) return null;
  return (
    <span title={title} className={cn("flex min-w-0 items-center gap-1 text-xs text-muted-foreground", className)}>
      <FolderIcon color={color} className="size-3" />
      <span className="truncate">{name}</span>
    </span>
  );
}

/** The mark of a private folder or file. */
export function PrivateLock({ visibility }: { visibility: ArtifactFolder["visibility"] | undefined }) {
  if (visibility !== "private") return null;
  return <TooltipExt content={PRIVATE_NOTE}>{lockIcon}</TooltipExt>;
}

function privateDropText({ isPinned, several }: DropTarget["dragged"]): string {
  if (!several) return isPinned ? "Becomes private and leaves the team's sidebar" : "Only you and your agents will see it";
  const { files, pinned, staying } = several;
  return [
    // None: private already, or not going in.
    files === 0 ? "No file becomes private" : files === 1 ? "1 file becomes private" : `${files} files become private`,
    pinned > 0 && `${pinned} ${pinned === 1 ? "leaves" : "leave"} the team's sidebar`,
    staying > 0 && `${staying} ${staying === 1 ? "stays" : "stay"}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** On a private folder's edge while a drag is over it: a drop has no confirm, so the target says who will see the file. */
function PrivateDropNote({ visibility, drop, className }: { visibility: ArtifactFolder["visibility"]; drop: DropTarget; className: string }) {
  if (!drop.isOver || visibility !== "private") return null;
  return (
    <span className={cn("pointer-events-none absolute z-10 w-max rounded-xl border bg-popover px-2 py-0.5 text-xs text-popover-foreground shadow-sm", className)}>
      {privateDropText(drop.dragged)}
    </span>
  );
}

/** The folders the breadcrumb leaves out, behind its "…": from the outermost in, each a link. */
function HiddenFoldersMenu({ folders, link }: { folders: FolderPath; link: (folderId: string) => RouteTarget }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`Show ${folders.length} more ${folders.length === 1 ? "folder" : "folders"}`}
        // As tall as the links' drop targets, so it is as easy to hit.
        className="-mx-1 -my-2 rounded-md px-2 py-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-open:text-foreground"
      >
        …
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto max-w-72 min-w-40">
        {folders.map((folder) => (
          <DropdownMenuItem key={folder._id} asChild className="focus:[--folder-max-l:0.59]">
            <AppLink href={link(folder._id)} title={folder.name}>
              <FolderIcon color={folder.color} />
              <span className="min-w-0 truncate">{folder.name}</span>
            </AppLink>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** `Artifacts > … > grandparent > parent > folder`; phones leave the grandparent out. "…" opens a menu of the rest. Undefined while the path loads. Each link takes drops. */
export function FolderBreadcrumb({
  path,
  organizationSlug,
  projectAlias,
  dropTarget,
}: {
  path: FolderPath | undefined;
  organizationSlug: string;
  projectAlias: string;
  /** For a folder above, or the root (null). */
  dropTarget: (folder: FolderPath[number] | null) => DropTarget;
}) {
  const droppable = (folder: FolderPath[number] | null): Pick<PageBreadcrumbParent, "itemProps" | "note"> => {
    const drop = dropTarget(folder);
    return {
      // The padding makes a line of text easier to hit.
      itemProps: { ...drop.dropProps, className: cn("relative -mx-1 -my-2 rounded-md px-1 py-2", drop.isOver && "ring-2 ring-ring") },
      note: folder ? <PrivateDropNote visibility={folder.visibility} drop={drop} className="top-full left-0 mt-1" /> : null,
    };
  };
  const root: PageBreadcrumbParent = {
    label: ROOT_NAME,
    href: appRoute.projectArtifacts(organizationSlug, projectAlias),
    ...droppable(null),
  };
  if (!path) return <PageBreadcrumb className="flex-1" parents={[root]} page={<Skeleton className="h-4 w-28" />} />;
  const link = (folderId: string) => appRoute.projectArtifacts(organizationSlug, projectAlias, folderId);
  const current = path[path.length - 1];
  const above = path.slice(0, -1);
  const label = (folder: FolderPath[number], className = ""): PageBreadcrumbParent => ({
    label: folder.name,
    title: folder.name,
    href: link(folder._id),
    className: cn("max-w-48 shrink", className),
    ...droppable(folder),
  });
  // Dots for a single folder would save no room.
  const dots = (hidden: FolderPath, className: string): PageBreadcrumbParent[] =>
    hidden.length > 0 ? [{ label: <HiddenFoldersMenu folders={hidden} link={link} />, className }] : [];
  const wideFrom = above.length > 3 ? above.length - 2 : 0;
  const parents: PageBreadcrumbParent[] = [
    root,
    ...dots(above.slice(0, wideFrom), "max-md:hidden"),
    ...dots(above.slice(0, -1), "md:hidden"),
    ...above.slice(wideFrom).map((folder, index, shown) => label(folder, index < shown.length - 1 ? "max-md:hidden" : "")),
  ];
  return (
    <PageBreadcrumb
      className="flex-1"
      parents={parents}
      page={
        <>
          <h1 title={current.name} aria-current="page" className="min-w-0 truncate text-sm font-medium text-foreground">
            {current.name}
          </h1>
          <PrivateLock visibility={current.visibility} />
        </>
      }
    />
  );
}

/** Who made a folder and when. Mounted only while its tooltip is open, so the page itself reads no members. */
function FolderOrigin({ folder, distinction, path }: { folder: ArtifactFolder; distinction: string | undefined; path: FolderPath | undefined }) {
  const members = useQuery(api.projects.members.listAssignable, { projectId: folder.projectId });
  // Missing while it loads, and for someone who has left.
  const creator = members?.find((member) => member._id === folder.createdBy)?.name;
  return (
    <>
      <span className="block font-medium wrap-anywhere">{folder.name}</span>
      {path && <span className="block opacity-80 wrap-anywhere">In {folderPathLabel(path)}</span>}
      {/* One line whatever the name, so nothing moves when it arrives. */}
      <span className="flex whitespace-pre opacity-80">
        {creator ? (
          <>
            {"Created by "}
            <span className="min-w-0 truncate">{creator}</span>
            {" on "}
          </>
        ) : (
          "Created on "
        )}
        {distinction ?? DAY.format(folder.createdAt)}
      </span>
      {folder.visibility === "private" && <span className="block opacity-80">{PRIVATE_NOTE}</span>}
    </>
  );
}

/** One folder: a short card in the grid, a row in the list. It takes drops. Edit, Move and Delete are null for viewers, who can't drag it either. */
export function FolderItem({
  folder,
  distinction,
  path,
  layout,
  link,
  drop,
  dragProps,
  select,
  onOpen,
  onEdit,
  onMove,
  onDelete,
}: {
  folder: ArtifactFolder;
  /** When it was made, for a folder that shares its name with one beside it. In the tooltip, the menu and the accessible names only. */
  distinction: string | undefined;
  /** The folders above it, for a search result: those come from everywhere. */
  path: FolderPath | undefined;
  layout: "grid" | "list";
  link: RouteTarget;
  drop: DropTarget;
  dragProps: DragProps;
  select: ItemSelect | null;
  /** Besides following the link, on a plain click. */
  onOpen?: () => void;
  onEdit: (() => void) | null;
  onMove: (() => void) | null;
  onDelete: (() => void) | null;
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isTooltipOpen, setIsTooltipOpen] = useState(false);
  const linkRef = useRef<HTMLAnchorElement>(null);
  // Opened by keyboard focus, it would lie over the next folder and take its click, so it goes once the mouse moves elsewhere.
  useEffect(() => {
    if (!isTooltipOpen) return;
    const onPointerMove = (event: PointerEvent) => {
      if (!(event.target instanceof Node && linkRef.current?.contains(event.target))) setIsTooltipOpen(false);
    };
    window.addEventListener("pointermove", onPointerMove);
    return () => window.removeEventListener("pointermove", onPointerMove);
  }, [isTooltipOpen]);
  const isGrid = layout === "grid";
  const location = path && folderLocation(path);
  const details = [location !== undefined && `in ${location}`, distinction && `created ${distinction}`].filter(Boolean);
  // For the controls beside the link: which of several with its name they belong to.
  const label = [folder.name, ...details].join(", ");
  const selectProps = selectLinkProps(select);
  return (
    <div
      {...drop.dropProps}
      {...dragProps}
      data-item-id={folder._id}
      className={cn(itemFrame(layout, drop.isOver), !isGrid && select?.isSelected && SELECTED_ITEM.list)}
    >
      {/* The delay keeps it, and its members query, away while the pointer passes over folders. Gone as soon as the pointer leaves. */}
      {/* A tap focuses the link, which would open it on touch. */}
      <Tooltip delayDuration={300} disableHoverableContent open={isTooltipOpen} onOpenChange={(open) => setIsTooltipOpen(open && !window.matchMedia?.("(hover: none)").matches)}>
        <TooltipTrigger asChild>
          <AppLink
            ref={linkRef}
            href={link}
            aria-label={[folder.name, folder.visibility === "private" ? "private folder" : "folder", ...details].join(", ")}
            {...selectProps}
            onClick={(event) => {
              selectProps.onClick?.(event);
              if (shouldHandleInPlaceNavigation(event)) onOpen?.();
            }}
            className={cn(ITEM_LINK[layout], MENU_ROOM[layout][isMenuOpen ? "open" : "closed"], isGrid && "bg-card", isGrid && select?.isSelected && SELECTED_ITEM.grid)}
          >
            <FolderIcon color={folder.color} className={iconUnderCheckbox(select) || undefined} />
            {/* A row puts the location under the name on phones, as a file's does. */}
            <span className={cn("flex min-w-0 flex-1 gap-x-2", isGrid ? "items-center" : "flex-col sm:flex-row sm:items-center")}>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate text-sm font-medium">{folder.name}</span>
                {/* No tooltip of its own: it and the folder's would close each other. */}
                {folder.visibility === "private" && lockIcon}
              </span>
              <ItemLocation name={location} title="" color={path?.at(-1)?.color} className={isGrid ? "min-w-20 shrink-[999]" : "sm:max-w-48 sm:shrink-0"} />
            </span>
          </AppLink>
        </TooltipTrigger>
        {/* One width, so a name that arrives moves nothing. */}
        <TooltipContent side="bottom" align="start" className="w-72 data-closed:hidden">
          <FolderOrigin folder={folder} distinction={distinction} path={path} />
        </TooltipContent>
      </Tooltip>
      <ItemCheckbox select={select} label={label} className={cn("top-1/2 -translate-y-1/2", isGrid ? "left-[15px]" : "left-4")} />
      {/* A card's wraps near its width, so the last column's stays on the page. */}
      <PrivateDropNote visibility={folder.visibility} drop={drop} className={cn("top-[calc(100%-0.75rem)] left-3", isGrid && "max-w-[calc(100%+1rem)]")} />
      <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${label}`}
            className={cn("absolute top-1/2 -translate-y-1/2 text-muted-foreground", isGrid ? "right-2" : "right-3", !isMenuOpen && HOVER_ONLY)}
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {/* Touch opens no tooltip, so this tells namesakes apart. */}
          {distinction ? <DropdownMenuLabel className="font-normal wrap-anywhere">Created {distinction}</DropdownMenuLabel> : null}
          <SelectMenuItem select={select} />
          {onEdit ? (
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil /> Edit…
            </DropdownMenuItem>
          ) : null}
          {onMove ? (
            <DropdownMenuItem onSelect={onMove}>
              <FolderInput /> {moveLabel(select)}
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
                <Trash2 /> {deleteLabel(select)}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The way up, before an open folder's own folders: the root (null) or the parent. It opens and takes drops; it is no item, so nothing selects, drags or edits it. */
export function UpItem({ folder, layout, link, drop }: { folder: FolderPath[number] | null; layout: "grid" | "list"; link: RouteTarget; drop: DropTarget }) {
  const isGrid = layout === "grid";
  const name = folder?.name ?? ROOT_NAME;
  // A folder can be named "Artifacts" too.
  const label = folder ? `Up to ${name}` : `Up to ${name}, the top level`;
  return (
    <div {...drop.dropProps} className={itemFrame(layout, drop.isOver)}>
      {/* A link drags its URL by default. */}
      <AppLink
        href={link}
        draggable={false}
        title={label}
        aria-label={folder?.visibility === "private" ? `${label}, private folder` : label}
        className={cn(ITEM_LINK[layout], isGrid ? "pr-3.5" : "pr-4")}
      >
        <FolderIcon icon={FolderUp} color={folder?.color} />
        <span className={cn("min-w-0 truncate text-sm group-hover:text-foreground", !drop.isOver && "text-muted-foreground")}>{name}</span>
        {folder?.visibility === "private" && lockIcon}
      </AppLink>
      {folder ? <PrivateDropNote visibility={folder.visibility} drop={drop} className={cn("top-[calc(100%-0.75rem)] left-3", isGrid && "max-w-[calc(100%+1rem)]")} /> : null}
    </div>
  );
}

/** What the page's folder dialog does: creates a folder in `parentId` (the root without one), which then has the same visibility, edits one, or deletes one. */
export type FolderDialogTarget =
  | { kind: "create"; projectId: Id<"projects">; parentId?: Id<"artifactFolders">; visibility: ArtifactFolder["visibility"] }
  | { kind: "edit"; folder: ArtifactFolder }
  | { kind: "delete"; folder: ArtifactFolder };

/** Mounted while a target is set, so each opening starts from its own name and color. */
export function FolderDialog({ target, onCreated, onDeleted, onClose }: { target: FolderDialogTarget; onCreated: (folderId: Id<"artifactFolders">) => void; onDeleted: (folderId: string) => void; onClose: () => void }) {
  return target.kind === "delete" ? <DeleteFolderDialog folder={target.folder} onDeleted={onDeleted} onClose={onClose} /> : <FolderFormDialog target={target} onCreated={onCreated} onClose={onClose} />;
}

function FolderFormDialog({ target, onCreated, onClose }: { target: Exclude<FolderDialogTarget, { kind: "delete" }>; onCreated: (folderId: Id<"artifactFolders">) => void; onClose: () => void }) {
  const createFolder = useMutation(api.artifacts.artifactFolders.create);
  const updateFolder = useMutation(api.artifacts.artifactFolders.update);
  const current = target.kind === "create" ? { name: "", color: null } : { name: target.folder.name, color: target.folder.color ?? null };
  const [name, setName] = useState(current.name);
  const [color, setColor] = useState<string | null>(current.color);
  const [isSaving, setIsSaving] = useState(false);
  const trimmed = name.trim();
  // Only what the user changes is sent, so a teammate's change to the other one stays.
  const changes = { ...(trimmed !== current.name && { name: trimmed }), ...(color !== current.color && { color }) };
  const isInvalid = trimmed === "" || Object.keys(changes).length === 0;
  const isNewPrivate = target.kind === "create" && target.visibility === "private";
  const copy =
    target.kind === "create"
      ? { title: isNewPrivate ? "New private folder" : "New folder", action: "Create", done: "Folder created", failure: "Could not create the folder" }
      : { title: "Edit folder", action: "Save", done: "Folder updated", failure: "Could not update the folder" };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (isInvalid || isSaving) return;
    setIsSaving(true);
    try {
      if (target.kind === "create") onCreated(await createFolder({ projectId: target.projectId, parentId: target.parentId, visibility: target.visibility, name: trimmed, ...(color && { color }) }));
      else await updateFolder({ folderId: target.folder._id, ...changes });
      toast.success(copy.done);
      onClose();
    } catch (error) {
      showConvexErrorToast(error, copy.failure);
      setIsSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Otherwise no description: the name field speaks for itself. */}
      <DialogContent {...(!isNewPrivate && { "aria-describedby": undefined })}>
        <form onSubmit={(event) => void save(event)}>
          <DialogHeader>
            <DialogTitle>{copy.title}</DialogTitle>
            {isNewPrivate ? <DialogDescription>Only you and your agents can see it and what is in it.</DialogDescription> : null}
          </DialogHeader>
          <div className="flex gap-2 py-4">
            <ColorPicker value={color} onChange={setColor} palette="extended" disabled={isSaving} triggerClassName="shrink-0" triggerAriaLabel="Folder color" />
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

/** Stays open on a refusal: the folder still holds something, and only then is there anything to explain. Closed before the answer, a toast says it. */
function DeleteFolderDialog({ folder, onDeleted, onClose }: { folder: ArtifactFolder; onDeleted: (folderId: string) => void; onClose: () => void }) {
  const removeFolder = useMutation(api.artifacts.artifactFolders.remove);
  const [state, setState] = useState<"asking" | "deleting" | "refused">("asking");
  const isPrivate = folder.visibility === "private";
  const isMounted = useRef(false);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  const remove = async () => {
    setState("deleting");
    try {
      await removeFolder({ folderId: folder._id });
      toast.success("Folder deleted");
      onDeleted(folder._id);
      onClose();
    } catch (error) {
      if (isMounted.current && getErrorMessage(error, "") === errors.ARTIFACT_FOLDER_NOT_EMPTY) return setState("refused");
      showConvexErrorToast(error, "Could not delete the folder");
      onClose();
    }
  };
  const isRefused = state === "refused";
  return (
    <AlertDialog open onOpenChange={onClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">{isRefused ? `"${folder.name}" isn't empty` : "Delete folder?"}</AlertDialogTitle>
          <AlertDialogDescription aria-live="polite" className="wrap-anywhere">
            {isRefused
              ? `Move or delete what's in it first.${isPrivate ? "" : " If it looks empty, it may hold private files that only their owner sees."}`
              : `"${folder.name}" will be deleted${isPrivate ? "" : " for everyone in the workspace"}. Only an empty folder can be deleted.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          {/* Keyed, so it takes focus from the Delete that leaves. */}
          <AlertDialogCancel key={String(isRefused)} autoFocus={isRefused}>
            {isRefused ? "Close" : "Cancel"}
          </AlertDialogCancel>
          {isRefused ? null : (
            <AlertDialogAction
              variant="destructive"
              disabled={state === "deleting"}
              onClick={(event) => {
                // The dialog waits for the answer.
                event.preventDefault();
                void remove();
              }}
            >
              Delete
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
