"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Trash2, TriangleAlert } from "lucide-react";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Empty } from "@/components/custom/empty-state";
import { showConvexErrorToast } from "@/lib/errors";
import { formatFileSize } from "@/lib/tasks/files";
import { WORKTREE_SAVED_CHANGES_MAX_BYTES } from "@/convex/cli/lib/constants";
import { cn } from "@/lib/utils";

type Space = FunctionReturnType<typeof api.cli.environments.listSpaces>[number];

/** The live environment row whose Spaces to show; with `projectId`, only that project's (Project settings). */
type SpacesTarget = { environment: { _id: Id<"environments">; name: string; isOnline: boolean }; projectId?: Id<"projects"> };

function stateLabel(space: Space, machineOnline: boolean) {
  if (space.state === "pending") return machineOnline ? "Setting up" : "Waiting for the machine";
  if (space.state === "failed") return "Setup failed";
  if (space.isOnline) return "Online";
  return space.lastConnectedAt ? `Last connected ${formatDistanceToNow(space.lastConnectedAt, { addSuffix: true })}` : "Offline";
}

const spaceKey = (space: Space) => `${space.userId}:${space.projectId}`;

/** The dialog holds which row is confirming, so Escape backs out of the confirmation instead of closing it. */
type ConfirmState = { confirming: boolean; refocus: boolean; onConfirm: () => void; onCancel: () => void };

function SpaceRow({ space, showProject, target, confirm }: { space: Space; showProject: boolean; target: SpacesTarget; confirm: ConfirmState }) {
  const removeSpace = useMutation(api.cli.environments.removeSpace);
  const { confirming, refocus } = confirm;
  const [removing, setRemoving] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (refocus) removeButton.current?.focus();
  }, [refocus]);
  // The email tells same-named members apart, on the row and at the confirm; without one, the end of the id does.
  const name = space.userName?.trim() || undefined;
  const email = space.userEmail?.trim() || undefined;
  const id = space.userId.slice(-6);
  const who = email ?? (name ? `${name} (${id})` : `Former member ${id}`);
  const member = space.isProjectAccount ? "Project automations" : name && email ? name : who;
  // Names can repeat across projects; aliases can't, and a gone project's id ends differently.
  const project = `${space.projectName} (${space.projectAlias ?? space.projectId.slice(-6)})`;
  const identity = [!space.isProjectAccount && name && email, showProject && project].filter(Boolean).join(" · ");
  const owner = space.isProjectAccount ? "the project's automation workspace" : `${who}'s workspace`;
  const label = `${owner}${showProject ? ` in ${project}` : ""}`;
  const status = stateLabel(space, target.environment.isOnline);
  const skipped = space.oversizedWorktrees;
  const remove = async () => {
    setRemoving(true);
    try {
      await removeSpace({ environmentId: target.environment._id, projectId: space.projectId, userId: space.userId });
      toast.success(`${space.isProjectAccount ? "The project's automation workspace" : `${member}'s workspace`} removed`);
    } catch (error) {
      showConvexErrorToast(error, "Failed to remove the workspace");
      setRemoving(false);
    }
  };
  return (
    <div role="group" aria-label={label} className="min-w-0 px-3 py-2.5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <div className="min-w-0">
          <p className={cn("text-sm font-medium", confirming ? "[overflow-wrap:anywhere]" : "truncate")} title={member}>{member}</p>
          {identity && <p className={cn("text-xs text-muted-foreground", confirming ? "[overflow-wrap:anywhere]" : "truncate")} title={identity}>{identity}</p>}
        </div>
        <div className="col-span-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground sm:col-span-1 sm:justify-end">
          {skipped && (
            <Popover>
              <PopoverTrigger className="inline-flex items-center gap-1 text-warning hover:underline" aria-label={`Worktree cleanup for ${label}: ${skipped.count} skipped`}>
                <TriangleAlert className="size-3.5" aria-hidden />{skipped.count} skipped
              </PopoverTrigger>
              <PopoverContent aria-label="Skipped worktrees" className="p-3 text-xs">
                <p className="font-medium">{skipped.count} {skipped.count === 1 ? "worktree skipped" : "worktrees skipped"} during cleanup</p>
                <p>Uncommitted changes total {formatFileSize(skipped.bytes)}. Convoy saves up to {formatFileSize(WORKTREE_SAVED_CHANGES_MAX_BYTES)} per worktree. Commit the changes to allow cleanup.</p>
              </PopoverContent>
            </Popover>
          )}
          {space.state === "failed" && space.error ? (
            <Popover>
              <PopoverTrigger className="text-destructive underline underline-offset-2">{status}</PopoverTrigger>
              <PopoverContent aria-label="Setup error" className="max-h-48 overflow-y-auto p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{space.error}</PopoverContent>
            </Popover>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <span className={cn("size-2 shrink-0 rounded-full", space.isOnline ? "bg-success" : space.state === "failed" ? "bg-destructive" : "bg-muted-foreground/40")} aria-hidden />
              {status}
            </span>
          )}
        </div>
        <TooltipExt content="Remove workspace">
          <Button ref={removeButton} variant="ghost" size="icon-sm" className="col-start-2 row-start-1 cursor-pointer text-muted-foreground sm:col-start-3" aria-label="Remove workspace" disabled={confirming} onClick={confirm.onConfirm}>
            <Trash2 aria-hidden />
          </Button>
        </TooltipExt>
      </div>
      {confirming && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 border-t border-border pt-2">
          <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
            {space.isProjectAccount
              ? "Removing this workspace stops its runs and skips automations until you set it up again."
              : space.state === "pending"
                ? "Removing this workspace cancels setup and leaves any files on the machine."
                : "Removing this workspace stops its runs but leaves its files on the machine."}
          </p>
          <span className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" size="sm" className="cursor-pointer" autoFocus disabled={removing} onClick={confirm.onCancel}>Cancel</Button>
            <TooltipExt content="Confirm removal">
              <Button variant="destructive" size="icon-sm" className="cursor-pointer" aria-label={`Confirm removing ${label}`} disabled={removing} onClick={() => void remove()}>
                <Trash2 aria-hidden />
              </Button>
            </TooltipExt>
          </span>
        </div>
      )}
    </div>
  );
}

