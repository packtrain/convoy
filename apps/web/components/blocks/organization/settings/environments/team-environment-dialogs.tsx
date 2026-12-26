"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { ActionButton } from "@/components/custom/action-button";
import { CommandBlock } from "@/components/blocks/thread/no-profiles-state";
import { showConvexErrorToast } from "@/lib/errors";

const MAX_SELECTED_PROJECTS = 100;

/** Fits the viewport, clear of the mobile nav, and scrolls when a list is long. */
const TALL_DIALOG = "max-h-[calc(100dvh-2*var(--mobile-nav-clearance))] overflow-y-auto md:max-h-[calc(100dvh-2rem)]";
/** With a machine's name in the title: it wraps, clear of the close button. */
const NAMED_DIALOG = `${TALL_DIALOG} [overflow-wrap:anywhere] **:data-[slot=dialog-title]:pr-8 **:data-[slot=dialog-title]:leading-snug`;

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

/**
 * Which projects may use an environment: all, or a pick of the organization's active ones, plus archived ones already
 * allowed. `selection` is what the server takes, or null while the form can't be saved.
 */
function useProjectSelection(organizationId: Id<"organizations">, { open = true, keepArchived = [], initial }: {
  open?: boolean;
  keepArchived?: Id<"projects">[];
  /** `picked` null: until the admin picks, a sole project is a default they can still untick. */
  initial: { all: boolean; picked: Id<"projects">[] | null };
}) {
  const projects = useQuery(api.projects.core.listAllForOrganization, open ? { organizationId } : "skip");
  const [allProjects, setAllProjects] = useState(initial.all);
  const [picked, setPicked] = useState(initial.picked);
  const options = projects?.filter((project) => !project.isArchived || keepArchived.includes(project._id));
  // A pick archived meanwhile drops out, never falling back to another project; the sole project is only a default.
  const selected = picked
    ? options?.filter((project) => picked.includes(project._id)).map((project) => project._id) ?? []
    : options?.length === 1 ? [options[0]._id] : [];
  // The server's limit on a selection; more means allowing all.
  const overLimit = !allProjects && selected.length > MAX_SELECTED_PROJECTS;
  return {
    options, allProjects, setAllProjects, selected, overLimit,
    toggle: (projectId: Id<"projects">, checked: boolean) => setPicked(checked ? [...selected, projectId] : selected.filter((id) => id !== projectId)),
    selection: allProjects ? "all" as const : selected.length > 0 && !overLimit ? selected : null,
    reset: () => { setAllProjects(false); setPicked(null); },
  };
}

