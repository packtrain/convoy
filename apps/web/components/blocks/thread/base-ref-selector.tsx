"use client";

import { isWorktreeParent } from "@/convex/lib/contracts/validators";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { Check, ChevronDown, Cloud, FolderGit2, GitBranch, Laptop, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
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
import { MiddleTruncate } from "@/components/ui/middle-truncate";
import { Switch } from "@/components/ui/switch";
import { CreateWorktreeBranchDialog } from "./create-worktree-branch-dialog";
import {
  ModelSelectorDropdown,
  ModelSelectorDropdownContent,
  ModelSelectorDropdownEmpty,
  ModelSelectorDropdownGroup,
  ModelSelectorDropdownInput,
  ModelSelectorDropdownItem,
  ModelSelectorDropdownList,
  ModelSelectorDropdownName,
  ModelSelectorDropdownSeparator,
  ModelSelectorDropdownTrigger,
} from "@/components/ai-elements/model-selector-dropdown";
import { cn } from "@/lib/utils";
import { useShowUnfinishedItems } from "@/lib/dev-mode/use-dev-mode";
import {
  loadPersistedRefs,
  loadStartFromOrigin,
  parseScannedRefs,
  persistRefs,
  persistStartFromOrigin,
  type ScannedRef,
} from "@/lib/threads/base-ref-storage";
import { isBaseRefGone, type BaseRefPathEntry, type BaseRefSelection } from "@/lib/threads/base-ref-selection";
import { getErrorMessage } from "@/lib/errors";

export interface WorkspaceSelectorsProps {
  profileId: string;
  pathId: string;
  paths: BaseRefPathEntry[];
  isProfileOnline: boolean;
  value: BaseRefSelection | undefined;
  onChange: (value: BaseRefSelection | undefined) => void;
  disabled?: boolean;
  /** A team Space: every thread starts in a new worktree from origin, so there is no "Work locally" (cli-team-environments.md). */
  worktreeOnly?: boolean;
}

/**
 * Stale-while-revalidate branch scan for a profile+path: a background rescan
 * fires on mount/path change and again whenever `open` turns true (deduped
 * server-side); the last completed scan keeps rendering (and persists to
 * localStorage) while a refresh runs.
 */
function useBaseRefScan({
  profileId,
  pathId,
  path,
  enabled,
  open,
}: {
  profileId: string;
  pathId: string;
  /** Where the path is now: Desktop can find a moved folder again, and the ID stays. */
  path: string | undefined;
  /** Profile online, git parent path resolved, selector not disabled. */
  enabled: boolean;
  /** Any dropdown reading the scan is open — refresh on each open. */
  open: boolean;
}) {
  const [rescanOpId, setRescanOpId] = useState<Id<"cliWorktreeOps"> | null>(null);
  const [cachedRefs, setCachedRefs] = useState<{
    pathId: string;
    refs: ScannedRef[];
  } | null>(() => {
    const persisted = loadPersistedRefs(profileId, pathId);
    return persisted ? { pathId, refs: persisted } : null;
  });

  const enqueueOp = useMutation(api.cli.worktreeOps.enqueue);
  const rescanOp = useQuery(api.cli.worktreeOps.get, rescanOpId ? { opId: rescanOpId } : "skip");

  // Rehydrate the persisted scan when the selected path changes.
  useEffect(() => {
    setCachedRefs((current) => {
      if (current?.pathId === pathId) {
        return current;
      }
      const persisted = loadPersistedRefs(profileId, pathId);
      return persisted ? { pathId, refs: persisted } : null;
    });
  }, [profileId, pathId]);

  // Preload refs in the background on mount/path change, and refresh on each
  // open (deduped server-side against an already-pending rescan).
  const preloadedPathRef = useRef<string | undefined>(undefined);
  const pathKey = `${pathId} ${path}`;
  useEffect(() => {
    if (!enabled) {
      return;
    }
    if (!open && preloadedPathRef.current === pathKey) {
      return;
    }
    preloadedPathRef.current = pathKey;

    let cancelled = false;
    let answered = false;
    enqueueOp({
      profileId: profileId as Id<"cliProfiles">,
      kind: "rescan",
      pathId,
    })
      .then((opId) => {
        if (!cancelled) {
          answered = true;
          setRescanOpId(opId);
        }
      })
      .catch(() => {
        // Refs are a progressive enhancement; the selector still works
        // with the local checkout + synced worktrees.
      });
    return () => {
      cancelled = true;
      // Nobody got this scan, so the next run of the effect asks again.
      if (!answered) preloadedPathRef.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, enabled, pathKey, profileId]);

  useEffect(() => {
    if (rescanOp?.status === "done" && (rescanOp.pathId !== pathId || rescanOp.path === path)) {
      const refs = parseScannedRefs(rescanOp.resultJson);
      setCachedRefs({ pathId: rescanOp.pathId, refs });
      persistRefs(rescanOp.profileId, rescanOp.pathId, refs);
    }
  }, [rescanOp, pathId, path]);

  const refs = useMemo(() => (cachedRefs?.pathId === pathId ? cachedRefs.refs : []), [cachedRefs, pathId]);
  // Only surface loading before the first scan; refreshes happen silently.
  const refsLoading = enabled && rescanOpId !== null && rescanOp?.status === "pending" && refs.length === 0;
  const currentBranch = refs.find((ref) => ref.isCurrent)?.name;

  // Only a scan this composer asked for: a saved list may miss a branch that exists.
  const finishedScan = useMemo(
    () => (enabled && rescanOp?.status === "done" && rescanOp.profileId === profileId && rescanOp.pathId === pathId && rescanOp.path === path ? parseScannedRefs(rescanOp.resultJson) : null),
    [enabled, rescanOp, profileId, pathId, path]
  );

  return { refs, refsLoading, currentBranch, finishedScan };
}

/** Two-step-confirm worktree removal rows. */
function useWorktreeRemoval({
  profileId,
  value,
  onChange,
}: {
  profileId: string;
  value: BaseRefSelection | undefined;
  onChange: (value: BaseRefSelection | undefined) => void;
}) {
  const [removeOpId, setRemoveOpId] = useState<Id<"cliWorktreeOps"> | null>(null);
  const [confirmRemovePathId, setConfirmRemovePathId] = useState<string | null>(null);

  const enqueueOp = useMutation(api.cli.worktreeOps.enqueue);
  const removeOp = useQuery(api.cli.worktreeOps.get, removeOpId ? { opId: removeOpId } : "skip");

  // Surface the outcome of a requested worktree removal (once per op; the
  // op id stays set — finished op rows are ephemeral and TTL-pruned).
  const toastedRemoveOpIdRef = useRef<Id<"cliWorktreeOps"> | null>(null);
  useEffect(() => {
    if (!removeOp || removeOp.status === "pending" || toastedRemoveOpIdRef.current === removeOp._id) {
      return;
    }
    toastedRemoveOpIdRef.current = removeOp._id;
    if (removeOp.status === "failed") {
      toast.error(removeOp.error ?? "Failed to remove worktree");
    } else {
      toast.success("Worktree removed");
    }
  }, [removeOp]);

  const handleRemoveClick = useCallback(
    (worktreePathId: string) => {
      if (confirmRemovePathId !== worktreePathId) {
        setConfirmRemovePathId(worktreePathId);
        return;
      }
      setConfirmRemovePathId(null);
      enqueueOp({
        profileId: profileId as Id<"cliProfiles">,
        kind: "remove",
        pathId: worktreePathId,
      })
        .then((opId) => {
          setRemoveOpId(opId);
          if (value?.type === "worktree" && value.pathId === worktreePathId) {
            onChange(undefined);
          }
        })
        .catch((error) => {
          toast.error(getErrorMessage(error, "Failed to remove worktree"));
        });
    },
    [confirmRemovePathId, enqueueOp, onChange, profileId, value]
  );

  return { confirmRemovePathId, setConfirmRemovePathId, handleRemoveClick };
}

function RefBadge({ children }: { children: React.ReactNode }) {
  return <span className="shrink-0 rounded-sm bg-muted px-1 py-0 text-[10px] text-muted-foreground">{children}</span>;
}

/**
 * Right-aligned row suffix (badges/actions + selection check). The
 * `command-shortcut` slot suppresses CommandItem's built-in always-reserved
 * check icon, so unselected rows have no ghost trailing space.
 */
function RowEnd({ checked, children }: { checked: boolean; children?: React.ReactNode }) {
  return (
    <span data-slot="command-shortcut" className="ml-auto flex shrink-0 items-center gap-1.5">
      {children}
      {checked && <Check className="size-3.5" />}
    </span>
  );
}

function WorktreeRemoveButton({
  worktree,
  confirming,
  onRemove,
}: {
  worktree: BaseRefPathEntry;
  confirming: boolean;
  onRemove: (worktreePathId: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Remove worktree ${worktree.branch ?? worktree.label}`}
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-sm px-1 text-muted-foreground hover:text-destructive cursor-pointer",
        confirming && "text-destructive"
      )}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onRemove(worktree.id);
      }}
    >
      {confirming ? <span className="text-[10px] font-medium">Confirm?</span> : <Trash2 className="size-3" />}
    </button>
  );
}

type BranchSelection = Extract<BaseRefSelection, { type: "branch" }>;

/** Asks before a new worktree copies local commits that aren't on origin (OS-2992). */
function UnpushedBaseDialog({
  pending,
  onResolve,
}: {
  pending: { selection: BranchSelection; ref: ScannedRef } | null;
  onResolve: (selection: BranchSelection | null) => void;
}) {
  const name = pending?.ref.name ?? "";
  const ahead = pending?.ref.ahead ?? 0;
  return (
    <AlertDialog open={pending !== null} onOpenChange={(open) => !open && onResolve(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Unpushed commits on {name}</AlertDialogTitle>
          <AlertDialogDescription>
            {name} has {ahead} {ahead === 1 ? "commit" : "commits"} that aren&apos;t on origin/{name}. They will be part of this
            branch and its pull request.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="outline" onClick={() => pending && onResolve(pending.selection)}>
            Keep local base
          </AlertDialogAction>
          <AlertDialogAction onClick={() => pending && onResolve({ ...pending.selection, startFromOrigin: true })}>
            Start from origin
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Says that the composer went back to the default branch, and why. Spec: docs/specs/cli-worktrees.md#a-deleted-base-branch */
export function DeletedBaseNotice({ profileId, pathId, value }: Pick<WorkspaceSelectorsProps, "profileId" | "pathId" | "value">) {
  if (value?.type !== "branch" || !value.deletedBase) return null;
  // The fallback asks nothing, so unpushed commits it would copy are named here (OS-2992).
  const ahead = value.startFromOrigin ? 0 : (loadPersistedRefs(profileId, pathId)?.find((ref) => ref.isDefault)?.ahead ?? 0);
  return (
    <div role="status" className="mb-2 flex items-start gap-2 rounded-lg border border-warning/40 bg-warning-soft px-3 py-2 text-sm text-warning-foreground">
      <GitBranch aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {value.deletedBase} was deleted. Starting from the default branch
        {ahead > 0 && `, with its ${ahead} unpushed ${ahead === 1 ? "commit" : "commits"}`}.
      </span>
    </div>
  );
}

/** A worktree row's cmdk value; the menu's `defaultHighlight` must match it. */
const worktreeRowValue = (worktree: BaseRefPathEntry) => `worktree ${worktree.branch ?? worktree.label} ${worktree.path}`;

/**
 * Split environment + branch selectors for the composer top bar (OS-1218): "Start in"
 * picks where the thread runs (local checkout, existing worktree, new worktree; Cloud is
 * a disabled preview) and the branch control shows — or, for a new worktree, picks — the
 * git ref. Both are views over the same `BaseRefSelection`.
 */
export function WorkspaceSelectors({
  profileId,
  pathId,
  paths,
  isProfileOnline,
  value: selected,
  onChange,
  disabled = false,
  worktreeOnly = false,
}: WorkspaceSelectorsProps) {
  // The submit turns "Work locally" into a new worktree from origin, so the selector shows that.
  const value = useMemo((): BaseRefSelection | undefined => worktreeOnly && (!selected || selected.type === "current")
    ? { type: "branch", baseRef: undefined, startFromOrigin: true, branch: undefined } : selected, [selected, worktreeOnly]);
  const [envOpen, setEnvOpen] = useState(false);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchDialogOpen, setBranchDialogOpen] = useState(false);
  const showUnfinishedItems = useShowUnfinishedItems();

  const parentEntry = paths.find((path) => path.id === pathId && isWorktreeParent(paths, path));
  const worktrees = useMemo(() => paths.filter((path) => path.kind === "worktree" && path.parentPathId === pathId), [paths, pathId]);

  const { refs: scannedRefs, refsLoading, currentBranch, finishedScan } = useBaseRefScan({
    profileId,
    pathId,
    path: parentEntry?.path,
    enabled: isProfileOnline && Boolean(parentEntry) && !disabled,
    open: envOpen || branchOpen,
  });
  // A Space fetches its base from GitHub, so a branch only this machine has can't be one.
  const refs = useMemo(() => worktreeOnly ? scannedRefs.filter((ref) => ref.remoteOnly || ref.onOrigin) : scannedRefs, [scannedRefs, worktreeOnly]);
  const { confirmRemovePathId, setConfirmRemovePathId, handleRemoveClick } = useWorktreeRemoval({ profileId, value, onChange });

  const branchSelection = value?.type === "branch" ? value : undefined;
  const startFromOrigin = worktreeOnly || (branchSelection?.startFromOrigin ?? false);
  const baseIsGone = !!finishedScan && !!branchSelection && isBaseRefGone(finishedScan, branchSelection, worktreeOnly);
  useEffect(() => {
    if (baseIsGone && branchSelection) onChange({ ...branchSelection, baseRef: undefined, deletedBase: branchSelection.baseRef });
  }, [baseIsGone, branchSelection, onChange]);
  const [pendingUnpushed, setPendingUnpushed] = useState<{ selection: BranchSelection; ref: ScannedRef } | null>(null);

  // Every new-worktree change goes through here: it remembers the toggle and
  // asks first when a local base has unpushed commits (cli-worktrees.md).
  const applyBranch = useCallback(
    (selection: BranchSelection) => {
      if (!worktreeOnly) persistStartFromOrigin(selection.startFromOrigin);
      onChange(selection);
    },
    [onChange, worktreeOnly]
  );
  const chooseBranch = useCallback(
    (chosen: BranchSelection) => {
      // A Space always starts from origin, so the personal preference and the unpushed-commits question don't apply.
      const selection = worktreeOnly ? { ...chosen, startFromOrigin: true } : chosen;
      const ref = refs.find((candidate) => (selection.baseRef ? candidate.name === selection.baseRef : candidate.isDefault));
      if (!selection.startFromOrigin && ref?.ahead) {
        setBranchOpen(false);
        setPendingUnpushed({ selection, ref });
        return;
      }
      applyBranch(selection);
    },
    [applyBranch, refs, worktreeOnly]
  );

  const handleDialogCreate = useCallback(
    (branch: string) => {
      onChange({
        type: "branch",
        baseRef: branchSelection?.baseRef,
        startFromOrigin,
        branch,
      });
    },
    [branchSelection?.baseRef, onChange, startFromOrigin]
  );

  // Only meaningful for git repository paths.
  if (!parentEntry?.gitRemoteUrl) {
    return null;
  }

  const selectedWorktree = value?.type === "worktree" ? worktrees.find((wt) => wt.id === value.pathId) : undefined;
  const environment: "local" | "worktree" | "new-worktree" = branchSelection ? "new-worktree" : selectedWorktree ? "worktree" : "local";
  const environmentLabel = environment === "local" ? "Work locally" : environment === "worktree" ? "Worktree" : "New worktree";
  const EnvironmentIcon = environment === "local" ? Laptop : environment === "worktree" ? FolderGit2 : Plus;

  // The read-only branch label for non-editable environments; the editable
  // new-worktree label falls back to the repo's default branch.
  const branchLabel =
    environment === "new-worktree"
      ? (branchSelection?.branch?.trim() ?? "").length > 0
        ? (branchSelection?.branch as string)
        : branchSelection?.baseRef
          ? `From ${branchSelection.baseRef}`
          : "Default branch"
      : environment === "worktree"
        ? (selectedWorktree?.branch ?? selectedWorktree?.label ?? null)
        : (currentBranch ?? null);

  const triggerClassName = cn("min-w-0 shrink gap-1.5", !disabled && "cursor-pointer", disabled && "cursor-default text-muted-foreground/80");

  return (
    <>
      <ModelSelectorDropdown
        modal={false}
        open={envOpen}
        onOpenChange={(nextOpen) => {
          if (disabled) return;
          setEnvOpen(nextOpen);
          if (!nextOpen) {
            setConfirmRemovePathId(null);
          }
        }}
      >
        <ModelSelectorDropdownTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              triggerClassName,
              // A new worktree must be noticed before sending.
              environment === "new-worktree" && "text-info hover:text-info"
            )}
            aria-disabled={disabled}
            aria-label={`Worktree: ${environmentLabel}`}
            title={`Worktree: ${environmentLabel}`}
          >
            <EnvironmentIcon className={cn("size-3.5 shrink-0", environment !== "new-worktree" && "opacity-70")} />
            {/* Icon-only in a narrow composer bar; the title/aria-label carry the value. */}
            <span className="hidden min-w-0 truncate @2xl/composer-bar:inline">{environmentLabel}</span>
            <ChevronDown className="hidden size-3 opacity-50 @2xl/composer-bar:block" />
          </Button>
        </ModelSelectorDropdownTrigger>
        <ModelSelectorDropdownContent
          className="[&_[data-slot=command]]:p-0"
          sheetTitle="Start in"
          defaultHighlight={selectedWorktree ? worktreeRowValue(selectedWorktree) : environment === "new-worktree" ? "new worktree" : "work locally"}
        >
          <ModelSelectorDropdownList>
            <ModelSelectorDropdownGroup heading="Start in">
              {!worktreeOnly && <ModelSelectorDropdownItem
                value="work locally"
                onSelect={() => {
                  onChange(undefined);
                  setEnvOpen(false);
                }}
                data-checked={environment === "local" ? true : undefined}
              >
                <Laptop className="size-3.5 shrink-0 opacity-70" />
                <ModelSelectorDropdownName>Work locally</ModelSelectorDropdownName>
                <RowEnd checked={environment === "local"}>{currentBranch && <RefBadge>{currentBranch}</RefBadge>}</RowEnd>
              </ModelSelectorDropdownItem>}
              <ModelSelectorDropdownItem
                value="new worktree"
                onSelect={() => {
                  // Bare selection = new worktree from the repo's default
                  // branch (OS-1094); the branch selector refines the base.
                  chooseBranch({ type: "branch", baseRef: undefined, startFromOrigin: loadStartFromOrigin(), branch: undefined });
                  setEnvOpen(false);
                }}
                data-checked={environment === "new-worktree" ? true : undefined}
              >
                <Plus className="size-3.5 shrink-0 opacity-70" />
                <ModelSelectorDropdownName>New worktree</ModelSelectorDropdownName>
                <RowEnd checked={environment === "new-worktree"} />
              </ModelSelectorDropdownItem>
              {worktrees.map((worktree) => (
                <ModelSelectorDropdownItem
                  key={worktree.id}
                  value={worktreeRowValue(worktree)}
                  onSelect={() => {
                    onChange({ type: "worktree", pathId: worktree.id });
                    setEnvOpen(false);
                  }}
                  data-checked={selectedWorktree?.id === worktree.id ? true : undefined}
                >
                  <FolderGit2 className="size-3.5 shrink-0 opacity-70" />
                  <ModelSelectorDropdownName>{worktree.branch ?? worktree.label}</ModelSelectorDropdownName>
                  <RowEnd checked={selectedWorktree?.id === worktree.id}>
                    <WorktreeRemoveButton
                      worktree={worktree}
                      confirming={confirmRemovePathId === worktree.id}
                      onRemove={handleRemoveClick}
                    />
                  </RowEnd>
                </ModelSelectorDropdownItem>
              ))}
            </ModelSelectorDropdownGroup>
            {showUnfinishedItems && (
              <>
                <ModelSelectorDropdownSeparator />
                <ModelSelectorDropdownGroup>
                  {/* ponytail: disabled preview — becomes a real environment when the cloud runtime lands. */}
                  <ModelSelectorDropdownItem value="cloud" disabled>
                    <Cloud className="size-3.5 shrink-0 opacity-70" />
                    <ModelSelectorDropdownName>Cloud</ModelSelectorDropdownName>
                    <RowEnd checked={false}>
                      <RefBadge>Soon</RefBadge>
                    </RowEnd>
                  </ModelSelectorDropdownItem>
                </ModelSelectorDropdownGroup>
              </>
            )}
          </ModelSelectorDropdownList>
          {!isProfileOnline && (
            <div className="border-t border-border px-2 pb-1.5 pt-2 text-xs text-muted-foreground">
              CLI offline. Worktree creation is unavailable.
            </div>
          )}
        </ModelSelectorDropdownContent>
      </ModelSelectorDropdown>
      {environment === "new-worktree" ? (
        <ModelSelectorDropdown modal={false} open={branchOpen} onOpenChange={(nextOpen) => !disabled && setBranchOpen(nextOpen)}>
          <ModelSelectorDropdownTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className={triggerClassName}
              aria-disabled={disabled}
              aria-label={`Base branch: ${branchLabel}`}
              title={`Base branch: ${branchLabel}`}
            >
              <GitBranch className="size-3.5 shrink-0 opacity-70" />
              <MiddleTruncate text={branchLabel ?? ""} />
              <ChevronDown className="size-3 opacity-50" />
            </Button>
          </ModelSelectorDropdownTrigger>
          <ModelSelectorDropdownContent
            className="[&_[data-slot=command]]:p-0"
            sheetTitle="Base branch"
            defaultHighlight={branchSelection?.baseRef ? `base ${branchSelection.baseRef}` : undefined}
          >
            <p className="px-3 pt-2 pb-0.5 text-[10px] text-muted-foreground">Base branch</p>
            <ModelSelectorDropdownInput placeholder="Search branches..." />
            <ModelSelectorDropdownList>
              <ModelSelectorDropdownEmpty>{refsLoading ? "Loading branches…" : "No branches found."}</ModelSelectorDropdownEmpty>
              <ModelSelectorDropdownGroup>
                {refs.map((ref) => (
                  <ModelSelectorDropdownItem
                    key={ref.name}
                    value={`base ${ref.name}`}
                    onSelect={() => {
                      setBranchOpen(false);
                      chooseBranch({ type: "branch", baseRef: ref.name, startFromOrigin, branch: branchSelection?.branch });
                    }}
                    data-checked={branchSelection?.baseRef === ref.name ? true : undefined}
                  >
                    <ModelSelectorDropdownName>{ref.name}</ModelSelectorDropdownName>
                    <RowEnd checked={branchSelection?.baseRef === ref.name}>
                      {ref.isCurrent && <RefBadge>current</RefBadge>}
                      {ref.remoteOnly && <RefBadge>origin</RefBadge>}
                    </RowEnd>
                  </ModelSelectorDropdownItem>
                ))}
              </ModelSelectorDropdownGroup>
            </ModelSelectorDropdownList>
            <div className="border-t border-border px-2 py-1.5 pt-2.5 text-xs text-muted-foreground">
              {!isProfileOnline && <p className="pb-1">CLI offline. Branch list is unavailable.</p>}
              {worktreeOnly ? <p>Starts from origin.</p> : <label className="flex items-center justify-between gap-2 cursor-pointer">
                <span>Start from origin</span>
                <Switch
                  checked={startFromOrigin}
                  onCheckedChange={(checked) =>
                    chooseBranch({
                      type: "branch",
                      baseRef: branchSelection?.baseRef,
                      startFromOrigin: checked,
                      branch: branchSelection?.branch,
                    })
                  }
                />
              </label>}
            </div>
            <div className="p-1">
              <button
                type="button"
                className="flex w-full items-center gap-1.5 rounded-sm px-1.5 py-1.5 text-xs hover:bg-muted cursor-pointer"
                onClick={() => {
                  setBranchOpen(false);
                  setBranchDialogOpen(true);
                }}
              >
                <Plus className="size-3.5 text-muted-foreground" />
                Create new branch…
              </button>
            </div>
          </ModelSelectorDropdownContent>
        </ModelSelectorDropdown>
      ) : branchLabel ? (
        <div
          className="flex h-7 min-w-0 max-w-44 shrink items-center gap-1.5 rounded-[min(var(--radius-md),12px)] px-2 text-[0.8rem] leading-4 text-muted-foreground"
          title={environment === "worktree" ? `Worktree branch: ${branchLabel}` : `Branch checked out locally: ${branchLabel}`}
        >
          <GitBranch className="size-3.5 shrink-0 opacity-70" />
          <MiddleTruncate text={branchLabel} />
        </div>
      ) : null}
      <UnpushedBaseDialog
        pending={pendingUnpushed}
        onResolve={(selection) => {
          setPendingUnpushed(null);
          if (selection) applyBranch(selection);
        }}
      />
      <CreateWorktreeBranchDialog
        key={String(branchDialogOpen)}
        open={branchDialogOpen}
        onOpenChange={setBranchDialogOpen}
        onCreate={handleDialogCreate}
      />
    </>
  );
}
