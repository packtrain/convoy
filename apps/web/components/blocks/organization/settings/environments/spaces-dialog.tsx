"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
  // The email tells same-named members apart, on the row and at the confirm; without one, the end of the id does.
  const name = space.userName?.trim() || undefined;
  const email = space.userEmail?.trim() || undefined;
  const id = space.userId.slice(-6);
  const who = email ?? (name ? `${name} (${id})` : `Former member ${id}`);
  const member = space.isProjectAccount ? "Project automations" : name && email ? name : who;
  const identity = [!space.isProjectAccount && name && email, showProject && space.projectName].filter(Boolean).join(" · ");
  const owner = space.isProjectAccount ? "the project's automation workspace" : `${who}'s workspace`;
  const label = `${owner}${showProject ? ` in ${space.projectName}` : ""}`;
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
    <div className="min-w-0 rounded-lg border border-border bg-background px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-3">
        <div className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className={cn("size-2 shrink-0 rounded-full", space.isOnline ? "bg-success" : space.state === "failed" ? "bg-destructive" : "bg-muted-foreground/40")} aria-hidden />
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere] text-foreground">{member}</span>
          </span>
          {identity && <span className="mt-0.5 block text-xs [overflow-wrap:anywhere] text-muted-foreground">{identity}</span>}
          <span className={cn("mt-0.5 block text-xs", space.state === "failed" ? "text-destructive" : "text-muted-foreground")}>{stateLabel(space, target.environment.isOnline)}</span>
          {space.state === "failed" && space.error && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-destructive">{space.error}</p>}
          {space.oversizedWorktrees && (
            <span className="mt-0.5 block text-xs text-warning">
              {space.oversizedWorktrees.count === 1 ? "1 worktree wasn't" : `${space.oversizedWorktrees.count} worktrees weren't`} cleaned up: their uncommitted
              changes ({formatFileSize(space.oversizedWorktrees.bytes)}) are over the {formatFileSize(WORKTREE_SAVED_CHANGES_MAX_BYTES)} Convoy saves.
              The member can commit them or remove the worktree.
            </span>
          )}
        </div>
        {!confirming && (
          <Button autoFocus={refocus} variant="ghost" size="sm" className="shrink-0 cursor-pointer" aria-label={`Remove ${label}`} onClick={confirm.onConfirm}>Remove</Button>
        )}
      </div>
      {confirming && (
        <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1.5 border-t border-border pt-2">
          <p className="min-w-0 flex-1 basis-48 text-xs text-muted-foreground">
            {space.isProjectAccount
              ? "Its runs stop, and the project's automations skip until it is set up again."
              : `Its runs stop and its files stay on the machine. ${member} can set it up again unless you remove them from the project.`}
          </p>
          <span className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" size="sm" className="cursor-pointer" autoFocus disabled={removing} onClick={confirm.onCancel}>Cancel</Button>
            <Button variant="destructive" size="sm" className="cursor-pointer" aria-label={`Confirm removing ${label}`} disabled={removing} onClick={() => void remove()}>Remove</Button>
          </span>
        </div>
      )}
    </div>
  );
}

/** The loaded list's shape: rows of the member, email and state lines, and the Remove button. */
function SpacesLoading() {
  return (
    <div className="space-y-2" aria-label="Loading workspaces">
      {[0, 1].map((value) => (
        <div key={value} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-32 max-w-full" />
            <Skeleton className="h-3 w-48 max-w-full" />
            <Skeleton className="h-3 w-20 max-w-full" />
          </div>
          <Skeleton className="h-7 w-16 shrink-0 rounded-md" />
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
  // One row confirms at a time; after Cancel or Escape, focus goes back once to that row's Remove, which remounts.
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
        className="max-h-[calc(100dvh-2*var(--mobile-nav-clearance))] grid-rows-[auto_minmax(0,1fr)_auto] md:max-h-[calc(100dvh-2rem)]"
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
          <DialogTitle>Workspaces on {target.environment.name}</DialogTitle>
          <DialogDescription>
            Who has a private workspace on this machine, and how its setup went. You never see files or threads.
          </DialogDescription>
        </DialogHeader>
        {spaces === undefined ? <SpacesLoading /> : spaces.length === 0 ? (
          <Empty variant="dashed">No workspaces on this environment.</Empty>
        ) : (
          <div className="min-h-0 space-y-2 overflow-y-auto">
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
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
