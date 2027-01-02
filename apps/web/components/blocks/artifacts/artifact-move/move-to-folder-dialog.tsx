"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeft, ChevronRight, FolderPlus, Lock, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { FolderIcon } from "@/components/blocks/artifacts/folder-icon";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { getSearchablePickerItemProps, handleSearchablePickerKeyDown } from "@/components/custom/searchable-picker-keyboard";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebounce } from "@/hooks/react/use-debounce";
import { countItems, folderDistinctions, folderLocation, folderPathLabel, MAX_FOLDER_NAME_LENGTH, ROOT_NAME, toNameSearch } from "@/lib/artifacts/naming";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { useMoveToFolder, type FolderMoveItem } from "./use-move-to-folder";

const NO_RESULTS: FoundFolder[] = [];

type Path = NonNullable<FunctionReturnType<typeof api.artifacts.artifactFolders.getPath>>;

type PickerFolder = FunctionReturnType<typeof api.artifacts.artifactFolders.list>[number];
type FoundFolder = FunctionReturnType<typeof api.artifacts.artifactFolders.search>[number];

const toPlace = ({ _id, name, visibility }: Path[number]): Path[number] => ({ _id, name, visibility });

export type PickerItem = FolderMoveItem & { folderId: string | null };

/** What a place does to the selection, said before the move: how many files turn private, how many pins go, and what stays. */
function moveNotes(items: PickerItem[], kind: "private" | "team"): string[] {
  const fits = (item: PickerItem) => !item.onlyInto || item.onlyInto === kind;
  const turning = kind === "private" ? items.filter((item) => item.kind === "artifact" && !item.isPrivate && fits(item)) : [];
  const pinned = turning.filter((item) => item.isPinned).length;
  const staying = items.filter((item) => !fits(item));
  if (items.length === 1) return turning.length > 0 ? [`Becomes private${pinned ? " and leaves the team's sidebar" : ""}: only you and your agents will see it.`] : [];
  const isOne = turning.length === 1;
  return [
    turning.length > 0 &&
      `${countItems(turning)} ${isOne ? "becomes" : "become"} private${pinned ? `, and ${pinned} ${pinned === 1 ? "leaves" : "leave"} the team's sidebar` : ""}: only you and your agents will see ${isOne ? "it" : "them"}.`,
    staying.length > 0 && `${countItems(staying)} can't go into a ${kind} folder and ${staying.length === 1 ? "stays" : "stay"} where ${staying.length === 1 ? "it is" : "they are"}.`,
  ].filter((note) => note !== false);
}

/** A folder to open: in the list of the one it is in, or found by name, where it says which that is. */
function FolderRow({
  folder,
  distinction,
  location,
  disabled,
  isPending = false,
  onOpen,
}: {
  folder: PickerFolder;
  distinction: string | undefined;
  location?: { label: string; title: string };
  disabled: boolean;
  /** Disabled for a moment, so it doesn't dim. */
  isPending?: boolean;
  onOpen: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        {...getSearchablePickerItemProps(!disabled)}
        disabled={disabled}
        data-folder-id={folder._id}
        onClick={onOpen}
        className={cn(
          "flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left text-sm outline-none hover:bg-accent hover:[--folder-max-l:0.59] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:pointer-events-none",
          !isPending && "disabled:opacity-50"
        )}
      >
        <FolderIcon color={folder.color} />
        <span title={folder.name} className="min-w-0 flex-1 truncate">
          {folder.name}
        </span>
        {distinction ? <span className="shrink-0 text-xs text-muted-foreground">{distinction}</span> : null}
        {location ? (
          <span title={location.title} className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
            {location.label}
          </span>
        ) : null}
        {folder.visibility === "private" ? <Lock className="size-3 shrink-0 text-muted-foreground" aria-label="Private" /> : null}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
    </li>
  );
}