function ProjectPicker({ state: { options, allProjects, setAllProjects, selected, overLimit, toggle }, connected = [], disabled }: {
  state: ReturnType<typeof useProjectSelection>;
  /** Projects using the environment now, which unticking disconnects. */
  connected?: Id<"projects">[];
  disabled?: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">Projects</legend>
      <Label className="font-normal">
        <Checkbox checked={allProjects} onCheckedChange={(checked) => setAllProjects(checked === true)} />
        All projects, including ones added later
      </Label>
      {allProjects ? null : options === undefined ? (
        <p className="text-xs text-muted-foreground">Loading projects…</p>
      ) : options.length === 0 ? (
        <p className="text-xs text-muted-foreground">This organization has no active project. Create one, or unarchive one, first.</p>
      ) : (
        <div className="max-h-40 space-y-2 overflow-y-auto rounded-md border border-border px-3 py-2">
          {options.map((project) => (
            <Label key={project._id} className="items-start font-normal *:data-[slot=checkbox]:mt-0.5">
              <Checkbox checked={selected.includes(project._id)} onCheckedChange={(checked) => toggle(project._id, checked === true)} />
              <span className="min-w-0 leading-5 break-words">{project.name}</span>
              {" "}
              {/* Names can repeat; aliases can't. */}
              <span className="ml-auto shrink-0 text-xs leading-5 text-muted-foreground">{project.alias}{connected.includes(project._id) && " · Connected"}{project.isArchived && " · Archived"}</span>
            </Label>
          ))}
        </div>
      )}
      {!allProjects && !!options?.length && (
        <p className={overLimit ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {selected.length} selected{overLimit && ". Pick at most 100 projects, or allow all projects."}
        </p>
      )}
      <p className="text-xs text-muted-foreground">Each project&apos;s admin connects it in Project settings. Nothing runs on the machine until a member uses it.</p>
    </fieldset>
  );
}

/** Add environment: name, allowed projects (or all) and the risks, then the enroll command. */
export function AddTeamEnvironmentDialog({ organizationId, initialProjectId, open, onOpenChange }: {
  organizationId: Id<"organizations">;
  initialProjectId?: Id<"projects">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const createTeam = useMutation(api.cli.environments.createTeam);
  const [name, setName] = useState("");
  const projects = useProjectSelection(organizationId, { open, initial: { all: false, picked: initialProjectId ? [initialProjectId] : null } });
  const [saving, setSaving] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);

  const close = () => {
    setName("");
    projects.reset();
    setEnrollment(null);
    onOpenChange(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!projects.selection || saving) return;
    setSaving(true);
    try {
      const created = await createTeam({ organizationId, name, projects: projects.selection });
      setEnrollment({ name: name.trim(), token: created.enrollment.token });
    } catch (error) {
      showConvexErrorToast(error, "Failed to add environment");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className={TALL_DIALOG}>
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
            <ProjectPicker state={projects} />
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5 text-sm">
              <p className="font-medium text-foreground">Before you enroll a machine</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted-foreground">
                {RISKS.map((risk) => <li key={risk}>{risk}</li>)}
              </ul>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>Cancel</Button>
              <ActionButton busy={saving} disabled={!name.trim() || !projects.selection}>Add environment</ActionButton>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

type EditableEnvironment = {
  _id: Id<"environments">;
  name: string;
  allProjects: boolean;
  /** The allowed projects, or with all allowed, the connected ones. */
  projects: { _id: Id<"projects">; name: string; alias: string; connected: boolean }[];
};

/** Edit projects: a connected project left out is disconnected, after a confirmation. Mount it per environment. */
export function EditProjectsDialog({ organizationId, environment, returnFocus, onClose }: {
  organizationId: Id<"organizations">;
  environment: EditableEnvironment;
  /** Where focus goes on close: the menu item that opened it is gone by then. */
  returnFocus: () => HTMLElement | undefined;
  onClose: () => void;
}) {
  const convex = useConvex();
  const setProjects = useMutation(api.cli.environments.setProjects);
  const current = environment.projects.map((project) => project._id);
  // From all projects, the connected ones start ticked, so switching to a selection disconnects none by surprise.
  const projects = useProjectSelection(organizationId, { keepArchived: current, initial: { all: environment.allProjects, picked: current } });
  const [saving, setSaving] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  // What the confirmation names, counts and saves, fixed when it was asked for. It opens once `running` is known.
  const [confirming, setConfirming] = useState<{ selection: Id<"projects">[]; dropped: EditableEnvironment["projects"]; running: number | null } | null>(null);
  // It goes with any connection it names, so a reconnected project is counted and asked about again.
  if (confirming && !confirming.dropped.every(({ _id }) => environment.projects.some((project) => project._id === _id && project.connected))) setConfirming(null);
  const busy = saving || confirming?.running === null;

  const save = async (selection: "all" | Id<"projects">[], dropped: EditableEnvironment["projects"]) => {
    setSaving(true);
    try {
      await setProjects({ environmentId: environment._id, projects: selection, disconnect: dropped.map((project) => project._id) });
      toast.success("Projects saved");
      onClose();
    } catch (error) {
      showConvexErrorToast(error, "Failed to save projects");
      setConfirming(null);
    } finally {
      setSaving(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { selection } = projects;
    if (!selection || busy) return;
    const dropped = selection === "all" ? [] : environment.projects.filter((project) => project.connected && !selection.includes(project._id));
    if (selection === "all" || dropped.length === 0) return save(selection, []);
    const asked = { selection, dropped, running: null };
    setConfirming(asked);
    try {
      const counts = await convex.query(api.cli.environments.countRunningThreads, { environmentId: environment._id });
      const running = counts.filter(({ projectId }) => dropped.some((project) => project._id === projectId)).reduce((sum, count) => sum + count.running, 0);
      setConfirming((current) => current === asked ? { ...asked, running } : current);
    } catch (error) {
      showConvexErrorToast(error, "Failed to check for running threads. Nothing was saved.");
      setConfirming((current) => current === asked ? null : current);
    }
  };

  return (
    <>
      <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
        <DialogContent
          className={NAMED_DIALOG}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus()?.focus();
          }}
        >
          <form onSubmit={(event) => void submit(event)} className="min-w-0 space-y-4">
            <DialogHeader>
              <DialogTitle>Projects on {environment.name}</DialogTitle>
              <DialogDescription>Which projects may connect this environment.</DialogDescription>
            </DialogHeader>
            <ProjectPicker state={projects} connected={environment.projects.filter((project) => project.connected).map((project) => project._id)} disabled={busy} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <ActionButton ref={saveButton} busy={busy} disabled={!projects.selection || busy}>Save</ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirming && confirming.running !== null && (
        <DisconnectDialog
          title={confirming.dropped.length === 1 ? "Disconnect 1 project" : `Disconnect ${confirming.dropped.length} projects`}
          subject={`Members of ${confirming.dropped.length === 1 ? "this project" : "these projects"} can no longer run agents on ${environment.name}.`}
          running={confirming.running}
          busy={saving}
          onConfirm={() => void save(confirming.selection, confirming.dropped)}
          returnFocus={() => saveButton.current}
          onClose={() => setConfirming(null)}
        >
          <ul className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border px-3 py-2 text-sm [overflow-wrap:anywhere]">
            {confirming.dropped.map((project) => <li key={project._id}>{project.name} ({project.alias})</li>)}
          </ul>
        </DisconnectDialog>
      )}
    </>
  );
}

/** Confirms a disconnect, with how many running threads it fails. Used by Organization and Project settings. */
export function DisconnectDialog({ title, subject, running, busy, returnFocus, onConfirm, onClose, children }: {
  title: string;
  subject: string;
  running: number;
  busy: boolean;
  /** Where focus goes on close: what opened it is gone or was disabled by then. */
  returnFocus: () => HTMLElement | null | undefined;
  onConfirm: () => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <ConfirmDialog
      open
      onClose={onClose}
      title={title}
      dialogContentClassName={NAMED_DIALOG}
      description={(
        <>
          {running > 0 && <span className="mb-1 block font-medium text-foreground">{running} running {running === 1 ? "thread" : "threads"} will fail.</span>}
          {subject} Every workspace there is removed. Project automations that use this machine skip new events until their workspace is set up again. Files stay on the machine.
        </>
      )}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        returnFocus()?.focus();
      }}
      busy={busy}
      confirm={{ label: "Disconnect", variant: "destructive", onClick: onConfirm, autoCloseOnClick: false }}
      cancel={{ label: "Cancel" }}
    >
      {children}
    </ConfirmDialog>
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
