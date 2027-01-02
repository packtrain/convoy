"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ComponentProps, type FocusEvent, type RefObject } from "react";
import { useMutation, useQuery } from "convex/react";
// Pins each loaded page's end, so a rerun can't skip or repeat rows across pages (merged streams don't record it).
import { usePaginatedQuery } from "convex-helpers/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowDownAZ, CalendarPlus, ChevronDown, Clock, Copy, FileCode, FileLock, FileText, Files, Folder, FolderInput, FolderLock, FolderPlus, Inbox, LayoutGrid, Link2, List, ListFilter, Lock, MoreHorizontal, Pin, PinOff, Plus, Send, Trash2, User, Users, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { NoAccess } from "@/components/blocks/no-access";
import { NotFoundState } from "@/components/blocks/not-found-state";
import { MoveToFolderDialog, useArtifactMoveDrops, type PickerItem } from "@/components/blocks/artifacts/artifact-move";
import {
  SheetMenu,
  SheetMenuLabel,
  SheetMenuRadioGroup,
  SheetMenuRadioItem,
  SheetMenuSeparator,
} from "@/components/blocks/mobile/mobile-sheet-menu";
import { EmptyState } from "@/components/custom/empty-state";
import { SearchInput } from "@/components/custom/search-input";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useDebounce } from "@/hooks/react/use-debounce";
import { useLastResolvedValue } from "@/hooks/react/use-last-resolved-value";
import { useAppAuth, useAppConvexAuth } from "@/lib/auth/hooks";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { artifactNameFromFile, getArtifactFileContentType } from "@/lib/artifacts/hooks/use-task-artifacts";
import type { ArtifactBatchItem } from "@/convex/artifacts/lib/validators";
import { ARTIFACT_BATCH_MAX } from "@/convex/lib/constants";
import { useArtifactOnlyInto } from "@/lib/artifacts/hooks/use-artifact-only-into";
import { useProjectArtifactPins, type ArtifactPin } from "@/lib/artifacts/hooks/use-artifact-pin";
import { readLocalString, writeLocalString } from "@/lib/browser/local-storage";
import { setResourceDragPayloads } from "@/lib/tasks/resource-drag";
import { showConvexErrorToast } from "@/lib/errors";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { AppLink, appRoute, href, useNavigation, useRouteParams } from "@/lib/navigation";
import { folderDistinctions, ROOT_NAME, toNameSearch } from "@/lib/artifacts/naming";
import { copyArtifactLink } from "@/lib/artifacts/share-link";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { DeleteArtifactDialog } from "@/components/blocks/artifacts/delete-artifact-dialog";
import { copyId, FolderBreadcrumb, FolderDialog, FolderItem, HOVER_ONLY, ItemLocation, PrivateLock, type ArtifactFolder, type DragProps, type FolderDialogTarget, UpItem } from "./artifact-folders";
import { ArtifactSelectionToolbar, BATCH_LIMIT, deleteLabel, DeleteSelectionDialog, iconUnderCheckbox, ItemCheckbox, type ItemSelect, moveLabel, SELECTED_ITEM, selectLinkProps, SelectMenuItem, setSelectionDragImage, useArtifactSelection } from "./artifact-selection";

const PAGE_SIZE = 40;
const CARD_GRID = "grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3";
// Short cards, so phones fit two across.
const FOLDER_GRID = cn(CARD_GRID, "max-sm:grid-cols-2");
// A search result's card also says where the folder is, on the same line.
const FOUND_FOLDER_GRID = cn(CARD_GRID, "grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]");
const EMPTY_ITEM_ID = "empty";
const LAYOUT_STORAGE_KEY = "project-artifacts-layout";

const LAYOUTS = { grid: { label: "Grid", icon: LayoutGrid }, list: { label: "List", icon: List } } as const;
type Layout = keyof typeof LAYOUTS;
const TYPES = {
  all: { label: "All types", icon: Files },
  markdown: { label: "Markdown", icon: FileText },
  html: { label: "HTML", icon: FileCode },
} as const;
type TypeFilter = keyof typeof TYPES;
const SORTS = {
  updatedAt: { label: "Last updated", icon: Clock },
  createdAt: { label: "Date created", icon: CalendarPlus },
  name: { label: "Name", icon: ArrowDownAZ },
} as const;
type Sort = keyof typeof SORTS;
const OWNERS = {
  anyone: { label: "Owned by anyone", icon: Users },
  you: { label: "Owned by you", icon: User },
  // Other members' Team artifacts, and yours: v1 shares with the whole team only.
  sharedWithYou: { label: "Team, by others", icon: Inbox },
  sharedByYou: { label: "Team, by you", icon: Send },
  private: { label: "Private", icon: Lock },
} as const;
type Owner = keyof typeof OWNERS;

const readLayout = (): Layout => (readLocalString(LAYOUT_STORAGE_KEY) === "list" ? "list" : "grid");

type ArtifactSummary = FunctionReturnType<typeof api.artifacts.artifacts.listProjectArtifacts>["page"][number];

/** One in the open folder, or one a search found, with its `path`. */
type ShownFolder = ArtifactFolder & Partial<Pick<FunctionReturnType<typeof api.artifacts.artifactFolders.search>[number], "path">>;

const toFolderMove = ({ _id, name, parentId, visibility }: ArtifactFolder): PickerItem => ({ kind: "folder", id: _id, name, folderId: parentId ?? null, onlyInto: visibility });