function SpacesLoading() {
  return (
    <div className="divide-y rounded-lg border" aria-label="Loading workspaces">
      {[0, 1].map((value) => (
        <div key={value} className="flex items-center gap-3 px-3 py-2.5">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-32 max-w-full" />
            <Skeleton className="h-3 w-48 max-w-full" />
          </div>
          <Skeleton className="h-3 w-20" />
          <Skeleton className="size-7 shrink-0 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/**
 * Members' Spaces on a team environment, with their setup state, and Remove. Shows no files, paths or threads.
 * Spec: docs/specs/cli-team-environments.md#inspecting-and-removing-spaces
 */
export function SpacesDialog({ onClose, returnFocus, ...target }: SpacesTarget & {
  onClose: () => void;
  /** Where focus goes on close, when the dialog opened from a menu item that is gone by then. */
  returnFocus?: () => HTMLElement | null | undefined;
}) {
  const spaces = useQuery(api.cli.environments.listSpaces, { environmentId: target.environment._id, projectId: target.projectId });
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [refocusKey, setRefocusKey] = useState<string | null>(null);
  // A confirmation lasts only while its row is listed, so a removed row's never carries over to its replacement.
  const [listed, setListed] = useState(spaces);
  if (listed !== spaces) {
    setListed(spaces);
    if (spaces && !spaces.some((space) => spaceKey(space) === confirmingKey)) setConfirmingKey(null);
  }
  const open = (key: string) => {
    setRefocusKey(null);
    setConfirmingKey(key);
  };
  const cancel = () => {
    setRefocusKey(confirmingKey);
    setConfirmingKey(null);
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      {/* Fits the viewport, clear of the mobile nav: the list scrolls between the header and Done. */}
      <DialogContent
        aria-describedby={undefined}
        className="sm:max-w-2xl max-h-[calc(100dvh-2*var(--mobile-nav-clearance))] grid-rows-[auto_minmax(0,1fr)_auto] md:max-h-[calc(100dvh-2rem)]"
        onEscapeKeyDown={(event) => {
          if (confirmingKey === null) return;
          event.preventDefault();
          cancel();
        }}
        onCloseAutoFocus={(event) => {
          const element = returnFocus?.();
          if (!element) return;
          event.preventDefault();
          element.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">Workspaces on {target.environment.name}</DialogTitle>
        </DialogHeader>
        {spaces === undefined ? <SpacesLoading /> : spaces.length === 0 ? (
          <Empty variant="dashed">No workspaces on this environment.</Empty>
        ) : (
          <div className="min-h-0 min-w-0 overflow-y-auto">
            <SettingsCatalogListFrame>
              {spaces.map((space) => {
                const key = spaceKey(space);
                return (
                  <SpaceRow
                    key={key}
                    space={space}
                    showProject={target.projectId === undefined}
                    target={target}
                    confirm={{ confirming: confirmingKey === key, refocus: refocusKey === key, onConfirm: () => open(key), onCancel: cancel }}
                  />
                );
              })}
            </SettingsCatalogListFrame>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
