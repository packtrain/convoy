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
import { ActionButton } from "@/components/custom/action-button";
import { CommandBlock } from "@/components/blocks/thread/no-profiles-state";
import { showConvexErrorToast } from "@/lib/errors";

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
