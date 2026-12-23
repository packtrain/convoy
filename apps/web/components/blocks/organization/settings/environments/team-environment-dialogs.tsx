"use client";

import { useState, type FormEvent } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { ActionButton } from "@/components/custom/action-button";
import { CommandBlock } from "@/components/blocks/thread/no-profiles-state";
import { showConvexErrorToast } from "@/lib/errors";

const MAX_SELECTED_PROJECTS = 100;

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

/** Add environment: name, allowed projects (or all) and the risks, then the enroll command. */
export function AddTeamEnvironmentDialog({ organizationId, initialProjectId, open, onOpenChange }: {
  organizationId: Id<"organizations">;
  initialProjectId?: Id<"projects">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const projects = useQuery(api.projects.core.listAllForOrganization, open ? { organizationId } : "skip");
  const createTeam = useMutation(api.cli.environments.createTeam);
  const [name, setName] = useState("");
  const [allProjects, setAllProjects] = useState(false);
  // Null until the admin picks, so the sole project is a default they can still untick.
  const [picked, setPicked] = useState<Id<"projects">[] | null>(initialProjectId ? [initialProjectId] : null);
  const [saving, setSaving] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const active = projects?.filter((project) => !project.isArchived);
  // A pick archived meanwhile drops out, never falling back to another project; the sole project is only a default.
  const selected = picked
    ? active?.filter((project) => picked.includes(project._id)).map((project) => project._id) ?? []
    : active?.length === 1 ? [active[0]._id] : [];
  // The server's limit on a selection; more means allowing all.
  const overLimit = !allProjects && selected.length > MAX_SELECTED_PROJECTS;
  const ready = allProjects || (selected.length > 0 && !overLimit);

  const close = () => {
    setName("");
    setAllProjects(false);
    setPicked(null);
    setEnrollment(null);
    onOpenChange(false);
  };

  const toggle = (projectId: Id<"projects">, checked: boolean) =>
    setPicked(checked ? [...selected, projectId] : selected.filter((id) => id !== projectId));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || saving) return;
    setSaving(true);
    try {
      const created = await createTeam({ organizationId, name, projects: allProjects ? "all" : selected });
      setEnrollment({ name: name.trim(), token: created.enrollment.token });
    } catch (error) {
      showConvexErrorToast(error, "Failed to add environment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      {/* Fits the viewport, clear of the mobile nav, and scrolls when the project list is long. */}
      <DialogContent className="max-h-[calc(100dvh-2*var(--mobile-nav-clearance))] overflow-y-auto md:max-h-[calc(100dvh-2rem)]">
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
              <DialogDescription>A machine the organization owns. The projects you allow can connect it and run their agents on it.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="team-environment-name">Name</Label>
              <Input id="team-environment-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} placeholder="Build box" autoFocus />
            </div>
            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-medium">Projects</legend>
              <Label className="font-normal">
                <Checkbox checked={allProjects} onCheckedChange={(checked) => setAllProjects(checked === true)} />
                All projects, including ones added later
              </Label>
              {allProjects ? null : active === undefined ? (
                <p className="text-xs text-muted-foreground">Loading projects…</p>
              ) : active.length === 0 ? (
                <p className="text-xs text-muted-foreground">This organization has no active project. Create one, or unarchive one, first.</p>
              ) : (
                <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-border px-3 py-2">
                  {active.map((project) => (
                    <Label key={project._id} className="font-normal">
                      <Checkbox checked={selected.includes(project._id)} onCheckedChange={(checked) => toggle(project._id, checked === true)} />
                      <span className="min-w-0 truncate">{project.name}</span>
                      {" "}
                      {/* Names can repeat; aliases can't. */}
                      <span className="ml-auto shrink-0 text-xs text-muted-foreground">{project.alias}</span>
                    </Label>
                  ))}
                </div>
              )}
              {!allProjects && !!active?.length && (
                <p className={overLimit ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {selected.length} selected{overLimit && ". Pick at most 100 projects, or allow all projects."}
                </p>
              )}
              <p className="text-xs text-muted-foreground">Each project&apos;s admin connects it in Project settings. Nothing runs on the machine until a member uses it.</p>
            </fieldset>
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-sm">
              <p className="font-medium text-foreground">Before you enroll a machine</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                {RISKS.map((risk) => <li key={risk}>{risk}</li>)}
              </ul>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <ActionButton busy={saving} disabled={!name.trim() || !ready}>Add environment</ActionButton>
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