/** Picks where files and folders go, one level at a time from where they are (docs/specs/project-artifacts.md#moving-within-the-project). Mounted while open. */
export function MoveToFolderDialog({
  projectId,
  items,
  onMoved,
  onClose,
}: {
  projectId: Id<"projects">;
  /** At least one, as they were when the picker opened: a live folder would hide a teammate's move from the stale check. */
  items: PickerItem[];
  onMoved?: (ids: string[]) => void;
  onClose: () => void;
}) {
  const move = useMoveToFolder(onMoved);
  // Search results come from everywhere; then the picker starts at the root.
  const from = items.every((item) => item.folderId === items[0].folderId) ? items[0].folderId : null;
  const title = items.length === 1 ? `"${items[0].name}"` : countItems(items);
  const [isMoving, setIsMoving] = useState(false);
  // Null until the first step; the start comes from the server.
  const [walked, setWalked] = useState<(Path[number] & { distinction?: string })[] | null>(null);
  const start = useQuery(api.artifacts.artifactFolders.getPath, walked === null && from !== null ? { projectId, folderId: from } : "skip");
  // A folder that is gone starts at the root.
  const path: typeof walked | undefined = walked ?? (from === null || start === null ? [] : start);
  const here = path?.at(-1);
  const fits = (kind: "private" | "team") => items.some((item) => !item.onlyInto || item.onlyInto === kind);
  const isMoved = (folderId: string) => items.some((item) => item.id === folderId);

  // A search finds folders at any depth and takes the list's place (docs/specs/project-artifacts.md#moving-within-the-project).
  const [query, setQuery] = useState("");
  const terms = toNameSearch(query);
  const search = useDebounce(terms, 200);
  const isSearching = terms !== "";
  const answer = useQuery(api.artifacts.artifactFolders.search, isSearching && search ? { projectId, search } : "skip");
  // The last results stay until the next ones are there. Until then none opens: Enter would pick from an answer to something else.
  const isPending = search !== terms || answer === undefined;
  const [results, setResults] = useState<FoundFolder[] | undefined>(undefined);
  if (isSearching ? answer !== undefined && answer !== results : results !== undefined) setResults(answer);
  // Neither a folder that could take none of them, nor a moved one or what is in it.
  const found = results?.filter((folder) => fits(folder.visibility) && ![folder, ...folder.path].some(({ _id }) => isMoved(_id)));

  // A folder that could take none of them isn't offered.
  const folders = useQuery(api.artifacts.artifactFolders.list, path && !isSearching ? { projectId, ...(here && { parentId: here._id }) } : "skip")?.filter(
    (folder) => fits(folder.visibility)
  );
  const isCurrent = path !== undefined && items.every((item) => item.folderId === (here?._id ?? null));
  const hereName = here?.name ?? ROOT_NAME;
  const isPrivate = here?.visibility === "private";
  const notes = here && !isCurrent ? moveNotes(items, here.visibility) : [];
  const noteId = useId();
  const above = [ROOT_NAME, ...(path ?? []).slice(0, -1).map((folder) => folder.name)];

  const distinctions = folderDistinctions((isSearching ? found : folders) ?? NO_RESULTS);
  const hasChoice = folders?.some((folder) => !isMoved(folder._id));
  const kindLabel = fits("team") ? "folders" : "private folders";

  // A step replaces the button that had focus: into the new list, or back to the folder just left.
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const moveRef = useRef<HTMLButtonElement>(null);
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
    setQuery("");
  };
  /** Opened, so Move here is the one thing left to do. */
  const focusMove = () => setTimeout(() => (moveRef.current?.disabled ? backRef : moveRef).current?.focus());
  const openFound = (folder: FoundFolder) => {
    setWalked([...folder.path, { ...toPlace(folder), distinction: distinctions.get(folder._id) }]);
    setQuery("");
    focusMove();
  };

  // New folder, in the folder shown and with its visibility. At the root it is a team folder, unless none of the items could go into one.
  const createFolder = useMutation(api.artifacts.artifactFolders.create);
  const newFolderRef = useRef<HTMLButtonElement>(null);
  const [newName, setNewName] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const isBusy = isMoving || isCreating;
  // Kept from when the naming starts: if the folder goes meanwhile, a private one's name must not land at the root, for the team to read.
  const [newIn, setNewIn] = useState<{ parentId?: Id<"artifactFolders">; visibility: "private" | "team" }>({ visibility: "team" });
  const startNaming = () => {
    setNewIn({ ...(here && { parentId: here._id }), visibility: here?.visibility ?? (fits("team") ? "team" : "private") });
    setNewName("");
  };
  const stopNaming = () => {
    setNewName(null);
    // Disabled until the next render.
    setTimeout(() => newFolderRef.current?.focus());
  };
  const create = async (event: FormEvent) => {
    event.preventDefault();
    const name = newName?.trim();
    if (!name || !path || isBusy) return;
    setIsCreating(true);
    try {
      const folderId = await createFolder({ projectId, ...newIn, name });
      setNewName(null);
      const distinction = folderDistinctions([...(folders ?? []), { _id: folderId, name, createdAt: Date.now() }]).get(folderId);
      setWalked([...path, { _id: folderId, name, visibility: newIn.visibility, distinction }]);
      focusMove();
    } catch (error) {
      showConvexErrorToast(error, "Could not create the folder");
    } finally {
      setIsCreating(false);
    }
  };

  const confirm = async () => {
    setIsMoving(true);
    if (await move(items, { folderId: here?._id ?? null, folderName: hereName, distinction: here?.distinction, isPrivate })) onClose();
    else setIsMoving(false);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* No description: the title and the list speak for themselves. */}
      <DialogContent
        aria-describedby={undefined}
        className="flex max-h-[calc(100dvh-2rem)] flex-col"
        // A touch keyboard would cover the list.
        onOpenAutoFocus={(event) => {
          if (!window.matchMedia?.("(pointer: coarse)").matches) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        onEscapeKeyDown={(event) => {
          if (newName === null && query === "") return;
          event.preventDefault();
          if (newName === null) {
            setQuery("");
            searchRef.current?.focus();
          } else if (!isCreating) stopNaming();
        }}
      >
        <DialogHeader>
          <DialogTitle title={title} className="line-clamp-2 min-w-0 pr-6 leading-snug wrap-anywhere">Move {title}</DialogTitle>
        </DialogHeader>
        <div
          ref={pickerRef}
          onKeyDown={(event) => newName === null && handleSearchablePickerKeyDown(event, pickerRef.current)}
          className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border edge-quiet"
        >
          <DropdownSearchInput
            ref={searchRef}
            wrapperClassName="shrink-0 border-b edge-quiet p-1"
            className="has-[[data-slot=input-group-control]:disabled]:bg-transparent dark:has-[[data-slot=input-group-control]:disabled]:bg-transparent"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // A level still loading must not take focus from it.
            onFocus={() => (steppedFrom.current = undefined)}
            placeholder="Search folders"
            aria-label="Search folders"
            disabled={isBusy || newName !== null}
            showClearButton={query !== ""}
            onClear={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
          />
          <div className="flex h-11 shrink-0 items-center gap-2 border-b edge-quiet px-2">
            {isSearching ? (
              <span className="px-1 text-sm text-muted-foreground">Results from all folders</span>
            ) : (
              <>
                {path && here ? (
                  <Button ref={backRef} variant="ghost" size="icon-sm" aria-label={`Back to ${above.at(-1)}`} disabled={isBusy || newName !== null} onClick={() => step(path.slice(0, -1), here._id)}>
                    <ArrowLeft />
                  </Button>
                ) : null}
                <span aria-live="polite" title={folderPathLabel(path ?? [])} className="flex min-w-0 gap-1 px-1 text-sm">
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
              </>
            )}
          </div>
          {newName !== null ? (
            <form onSubmit={(event) => void create(event)} className="flex h-11 shrink-0 items-center gap-2 border-b edge-quiet px-2">
              <Input
                aria-label={newIn.visibility === "private" ? "New private folder's name" : "New folder's name"}
                placeholder={newIn.visibility === "private" ? "Private folder name" : "Folder name"}
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                maxLength={MAX_FOLDER_NAME_LENGTH}
                readOnly={isCreating}
                autoFocus
                className="h-8 min-w-0 flex-1"
              />
              <Button type="submit" size="sm" disabled={newName.trim() === "" || isBusy}>
                Create
              </Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Cancel the new folder" disabled={isCreating} onClick={stopNaming}>
                <X />
              </Button>
            </form>
          ) : null}
          {/* A short screen shrinks the list, so the buttons stay in view; the note and the name field take their room from it too. */}
          <div className={cn("flex min-h-0 flex-col", newName === null ? "h-64" : "h-53")}>
            <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1">
              {isSearching && found && !(isPending && found.length === 0) ? (
                found.length === 0 ? (
                  <p className="flex h-full items-center justify-center text-sm text-muted-foreground">No {kindLabel} match</p>
                ) : (
                  <ul>
                    {found.map((folder) => (
                      <FolderRow
                        key={folder._id}
                        folder={folder}
                        distinction={distinctions.get(folder._id)}
                        location={{
                          label: items.every((item) => item.folderId === folder._id) ? "Current location" : `in ${folderLocation(folder.path)}`,
                          title: folderPathLabel(folder.path),
                        }}
                        disabled={isBusy || isPending}
                        isPending={isPending}
                        onOpen={() => openFound(folder)}
                      />
                    ))}
                  </ul>
                )
              ) : folders === undefined ? (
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
                    <FolderRow
                      key={folder._id}
                      folder={folder}
                      distinction={distinctions.get(folder._id)}
                      // A folder can't go into itself, so there is nothing to open.
                      disabled={isBusy || newName !== null || isMoved(folder._id)}
                      onOpen={() => step([...(path ?? []), { ...toPlace(folder), distinction: distinctions.get(folder._id) }], null)}
                    />
                  ))}
                </ul>
              )}
            </div>
            {notes.length > 0 && !isSearching ? (
              // There is no confirm, so it says before the move what the team loses.
              <div id={noteId} className="flex shrink-0 items-start gap-2 border-t edge-quiet px-3 py-2 text-xs text-muted-foreground">
                {isPrivate ? <Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" /> : null}
                <div className="space-y-1">
                  {notes.map((note) => (
                    <p key={note}>{note}</p>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
        {/* One row on phones too, which leaves the list its room. */}
        <DialogFooter className="flex-row justify-end">
          <Button ref={newFolderRef} variant="ghost" className="mr-auto -ml-2 text-muted-foreground" disabled={folders === undefined || isBusy || newName !== null} onClick={startNaming}>
            {/* The narrowest phones have room for the icon only. */}
            <FolderPlus /> <span className="max-[22rem]:sr-only">New folder</span>
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button ref={moveRef} aria-describedby={notes.length > 0 && !isSearching ? noteId : undefined} disabled={!path || isSearching || isCurrent || isBusy || newName !== null} onClick={() => void confirm()}>
            Move here
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
