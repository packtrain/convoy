"use client";

import { useState, type FormEvent } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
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
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ActionButton } from "@/components/custom/action-button";
import { CommandBlock } from "@/components/blocks/thread/no-profiles-state";
import { showConvexErrorToast } from "@/lib/errors";
import { WORKTREE_CLEANUP_DEFAULT_IDLE_DAYS, WORKTREE_CLEANUP_MAX_IDLE_DAYS, WORKTREE_CLEANUP_PROJECT_CAP } from "@/convex/cli/lib/constants";

const DELETE_CONFIRMATION = "delete";

/** `team`: unenroll is offered only once its machine connected, and names the environment so it removes no other. */
type EnvironmentRef = { _id: Id<"environments">; name: string; hostname?: string; team?: { connected: boolean } };

/** An `environment` subcommand with this backend's URL filled in. */
function environmentCommand(subcommand: "enroll" | "unenroll") {
  return `npx @useconvoy/cli environment ${subcommand} --url ${process.env.NEXT_PUBLIC_CONVEX_URL ?? "<convex_url>"}`;
}

/** `enroll --env` registers a managed environment's hostname as `<host>/<name>`. */
function managedName(hostname: string | undefined) {
  return hostname?.match(/\/([a-z][a-z0-9-]{0,39})$/)?.[1];
}

