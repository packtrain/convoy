"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ActionButton } from "@/components/custom/action-button";
import { CommandBlock } from "@/components/blocks/thread/no-profiles-state";
import { showConvexErrorToast } from "@/lib/errors";

/** A machine to enroll with its one-time token. */
export type Enrollment = { name: string; token: string };

/** Spec: docs/specs/cli-team-environments.md#add-environment */
const RISKS = [
  "Root on the machine can read every workspace on its disk.",
  "The network is not isolated: runs can reach services on the machine's network that need no login, and a cloud provider's metadata endpoint.",
  "Hooks and config an agent writes stay in that workspace and can affect later runs there.",
];

function enrollCommand(token: string) {
  return `npx @useconvoy/cli environment enroll --url ${process.env.NEXT_PUBLIC_CONVEX_URL ?? "<convex_url>"} --token ${token}`;
}

function EnrollCommand({ enrollment }: { enrollment: Enrollment }) {
  return (
    <div className="min-w-0 space-y-2 text-sm">
      <p>Run this on an isolated Linux machine, set up with the isolation installer. It works once, within an hour.</p>
      <CommandBlock command={enrollCommand(enrollment.token)} />
      <p className="text-xs text-muted-foreground">For a managed Docker environment, run it on the host and add <span className="font-mono">--env &lt;name&gt;</span>.</p>
    </div>
  );
}

/** Add environment: name, allowed project and the risks, then the enroll command. */
export function AddTeamEnvironmentDialog({ organizationId, initialProjectId, open, onOpenChange }: {
  organizationId: Id<"organizations">;
  initialProjectId?: Id<"projects">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const projects = useQuery(api.projects.core.listAllForOrganization, open ? { organizationId } : "skip");
  const createTeam = useMutation(api.cli.environments.createTeam);
  const [name, setName] = useState("");
  const [projectId, setProjectId] = useState<string>(initialProjectId ?? "");
  const [saving, setSaving] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const active = projects?.filter((project) => !project.isArchived);
  // A pick archived meanwhile clears, never falling back to another project; the sole project is only a default.
  const selected = projectId
    ? (active?.some((project) => project._id === projectId) ? projectId : "")
    : active?.length === 1 ? active[0]._id : "";

  const close = () => {
    setName("");
    setProjectId("");
    setEnrollment(null);
    onOpenChange(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selected || saving) return;
    setSaving(true);
    try {
      const created = await createTeam({ organizationId, name, projectId: selected as Id<"projects"> });
      setEnrollment({ name: name.trim(), token: created.enrollment.token });
    } catch (error) {
      showConvexErrorToast(error, "Failed to add environment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent>
        {enrollment ? (
          <>
            <DialogHeader>
              <DialogTitle>Enroll {enrollment.name}</DialogTitle>
              <DialogDescription>The environment is added. It connects once the machine runs this command.</DialogDescription>
            </DialogHeader>
            <EnrollCommand enrollment={enrollment} />
            <DialogFooter>
              <Button variant="outline" onClick={close}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} className="min-w-0 space-y-4">
            <DialogHeader>
              <DialogTitle>Add environment</DialogTitle>
              <DialogDescription>A machine the organization owns. The project you pick can run its agents on it.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="team-environment-name">Name</Label>
              <Input id="team-environment-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder="Build box" autoFocus />
            </div>
            <div className="space-y-2">
              <Label htmlFor="team-environment-project">Project</Label>
              <Select value={selected} onValueChange={(next) => { if (next) setProjectId(next); }} disabled={!active?.length}>
                <SelectTrigger id="team-environment-project" className="w-full">
                  <SelectValue placeholder={active === undefined ? "Loading projects…" : "Pick a project"} />
                </SelectTrigger>
                <SelectContent>
                  {active?.map((project) => <SelectItem key={project._id} value={project._id}>{project.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {active?.length === 0 && (
                <p className="text-xs text-muted-foreground">This organization has no active project. Create one, or unarchive one, first.</p>
              )}
            </div>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-sm">
              <p className="font-medium text-foreground">Before you enroll a machine</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                {RISKS.map((risk) => <li key={risk}>{risk}</li>)}
              </ul>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <ActionButton busy={saving} disabled={!name.trim() || !selected}>Add environment</ActionButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** New command, for a row whose machine has not enrolled yet. */
export function EnrollCommandDialog({ enrollment, onClose }: { enrollment: Enrollment | null; onClose: () => void }) {
  return (
    <Dialog open={enrollment !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enroll {enrollment?.name}</DialogTitle>
          <DialogDescription>A new one-time command. Earlier commands for this environment stop working.</DialogDescription>
        </DialogHeader>
        {enrollment && <EnrollCommand enrollment={enrollment} />}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