const toDestination = ({ _id, name, visibility }: Pick<ArtifactFolder, "_id" | "name" | "visibility">, path: { _id: string }[] = []) => ({
  folderId: _id,
  folderName: name,
  isPrivate: visibility === "private",
  above: path.map((folder) => folder._id),
});

/**
 * When the item that had focus leaves the list (moved, deleted), its menu button goes too and focus drops to the body.
 * This hands it to the next item, else the one before, else the first there is, else `fallback`. Another `scope` is another list, so nothing left it.
 */
function useFocusAfterRemoval({ ids, scope, isDialogOpen, fallback }: { ids: string[]; scope: string; isDialogOpen: boolean; fallback: RefObject<HTMLElement | null> }) {
  const focused = useRef<string | null>(null);
  const last = useRef({ ids, scope });
  const neighbors = useRef<string[] | null>(null);
  const created = useRef<string | null>(null);
  const key = ids.join();
  useEffect(() => {
    const before = last.current;
    last.current = { ids, scope };
    if (before.scope !== scope) {
      focused.current = null;
      neighbors.current = null;
      return;
    }
    const index = focused.current === null || ids.includes(focused.current) ? -1 : before.ids.indexOf(focused.current);
    if (index !== -1) neighbors.current = [...before.ids.slice(index + 1), ...before.ids.slice(0, index).reverse()];
    if (!neighbors.current || isDialogOpen) return;
    let timer: ReturnType<typeof setTimeout>;
    const restore = () => {
      const active = document.activeElement;
      // A dialog holds focus until it has faded out, then drops it.
      if (active?.closest('[role="dialog"], [role="alertdialog"]')) {
        timer = setTimeout(restore, 50);
        return;
      }
      const next = [created.current, ...(neighbors.current ?? [])].find((id) => id !== null && ids.includes(id)) ?? ids[0];
      neighbors.current = null;
      created.current = null;
      if (active && active !== document.body) return;
      (document.querySelector<HTMLElement>(`[data-item-id="${next}"] a`) ?? fallback.current)?.focus();
    };
    // After the dialog that just closed has tried to return focus itself.
    timer = setTimeout(restore);
    return () => clearTimeout(timer);
    // `key` stands for `ids`, a new array each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scope, isDialogOpen, fallback]);
  const onFocusCapture = (event: FocusEvent<HTMLElement>) => {
    const id = event.target.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
    if (id) focused.current = id;
    // On to another control of the page. A menu or dialog of the item is a portal, so it is outside.
    else if (event.currentTarget.contains(event.target)) focused.current = null;
  };
  /** The new folder takes over from the empty folder's button, which leaves; from the toolbar, focus goes back there. */
  const onFolderCreated = (id: string) => {
    if (focused.current === EMPTY_ITEM_ID) created.current = id;
  };
  return { onFocusCapture, onFolderCreated };
}

/** One folder of the project's own artifacts (docs/specs/project-artifacts.md#artifacts-page): its folders, then a paginated grid or list. */
export function ProjectArtifactsPage() {
  const { organizationSlug, projectAlias } = useRouteParams<{ organizationSlug: string; projectAlias: string }>();
  const { organizationId } = useCurrentOrgProject();
  const { isAuthenticated } = useAppConvexAuth();
  const { userId } = useAppAuth();
  const project = useQuery(api.projects.core.getByAlias, isAuthenticated ? { organizationId, alias: projectAlias } : "skip");
  const projectId = project?._id;
  const { myRole, readOnlyReason } = useProjectPermissions(projectId ?? null);
  const navigation = useNavigation();
  const createArtifact = useMutation(api.artifacts.artifacts.createTaskArtifact);

  const [layout, setLayout] = useState<Layout>(readLayout);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<TypeFilter>("all");
  const [sort, setSort] = useState<Sort>("updatedAt");
  const [owner, setOwner] = useState<Owner>("anyone");
  const searchTerms = toNameSearch(query);
  const debouncedSearch = useDebounce(searchTerms, 200);
  // Clearing takes effect at once, so an opened folder doesn't wait out the delay.
  const search = searchTerms && debouncedSearch;
  // The open folder's ID, unchecked; null at the root. The server answers a bad one with null and empty lists.
  const folderParam = new URLSearchParams(navigation.location.search).get("folder");
  const [deleteTarget, setDeleteTarget] = useState<ArtifactSummary | null>(null);
  const [folderDialog, setFolderDialog] = useState<FolderDialogTarget | null>(null);
  const [moveTarget, setMoveTarget] = useState<PickerItem[] | null>(null);
  const [deleteSelection, setDeleteSelection] = useState<ComponentProps<typeof DeleteSelectionDialog>["items"] | null>(null);
  const [shownFolder, setShownFolder] = useState(folderParam);
  if (shownFolder !== folderParam) {
    setShownFolder(folderParam);
    setQuery("");
    // An open dialog would act on the folder the page has left.
    setFolderDialog(null);
    setDeleteTarget(null);
    setMoveTarget(null);
    setDeleteSelection(null);
  }
  // By viewer: the cache can outlive a sign-out, and it holds private folders and files.
  const projectCacheKey = projectId && userId ? `${userId}:${projectId}` : null;
  const folderCacheKey = projectCacheKey && `${projectCacheKey}:${folderParam ?? "root"}`;
  const folderPath = useLastResolvedValue({
    cacheKey: folderCacheKey && `project-artifact-path:${folderCacheKey}`,
    enabled: true,
    value: useQuery(api.artifacts.artifactFolders.getPath, projectId && folderParam !== null ? { projectId, folderId: folderParam } : "skip"),
  });
  const openFolder = folderPath?.at(-1);
  // The open folder's way down. Its delete can empty the path before it answers, so the last one stays.
  const openPath = useRef(folderPath);
  useEffect(() => {
    if (folderPath !== null) openPath.current = folderPath;
  });
  /** A search can show the open folder too. Without it, the page is the nearest folder left above it. */
  const leaveDeleted = (ids: string[]) => {
    const path = openPath.current ?? [];
    if (!ids.includes(path.at(-1)?._id ?? "")) return;
    navigation.replace(appRoute.projectArtifacts(organizationSlug, projectAlias, path.filter((folder) => !ids.includes(folder._id)).at(-1)?._id));
  };
  const folderId = openFolder?._id;
  // What is created in a private folder is private too (docs/specs/project-artifacts.md#private-folders).
  const isPrivateFolder = openFolder?.visibility === "private";
  const folders = useLastResolvedValue<ArtifactFolder[]>({
    cacheKey: folderCacheKey && `project-artifact-folders:${folderCacheKey}`,
    enabled: true,
    value: useQuery(api.artifacts.artifactFolders.list, projectId && !search ? { projectId, ...(folderParam !== null && { parentId: folderParam }) } : "skip"),
  });
  // A search takes the folder list's place, so it is one subscription either way.
  const foundFolders = useQuery(api.artifacts.artifactFolders.search, projectId && search ? { projectId, search } : "skip");
  const { results, status, loadMore } = usePaginatedQuery(
    api.artifacts.artifacts.listProjectArtifacts,
    projectId
      ? // A search covers the whole project; without one, only the open folder.
        { projectId, owner, sort, ...(type !== "all" && { contentType: type }), ...(search ? { search, withFolderNames: true } : { folderId: folderParam }) }
      : "skip",
    { initialNumItems: PAGE_SIZE }
  );
  // A new search or filter keeps the last cards up until its first match or its end, and a search until its folders are there too.
  // Search results are cached apart: they come from every folder, so the open one must not show them as its own.
  const isPending = status === "LoadingFirstPage" || (results.length === 0 && status !== "Exhausted") || (search !== "" && foundFolders === undefined);
  const files = useLastResolvedValue({
    cacheKey: folderCacheKey && `project-artifacts:${folderCacheKey}`,
    enabled: true,
    value: isPending || search ? undefined : results,
  });
  // One object per answer: the cache is written when it changes.
  const answer = useMemo(() => (foundFolders ? { files: results, folders: foundFolders } : undefined), [results, foundFolders]);
  const found = useLastResolvedValue({
    cacheKey: projectCacheKey && search ? `project-artifacts-search:${projectCacheKey}` : null,
    enabled: true,
    value: isPending || !search ? undefined : answer,
  });
  const shown = found?.files ?? files;
  // In a folder they wait for the path: the way up goes before them.
  const shownFolders: ShownFolder[] | undefined = found?.folders ?? (folderParam !== null && !folderPath ? undefined : folders);

  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (status !== "CanLoadMore") return;
    // A filter that matched nothing yet shows no sentinel, so read on.
    if (results.length === 0) {
      loadMore(PAGE_SIZE);
      return;
    }
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) loadMore(PAGE_SIZE);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [status, loadMore, results.length]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const isMobile = useIsMobile();
  const [isCreating, setIsCreating] = useState(false);
  const itemIds = [...(shownFolders ?? []), ...(shown ?? [])].map((item) => item._id);
  // Members move, delete and select files and folders on the page (docs/specs/project-artifacts.md#moving).
  const canMove = projectId !== undefined && readOnlyReason === null;
  const { onFocusCapture, onFolderCreated } = useFocusAfterRemoval({
    // The empty folder's New folder button counts as an item: it leaves when the first folder arrives.
    ids: itemIds.length > 0 ? itemIds : [EMPTY_ITEM_ID],
    scope: [folderCacheKey, search, type, owner].join(),
    isDialogOpen: moveTarget !== null || folderDialog !== null || deleteTarget !== null || deleteSelection !== null,
    fallback: searchRef,
  });
  const selection = useArtifactSelection({ itemIds, isLoading: shownFolders === undefined || shown === undefined || isPending, scope: folderParam ?? "", enabled: canMove, onDelete: () => deleteSelected() });
  // Viewers get no create actions (docs/specs/read-only-viewer-ux.md); while the role loads they show disabled.
  const showCreate = myRole === undefined || readOnlyReason === null;
  const canCreate = projectId !== undefined && readOnlyReason === null && !isCreating && (folderParam === null || folderId !== undefined);
  const open = (artifactId: Id<"artifacts">) => navigation.push(appRoute.projectArtifact(organizationSlug, projectAlias, artifactId));
  const create = async (
    args: () => Promise<{ name: string; content?: string; contentType?: "markdown" | "html"; visibility?: "private" }>,
    failure: string
  ) => {
    if (!projectId || !canCreate) return;
    setIsCreating(true);
    try {
      open(await createArtifact({ projectId, ...(folderId && { folderId }), ...(await args()) }));
    } catch (error) {
      showConvexErrorToast(error, failure);
    } finally {
      setIsCreating(false);
    }
  };
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    const contentType = file && getArtifactFileContentType(file);
    if (!file || !contentType) return;
    await create(async () => ({ name: artifactNameFromFile(file), content: await file.text(), contentType }), `Could not upload "${file.name}"`);
  };
  const moveDrops = useArtifactMoveDrops({ projectId: canMove ? projectId : undefined, scope: folderParam ?? "", onMoved: selection.deselect });
  // The page itself takes a task's artifacts, into the open folder; its own files and folders go onto a folder or a breadcrumb.
  const pageDrop =
    folderParam === null ? moveDrops.dropTarget("project") : openFolder ? moveDrops.dropTarget(toDestination(openFolder), { tasksOnly: true }) : null;
  const pinFor = useProjectArtifactPins(projectId, { canEdit: canMove });
  const onlyInto = useArtifactOnlyInto();
  const toFileMove = (artifact: ArtifactSummary): PickerItem => ({
    kind: "artifact",
    id: artifact._id,
    name: artifact.name,
    folderId: artifact.folderId ?? null,
    isPrivate: artifact.visibility === "private",
    ...(pinFor?.(artifact)?.isPinned && { isPinned: true }),
    ...onlyInto(artifact),
  });
  const shownItems = () => [...(shownFolders ?? []).map(toFolderMove), ...(shown ?? []).map(toFileMove)];
  const selectedItems = () => shownItems().filter((item) => selection.isSelected(item.id));
  const isTooMany = (items: PickerItem[]) => {
    if (items.length <= ARTIFACT_BATCH_MAX) return false;
    toast.error(BATCH_LIMIT, { id: "artifact-batch-limit" });
    return true;
  };
  // The picker keeps the folder each item was seen in, for the stale check; what it says about pins and privacy is live.
  const asShownNow = (items: PickerItem[]) => {
    const now = new Map(shownItems().map((item) => [item.id, item]));
    return items.map((item) => ({ ...(now.get(item.id) ?? item), folderId: item.folderId }));
  };
  const deleteSelected = () => {
    // A search can show a folder next to what is in it: that goes first, so the folder is empty by its turn.
    const depth = new Map(shownFolders?.map((folder) => [folder._id as string, folder.path?.length ?? 0]));
    const items = selectedItems().sort((a, b) => (depth.get(b.id) ?? Number.MAX_SAFE_INTEGER) - (depth.get(a.id) ?? Number.MAX_SAFE_INTEGER));
    if (!isTooMany(items)) setDeleteSelection(items.map(({ kind, id }) => ({ kind, id }) as ArtifactBatchItem));
  };
  // An item outside the selection drags alone and leaves the selection as it is. Move and Delete in its menu do the same.
  const isInSelection = (id: string) => (selection.forItem(id)?.count ?? 1) > 1;
  const openMove = (items: PickerItem[]) => {
    if (!isTooMany(items)) setMoveTarget(items);
  };
  const moveItem = (item: PickerItem) => openMove(isInSelection(item.id) ? selectedItems() : [item]);
  const dragProps = (item: PickerItem): DragProps =>
    canMove
      ? {
          draggable: true,
          onDragStart: (event) => {
            const items = selection.isSelected(item.id) ? selectedItems() : [item];
            if (isTooMany(items)) return event.preventDefault();
            setResourceDragPayloads(event.dataTransfer, items.map(({ id, ...rest }) => ({ ...rest, resourceId: id, projectId })));
            if (items.length > 1) setSelectionDragImage(event, items.length);
            event.dataTransfer.effectAllowed = "move";
          },
        }
      : {};
  const chooseLayout = (next: Layout) => {
    setLayout(next);
    writeLocalString(LAYOUT_STORAGE_KEY, next);
  };

  if (project === null) {
    return <NoAccess organizationSlug={organizationSlug} message="You don't have access to this workspace." />;
  }

  if (folderParam !== null && folderPath === null) {
    return (
      <div className="flex min-h-screen flex-col">
        <NotFoundState
          title="Folder not found"
          action={
            <Button variant="secondary" asChild>
              <AppLink href={appRoute.projectArtifacts(organizationSlug, projectAlias)}>Back to artifacts</AppLink>
            </Button>
          }
        />
      </div>
    );
  }

  const isNarrowed = type !== "all" || owner !== "anyone";
  const isFiltered = search !== "" || isNarrowed;
  const clearFilters = () => {
    setQuery("");
    setType("all");
    setOwner("anyone");
    // The button leaves with the empty state.
    searchRef.current?.focus();
  };
  const createFolder = () => projectId && setFolderDialog({ kind: "create", projectId, parentId: folderId, visibility: isPrivateFolder ? "private" : "team" });
  const createDocument = () => void create(async () => ({ name: "Untitled" }), "Could not create the document");
  const distinctions = folderDistinctions(shownFolders ?? []);
  const folderItem = (folder: ShownFolder) => (
    <FolderItem
      key={folder._id}
      folder={folder}
      distinction={distinctions.get(folder._id)}
      path={folder.path}
      layout={layout}
      link={appRoute.projectArtifacts(organizationSlug, projectAlias, folder._id)}
      drop={moveDrops.dropTarget({ ...toDestination(folder, folder.path), distinction: distinctions.get(folder._id) })}
      dragProps={dragProps(toFolderMove(folder))}
      select={selection.forItem(folder._id)}
      // The open folder, found by a search: its link leads to this page, so only the results have to go.
      onOpen={folder._id === folderId ? () => setQuery("") : undefined}
      onMove={canMove ? () => moveItem(toFolderMove(folder)) : null}
      onEdit={canMove ? () => setFolderDialog({ kind: "edit", folder }) : null}
      onDelete={canMove ? () => (isInSelection(folder._id) ? deleteSelected() : setFolderDialog({ kind: "delete", folder })) : null}
    />
  );
  const isLoadingFiles = shownFolders === undefined || shown === undefined || (isPending && shown.length === 0);
  const folderItems = (shownFolders ?? []).map(folderItem);
  type PathFolder = NonNullable<typeof folderPath>[number];
  const dropOnto = (folder: PathFolder | null, area?: string) =>
    moveDrops.dropTarget(folder ? toDestination(folder, folderPath?.slice(0, folderPath.indexOf(folder))) : { folderId: null, folderName: ROOT_NAME }, { area });
  // The root, then the parent if that is another folder. Search results come from everywhere, so nothing is above them.
  const wayUp: (PathFolder | null)[] = found || !folderPath || !shownFolders ? [] : [null, ...folderPath.slice(-2, -1)];
  const upItems = wayUp.map((folder) => (
    <UpItem
      key={folder?._id ?? "root"}
      folder={folder}
      layout={layout}
      link={appRoute.projectArtifacts(organizationSlug, projectAlias, folder?._id)}
      drop={dropOnto(folder)}
    />
  ));
  const FileItem = layout === "grid" ? ArtifactCard : ArtifactRow;
  const fileItems = (isLoadingFiles ? [] : shown).map((artifact) => (
    <FileItem
      key={artifact._id}
      artifact={artifact}
      location={found && (artifact.folderName ?? ROOT_NAME)}
      pin={pinFor?.(artifact) ?? null}
      select={selection.forItem(artifact._id)}
      onMove={canMove ? () => moveItem(toFileMove(artifact)) : null}
      onDelete={canMove ? () => (isInSelection(artifact._id) ? deleteSelected() : setDeleteTarget(artifact)) : null}
      href={appRoute.projectArtifact(organizationSlug, projectAlias, artifact._id)}
      dragProps={dragProps(toFileMove(artifact))}
    />
  ));
  const emptyCopy = isFiltered
    ? { title: "No artifacts match", description: isNarrowed ? "Try another name, type, or owner." : "Try another name." }
    : folderParam
      ? { title: "This folder is empty", description: isPrivateFolder ? "Only you and your agents can see what is added here." : "New documents and folders show up here." }
      : { title: "No artifacts yet", description: "Documents the team and its agents write for the whole workspace show up here." };
  return (
    <main
      {...pageDrop?.dropProps}
      onFocusCapture={onFocusCapture}
      className={cn("flex min-h-screen flex-col bg-background text-foreground", pageDrop?.isOver && "ring-2 ring-inset ring-ring")}
    >
      {moveDrops.dialog}
      <header className="flex h-14 shrink-0 items-center border-b px-4">
        {folderParam !== null ? (
          <FolderBreadcrumb
            path={folderPath ?? undefined}
            organizationSlug={organizationSlug}
            projectAlias={projectAlias}
            dropTarget={(folder) => dropOnto(folder, "breadcrumb")}
          />
        ) : (
          <h1 className="min-w-0 truncate text-sm font-medium">Artifacts</h1>
        )}
      </header>
      <div className="flex flex-1 flex-col overflow-y-auto">
        <div className={cn("mx-auto flex w-full max-w-6xl flex-1 flex-col px-5 py-6 max-md:pb-(--mobile-nav-clearance) md:px-8", selection.isSelecting && "max-md:pb-[calc(var(--mobile-nav-clearance)+4rem)] md:pb-24")}>
          <div className="@container mb-4">
            <div className="flex items-center gap-2">
              <SearchInput
                ref={searchRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={!folderParam ? "Search artifacts" : isMobile ? "Search all" : "Search all artifacts"}
                aria-label="Search artifacts"
                showClearButton={query !== ""}
                onClear={() => setQuery("")}
                className="w-auto min-w-0 flex-1 @5xl:mr-auto @5xl:w-64 @5xl:flex-none"
              />
              <FilterMenu
                layout={layout}
                onLayoutChange={chooseLayout}
                type={type}
                owner={owner}
                sort={sort}
                isSearching={search !== ""}
                onTypeChange={setType}
                onOwnerChange={setOwner}
                onSortChange={setSort}
              />
              {showCreate ? (
                <ButtonGroup className="shrink-0">
                  <Button variant="outline" size="settings" disabled={!canCreate} onClick={createDocument}>
                    <Plus />
                    New document
                  </Button>
                  {/* Keyed, so another folder closes the open menu along with its dialog. */}
                  <DropdownMenu key={folderParam}>
                    <DropdownMenuTrigger asChild>
                      <Button variant="outline" size="settings" className="px-2" aria-label="More ways to create an artifact" disabled={!canCreate}>
                        <ChevronDown />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onSelect={createFolder}>
                        <FolderPlus /> New folder
                      </DropdownMenuItem>
                      {/* A team folder holds no private ones, and in a private folder everything new is private. */}
                      {folderParam === null ? (
                        <DropdownMenuItem onSelect={() => projectId && setFolderDialog({ kind: "create", projectId, visibility: "private" })}>
                          <FolderLock /> Private folder
                        </DropdownMenuItem>
                      ) : null}
                      {isPrivateFolder ? null : (
                        <DropdownMenuItem
                          onSelect={() => void create(async () => ({ name: "Untitled", visibility: "private" }), "Could not create the document")}
                        >
                          <FileLock /> Private document
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
                        <FileCode /> Upload .md or .html
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </ButtonGroup>
              ) : null}
              <input ref={fileInputRef} type="file" accept=".md,.html,.htm" className="hidden" onChange={(event) => void upload(event)} />
            </div>
          </div>
          {/* The breadcrumb still names the open folder, which the results don't stay in. */}
          {search && folderParam !== null ? <p className="mb-3 text-xs text-muted-foreground">Results from all folders</p> : null}
          {/* Files wait for the folders above them, so nothing shifts. The list keeps both in one frame. */}
          {layout === "list" ? (
            upItems.length + folderItems.length + fileItems.length > 0 ? (
              <div className="mb-4 divide-y rounded-lg border edge-quiet">
                {upItems}
                {folderItems}
                {fileItems}
              </div>
            ) : null
          ) : upItems.length + folderItems.length > 0 ? (
            <div role="group" aria-label="Folders" className={cn("mb-4", found ? FOUND_FOLDER_GRID : FOLDER_GRID)}>
              {upItems}
              {folderItems}
            </div>
          ) : null}
          {/* A folder below the root often holds none: then the row is just the way up. */}
          {shownFolders === undefined && layout === "grid" ? <FoldersSkeleton count={folderParam === null ? 4 : 2} /> : null}
          {isLoadingFiles ? (
            <ArtifactsSkeleton layout={layout} />
          ) : shown.length === 0 && folderItems.length > 0 && type === "all" && owner === "anyone" ? null : shown.length === 0 ? (
            <EmptyState
              variant={isFiltered ? "default" : "panel"}
              titleAs={isFiltered ? "h3" : "h2"}
              className={isFiltered ? undefined : "mx-auto mt-16 w-full max-w-4xl"}
              icon={folderParam !== null && !isFiltered ? Folder : FileText}
              title={emptyCopy.title}
              description={emptyCopy.description}
              action={
                isFiltered ? (
                  <Button variant="secondary" onClick={clearFilters}>
                    {isNarrowed ? "Clear filters" : "Clear search"}
                  </Button>
                ) : showCreate ? (
                  <>
                    {folderParam !== null ? (
                      <Button data-item-id={EMPTY_ITEM_ID} variant="outline" disabled={!canCreate} onClick={createFolder}>
                        New folder
                      </Button>
                    ) : null}
                    <Button disabled={!canCreate} onClick={createDocument}>
                      {folderParam !== null ? "New document" : "Write the first document"}
                    </Button>
                  </>
                ) : null
              }
            />
          ) : layout === "grid" ? (
            <div className={CARD_GRID}>{fileItems}</div>
          ) : null}
          <div ref={sentinelRef} className="h-px" />
          <DeleteArtifactDialog artifact={deleteTarget} onOpenChange={() => setDeleteTarget(null)} />
          {deleteSelection ? (
            <DeleteSelectionDialog
              items={deleteSelection}
              onDeleted={(ids) => {
                selection.deselect(ids);
                leaveDeleted(ids);
              }}
              onClose={() => setDeleteSelection((current) => (current === deleteSelection ? null : current))}
            />
          ) : null}
          {selection.isSelecting ? (
            <ArtifactSelectionToolbar count={selectedItems().length} onMove={() => openMove(selectedItems())} onDelete={deleteSelected} onClear={selection.clear} />
          ) : null}
          {moveTarget && projectId ? (
            <MoveToFolderDialog projectId={projectId} items={asShownNow(moveTarget)} onMoved={selection.deselect} onClose={() => setMoveTarget((current) => (current === moveTarget ? null : current))} />
          ) : null}
          {folderDialog ? <FolderDialog target={folderDialog} onCreated={onFolderCreated} onDeleted={(id) => leaveDeleted([id])} onClose={() => setFolderDialog((current) => (current === folderDialog ? null : current))} /> : null}
          {status === "LoadingMore" && !isPending ? <ArtifactsSkeleton layout={layout} count={layout === "grid" ? 6 : 3} className="mt-3" /> : null}
        </div>
      </div>
    </main>
  );
}

/** Layout, type, owner, and sort in one menu that stays open across picks; a bottom sheet on mobile. */
function FilterMenu({
  layout,
  onLayoutChange,
  type,
  owner,
  sort,
  isSearching,
  onTypeChange,
  onOwnerChange,
  onSortChange,
}: {
  layout: Layout;
  onLayoutChange: (layout: Layout) => void;
  type: TypeFilter;
  owner: Owner;
  sort: Sort;
  isSearching: boolean;
  onTypeChange: (type: TypeFilter) => void;
  onOwnerChange: (owner: Owner) => void;
  onSortChange: (sort: Sort) => void;
}) {
  const [open, setOpen] = useState(false);
  const isFiltered = type !== "all" || owner !== "anyone";
  return (
    <SheetMenu
      open={open}
      onOpenChange={setOpen}
      title="Filter and sort"
      description="Filter artifacts by type and owner, and choose their order."
      contentClassName="w-52"
      trigger={
        <Button variant="outline" size="settings" className="relative px-2" aria-label="Filter and sort">
          <ListFilter />
          {isFiltered ? <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-primary" /> : null}
        </Button>
      }
    >
      <RadioSection label="Layout" options={LAYOUTS} value={layout} onChange={onLayoutChange} />
      <SheetMenuSeparator />
      <RadioSection label="Type" options={TYPES} value={type} onChange={onTypeChange} />
      <SheetMenuSeparator />
      <RadioSection label="Owner" options={OWNERS} value={owner} onChange={onOwnerChange} />
      <SheetMenuSeparator />
      {isSearching ? (
        <SheetMenuLabel className="text-xs font-normal text-muted-foreground">Search results sort by relevance</SheetMenuLabel>
      ) : (
        <RadioSection label="Sort by" options={SORTS} value={sort} onChange={onSortChange} />
      )}
    </SheetMenu>
  );
}

function RadioSection<K extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<K, { label: string; icon: LucideIcon }>;
  value: K;
  onChange: (value: K) => void;
}) {
  return (
    <>
      <SheetMenuLabel className="text-xs text-muted-foreground">{label}</SheetMenuLabel>
      <SheetMenuRadioGroup value={value} onValueChange={(next) => onChange(next as K)}>
        {(Object.keys(options) as K[]).map((key) => {
          const { label, icon: Icon } = options[key];
          return (
            <SheetMenuRadioItem key={key} value={key} onSelect={(event) => event.preventDefault()}>
              <Icon className="size-4" />
              {label}
            </SheetMenuRadioItem>
          );
        })}
      </SheetMenuRadioGroup>
    </>
  );
}

function ArtifactIcon({ contentType, className }: { contentType: ArtifactSummary["contentType"]; className?: string }) {
  const Icon = contentType === "html" ? FileCode : FileText;
  return <Icon className={cn("size-4 shrink-0 text-muted-foreground", className)} aria-hidden="true" />;
}

const TYPE_NAMES = { markdown: "Markdown", html: "HTML" } as const satisfies Record<ArtifactSummary["contentType"], string>;

/** The Resources pill's type badge: the two file icons look alike at this size. */
function TypeBadge({ contentType }: { contentType: ArtifactSummary["contentType"] }) {
  return (
    <span className="shrink-0 rounded-full bg-muted px-1.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
      <span aria-hidden="true">{contentType === "html" ? "html" : "md"}</span>
      <span className="sr-only">{TYPE_NAMES[contentType]}</span>
    </span>
  );
}

function updatedLabel(updatedAt: number) {
  const ago = formatCompactRelativeTime(updatedAt);
  return ago === "now" ? "Updated just now" : `Updated ${ago} ago`;
}

type ItemProps = {
  artifact: ArtifactSummary;
  /** The folder it is in, for a search result: those come from everywhere. */
  location: string | undefined;
  /** Null for viewers, task artifacts and private ones (docs/specs/project-artifacts.md#pins). */
  pin: ArtifactPin | null;
  select: ItemSelect | null;
  /** Move and Delete are null for viewers. */
  onMove: (() => void) | null;
  onDelete: (() => void) | null;
  dragProps: DragProps;
  href: ReturnType<typeof appRoute.projectArtifact>;
};

// A row's time sits in the ... slot and gives way to it; touch screens show the ... instead.
const TIME_IN_SLOT =
  "[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-0 group-has-[[aria-expanded=true]]:opacity-0 [@media(hover:none)]:hidden";

/**
 * Pin and `...`, shown on hover; a pinned artifact keeps its pin in view (docs/specs/project-artifacts.md#artifacts-page).
 * A row passes `time`, which holds the `...` slot until then. On a card the pin is last, so at rest it sits in the corner.
 */
function ArtifactActions({
  artifact,
  link,
  pin,
  select,
  onMove,
  onDelete,
  time,
  className,
}: {
  artifact: ArtifactSummary;
  link: ItemProps["href"];
  pin: ArtifactPin | null;
  select: ItemSelect | null;
  onMove: (() => void) | null;
  onDelete: (() => void) | null;
  time?: number;
  className?: string;
}) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const PinIcon = pin?.isPinned ? PinOff : Pin;
  const isRow = time !== undefined;
  const pinButton = pin ? (
    <TooltipExt content={pin.label}>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={pin.isPinned ? `Unpin ${artifact.name} from sidebar` : `Pin ${artifact.name} to sidebar`}
        onClick={pin.toggle}
        className={cn("size-7 text-muted-foreground", !pin.isPinned && !isMenuOpen && HOVER_ONLY)}
      >
        <Pin className={cn(pin.isPinned && "fill-current")} />
      </Button>
    </TooltipExt>
  ) : null;
  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      {isRow ? pinButton : null}
      <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
        <span className="grid items-center justify-items-end">
          {isRow ? (
            <span className={cn("pointer-events-none text-xs text-muted-foreground [grid-area:1/1]", TIME_IN_SLOT)}>
              {formatCompactRelativeTime(time)}
            </span>
          ) : null}
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Actions for ${artifact.name}`}
              className={cn("size-7 text-muted-foreground [grid-area:1/1]", !isMenuOpen && HOVER_ONLY)}
            >
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
        </span>
        <DropdownMenuContent align="end" className="w-48">
          <SelectMenuItem select={select} />
          {pin ? (
            <DropdownMenuItem onSelect={pin.toggle}>
              <PinIcon /> {pin.label}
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
          <DropdownMenuItem onSelect={() => void copyId(artifact._id, "Artifact")}>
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
      {isRow ? null : pinButton}
    </div>
  );
}

/** A card, clickable anywhere: name, "Updated …", and the preview fading out. */
function ArtifactCard({ artifact, location, pin, select, onMove, onDelete, dragProps, href }: ItemProps) {
  return (
    <div {...dragProps} data-item-id={artifact._id} className="group relative">
      <AppLink
        href={href}
        {...selectLinkProps(select)}
        // The explicit label overrides the badge's text, so it carries the type itself.
        aria-label={[artifact.name, TYPE_NAMES[artifact.contentType], artifact.visibility === "private" && "private", location !== undefined && `in ${location}`].filter(Boolean).join(", ")}
        className={cn(
          "flex h-44 flex-col rounded-xl border edge-quiet bg-card p-3.5 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          select?.isSelected && SELECTED_ITEM.grid
        )}
      >
        <span className="flex items-center gap-1.5">
          <ArtifactIcon contentType={artifact.contentType} className={iconUnderCheckbox(select) || undefined} />
          <TypeBadge contentType={artifact.contentType} />
          <PrivateLock visibility={artifact.visibility} />
        </span>
        <span title={artifact.name} className="mt-2.5 line-clamp-2 text-sm font-medium wrap-anywhere">
          {artifact.name}
        </span>
        <ItemLocation name={location} color={artifact.folderColor} className="mt-0.5" />
        <span className="mt-0.5 text-xs text-muted-foreground">{updatedLabel(artifact.updatedAt)}</span>
        {artifact.preview ? (
          <p className="mt-2.5 min-h-0 flex-1 overflow-hidden text-xs whitespace-pre-line text-muted-foreground mask-b-from-60%">{artifact.preview}</p>
        ) : null}
      </AppLink>
      <ItemCheckbox select={select} label={artifact.name} className="top-[15px] left-[15px]" />
      <ArtifactActions artifact={artifact} link={href} pin={pin} select={select} onMove={onMove} onDelete={onDelete} className="absolute top-2 right-2" />
    </div>
  );
}

function ArtifactRow({ artifact, location, pin, select, onMove, onDelete, dragProps, href }: ItemProps) {
  return (
    <div
      {...dragProps}
      data-item-id={artifact._id}
      className={cn("group relative transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50", select?.isSelected && SELECTED_ITEM.list)}
    >
      {/* The right padding keeps the name clear of the actions and time. */}
      <AppLink
        href={href}
        {...selectLinkProps(select)}
        className="flex items-center gap-3 py-3 pr-20 pl-4"
      >
        <ArtifactIcon contentType={artifact.contentType} className={iconUnderCheckbox(select) || undefined} />
        {/* On phones the folder goes under the name, which needs the width. */}
        <span className="flex min-w-0 flex-1 flex-col gap-x-2 sm:flex-row sm:items-center">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium">{artifact.name}</span>
            <TypeBadge contentType={artifact.contentType} />
            <PrivateLock visibility={artifact.visibility} />
          </span>
          <ItemLocation name={location} color={artifact.folderColor} className="sm:max-w-48 sm:shrink-0" />
        </span>
      </AppLink>
      <ItemCheckbox select={select} label={artifact.name} className="top-1/2 left-4 -translate-y-1/2" />
      <ArtifactActions artifact={artifact} link={href} pin={pin} select={select} onMove={onMove} onDelete={onDelete} time={artifact.updatedAt} className="absolute top-1/2 right-3 -translate-y-1/2" />
    </div>
  );
}

/** A row of folder cards at their loaded size. */
function FoldersSkeleton({ count }: { count: number }) {
  return (
    <div className={cn("mb-4", FOLDER_GRID)} aria-label="Loading folders">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="flex items-center gap-2 rounded-xl border edge-quiet bg-card px-3.5 py-3">
          <Skeleton className="size-4 rounded-sm" />
          <Skeleton className="h-5 w-20 rounded-sm" />
        </div>
      ))}
    </div>
  );
}

/** Cards or rows at their loaded size (hard rule 18). */
function ArtifactsSkeleton({ layout, count, className }: { layout: Layout; count?: number; className?: string }) {
  if (layout === "list") {
    return (
      <div className={cn("divide-y rounded-lg border edge-quiet", className)} aria-label="Loading artifacts">
        {Array.from({ length: count ?? 8 }, (_, index) => (
          <div key={index} className="flex items-center gap-3 px-4 py-3">
            <Skeleton className="size-4 rounded-sm" />
            <Skeleton className="h-4 w-56 max-w-full rounded-sm" />
            <Skeleton className="ml-auto h-3 w-8 rounded-sm" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className={cn(CARD_GRID, className)} aria-label="Loading artifacts">
      {Array.from({ length: count ?? 12 }, (_, index) => (
        <div key={index} className="flex h-44 flex-col rounded-xl border edge-quiet bg-card p-3.5">
          <Skeleton className="size-4 rounded-sm" />
          <Skeleton className="mt-2.5 h-4 w-3/4 rounded-sm" />
          <Skeleton className="mt-1.5 h-3 w-1/2 rounded-sm" />
          <Skeleton className="mt-3.5 h-3 w-full rounded-sm" />
          <Skeleton className="mt-1.5 h-3 w-5/6 rounded-sm" />
        </div>
      ))}
    </div>
  );
}