export function AddEnvironmentDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add environment</DialogTitle>
          <DialogDescription>Run the command on the machine you want to add.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium text-foreground">This machine</p>
            <CommandBlock command={environmentCommand("enroll")} />
          </div>
          <div>
            <p className="text-sm font-medium text-foreground">Managed Docker environment</p>
            <p className="mt-0.5 text-xs text-muted-foreground">Run it on the host, with the environment&apos;s name.</p>
            <CommandBlock command={`${environmentCommand("enroll")} --env <name>`} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RenameEnvironmentDialog({ environment, onClose }: { environment: EnvironmentRef | null; onClose: () => void }) {
  const rename = useMutation(api.cli.environments.rename);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<Id<"environments"> | null>(null);
  if (environment && openedFor !== environment._id) {
    setOpenedFor(environment._id);
    setName(environment.name);
  }
  const close = () => {
    setOpenedFor(null);
    onClose();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!environment || saving) return;
    setSaving(true);
    try {
      await rename({ environmentId: environment._id, name });
      toast.success("Environment renamed");
      close();
    } catch (error) {
      showConvexErrorToast(error, "Failed to rename environment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={environment !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent aria-describedby={undefined}>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Rename environment</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Label htmlFor="environment-name">Name</Label>
            <Input id="environment-name" value={name} onChange={(event) => setName(event.target.value)} className="mt-2" maxLength={100} autoFocus />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <ActionButton busy={saving} disabled={!name.trim()}>Save</ActionButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type CleanupTarget = { _id: Id<"environments">; name: string; worktreeCleanup: { enabled: boolean; idleDays: number } };

/** Idle worktree cleanup for one environment. Spec: docs/specs/cli-worktrees.md#automatic-cleanup */
export function WorktreeCleanupDialog({ environment, onClose }: { environment: CleanupTarget | null; onClose: () => void }) {
  const save = useMutation(api.cli.environments.setWorktreeCleanup);
  const [enabled, setEnabled] = useState(false);
  const [days, setDays] = useState("7");
  const [saving, setSaving] = useState(false);
  const [openedFor, setOpenedFor] = useState<Id<"environments"> | null>(null);
  if (environment && openedFor !== environment._id) {
    setOpenedFor(environment._id);
    setEnabled(environment.worktreeCleanup.enabled);
    setDays(String(environment.worktreeCleanup.idleDays));
  }
  const close = () => {
    setOpenedFor(null);
    onClose();
  };
  const typedDays = Number(days);
  // Days matter only while cleanup is on; turning it off keeps the saved value.
  const valid = !enabled || (Number.isInteger(typedDays) && typedDays >= 1 && typedDays <= WORKTREE_CLEANUP_MAX_IDLE_DAYS);
  const idleDays = enabled ? typedDays : (environment?.worktreeCleanup.idleDays ?? WORKTREE_CLEANUP_DEFAULT_IDLE_DAYS);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!environment || saving || !valid) return;
    setSaving(true);
    try {
      await save({ environmentId: environment._id, enabled, idleDays });
      toast.success("Worktree cleanup saved");
      close();
    } catch (error) {
      showConvexErrorToast(error, "Failed to save worktree cleanup");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={environment !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Worktree cleanup on {environment?.name}</DialogTitle>
            <DialogDescription>
              Convoy removes a thread&apos;s worktree a day after the thread is marked done, after it sits idle, when the disk is almost full,
              or when a project has more than {WORKTREE_CLEANUP_PROJECT_CAP}. The branch stays, and uncommitted changes are saved on the machine;
              both come back with the thread&apos;s next message. Ignored files, such as .env, are not saved. A worktree whose changes Convoy
              can&apos;t save, or that a running or queued thread uses, is left alone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="worktree-cleanup-enabled">Remove idle worktrees</Label>
              <Switch id="worktree-cleanup-enabled" checked={enabled} onCheckedChange={setEnabled} />
            </div>
            <div>
              <Label htmlFor="worktree-cleanup-days">Idle days before removal</Label>
              <Input
                id="worktree-cleanup-days" type="number" inputMode="numeric" min={1} max={WORKTREE_CLEANUP_MAX_IDLE_DAYS} step={1} value={days}
                onChange={(event) => setDays(event.target.value)} className="mt-2 w-24" disabled={!enabled} aria-invalid={!valid}
              />
              <p className="mt-1.5 text-xs text-muted-foreground">From 1 to {WORKTREE_CLEANUP_MAX_IDLE_DAYS} days without a run.</p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>Cancel</Button>
            <ActionButton busy={saving} disabled={!valid}>Save</ActionButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Delete, unlocked by typing "delete", as Revert all does. */
export function DeleteEnvironmentDialog({ environment, onClose }: { environment: EnvironmentRef | null; onClose: () => void }) {
  const remove = useMutation(api.cli.environments.remove);
  const [typed, setTyped] = useState("");
  const [deleting, setDeleting] = useState(false);
  const confirmed = typed.trim().toLowerCase() === DELETE_CONFIRMATION;
  const managed = managedName(environment?.hostname);
  const close = () => {
    setTyped("");
    onClose();
  };
  const confirm = async () => {
    if (!environment) return;
    setDeleting(true);
    try {
      await remove({ environmentId: environment._id });
      toast.success(`${environment.name} deleted`);
      close();
    } catch (error) {
      showConvexErrorToast(error, "Failed to delete environment");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <AlertDialog open={environment !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {environment?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {environment?.team?.connected === false ? "No machine has connected with it yet." : "Running turns stop. Files on the machine stay."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex flex-col gap-2 text-sm">
          <span>
            Type <span className="font-mono font-medium">{DELETE_CONFIRMATION}</span> to confirm.
          </span>
          <Input value={typed} onChange={(event) => setTyped(event.target.value)} aria-label="Type delete to confirm" autoComplete="off" autoFocus />
        </label>
        {environment?.team?.connected !== false && (
          <div className="min-w-0 text-sm">
            <p>
              {managed ? "Or run this on the host. " : "Or run this on the machine. "}
              It also removes the enrollment there, and stops the service if nothing else uses it.
            </p>
            <CommandBlock command={`${environmentCommand("unenroll")}${managed ? ` --env ${managed}` : ""}${environment?.team ? ` --id ${environment._id}` : ""}`} />
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={close}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={!confirmed || deleting}
            onClick={(event) => {
              event.preventDefault();
              void confirm();
            }}
          >
            Delete environment
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
