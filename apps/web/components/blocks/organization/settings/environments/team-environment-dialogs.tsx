"use client";

import { memo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { Folder, Info } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DropdownSearchInput } from "@/components/custom/dropdown-search-input";
import { getSearchablePickerItemProps, handleSearchablePickerKeyDown } from "@/components/custom/searchable-picker-keyboard";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
  "Root on the machine can read every space on its disk.",
  "The network is not isolated: runs can reach services on the machine's network that need no login, and a cloud provider's metadata endpoint.",
  "Hooks and config an agent writes stay in that space and can affect later runs there.",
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

const PROJECT_ROW = "flex h-12 items-center gap-2 px-3 sm:gap-3 sm:px-4";

const ProjectName = memo(function ProjectName({ name }: { name: string }) {
  const text = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const clipped = () => !!text.current && text.current.scrollWidth > text.current.clientWidth;
  return (
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && clipped())}>
      <TooltipTrigger asChild>
        <span ref={text} className="truncate leading-5" onClick={(event) => {
          // A tap on a clipped name reveals it without toggling access.
          if (!window.matchMedia?.("(pointer: coarse)").matches || !clipped()) return;
          event.preventDefault();
          setOpen(true);
        }}>
          {name}
        </span>
      </TooltipTrigger>
      <TooltipContent className="[overflow-wrap:anywhere]">{name}</TooltipContent>
    </Tooltip>
  );
});

function ProjectPicker({ state: { options, allProjects, setAllProjects, selected, overLimit, toggle }, connected = [], disabled, autoFocus }: {
  state: ReturnType<typeof useProjectSelection>;
  /** Saving without a connected project will disconnect it. */
  connected?: Id<"projects">[];
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const searchable = (options?.length ?? 0) >= 8;
  const query = searchable ? search.trim().toLowerCase() : "";
  const matches = query ? options?.filter(({ name, alias }) => name.toLowerCase().includes(query) || alias.toLowerCase().includes(query)) : options;
  const nameCounts = new Map<string, number>();
  for (const { name } of options ?? []) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  const readOnly = allProjects || disabled;
  const focusSearch = autoFocus && searchable && typeof window !== "undefined" && !window.matchMedia?.("(pointer: coarse)").matches;
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="sr-only">Workspaces</legend>
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1 font-medium">
          Workspace access
          <Tooltip open={showHelp} onOpenChange={setShowHelp}>
            <TooltipTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="size-5 text-muted-foreground" aria-label="About workspace access"
                onClick={(event) => { event.preventDefault(); setShowHelp(true); }}>
                <Info className="size-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Workspace admins connect each workspace in Workspace settings. Nothing runs until a member uses the machine.</TooltipContent>
          </Tooltip>
        </h3>
        {options ? (
          <span className={cn("shrink-0 text-xs tabular-nums text-muted-foreground", overLimit && "text-destructive")}>
            {allProjects ? options.length : selected.length} of {options.length} enabled
          </span>
        ) : <Skeleton className="h-4 w-20" />}
      </div>
      <Label className="cursor-pointer justify-between rounded-lg bg-muted/50 px-3 py-2.5 sm:px-4">
        <span className="grid gap-0.5 leading-5">
          All workspaces
          <span className="text-xs font-normal text-muted-foreground">Include new workspaces automatically</span>
        </span>
        <Switch aria-label="All workspaces, including ones added later" autoFocus={autoFocus && !focusSearch}
          checked={allProjects} onCheckedChange={setAllProjects} />
      </Label>
      {overLimit && <p role="alert" className="text-xs text-destructive">Pick at most 100 workspaces, or allow all workspaces.</p>}
      {options?.length === 0 ? (
        !allProjects && <p className="text-xs text-muted-foreground">This organization has no active workspace. Create one, or unarchive one, first.</p>
      ) : (
        <div className="overflow-hidden rounded-xl border" onKeyDownCapture={(event) => {
          if (!searchable) return;
          if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
          handleSearchablePickerKeyDown(event, event.currentTarget);
        }}>
          {searchable && (
            <DropdownSearchInput
              autoFocus={focusSearch}
              aria-label="Search workspaces"
              placeholder="Search by name or alias"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch("")}
              showClearButton={!!search}
              wrapperClassName="border-b p-1"
            />
          )}
          {matches === undefined ? (
            <div role="status" aria-label="Loading workspaces" className="divide-y">
              {[0, 1, 2].map((i) => (
                <div key={i} className={PROJECT_ROW}>
                  <Skeleton className="size-4" />
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="ml-auto h-5 w-8 rounded-full" />
                </div>
              ))}
            </div>
          ) : (
            <div className={cn("divide-y overflow-y-auto overscroll-contain", searchable ? "h-[min(42dvh,24rem)]" : "max-h-[min(48dvh,24rem)]")}>
              {matches.length === 0 && <p role="status" className="p-4 text-center text-sm text-muted-foreground">No matching workspaces</p>}
              {matches.map((project) => {
                const checked = allProjects || selected.includes(project._id);
                const isConnected = connected.includes(project._id);
                const showAlias = nameCounts.get(project.name) !== 1;
                const warningId = isConnected && !checked ? `disconnect-${project._id}` : undefined;
                const status = [project.isArchived && "Archived", isConnected && "Connected"].filter(Boolean).join(" · ");
                return (
                  <Label key={project._id} className={cn(PROJECT_ROW, "focus-within:bg-accent", !readOnly && "cursor-pointer hover:bg-accent")}>
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                    <span className="flex min-w-0 flex-1 items-center gap-1.5">
                      <ProjectName name={project.name} />
                      {showAlias && <span className="shrink-0 text-xs font-normal text-muted-foreground">{project.alias}</span>}
                    </span>
                    {status && (
                      <span
                        id={warningId}
                        role={isConnected ? "status" : undefined}
                        className={cn(
                          "shrink-0 text-right text-xs whitespace-nowrap font-normal",
                          isConnected && (project.isArchived ? "min-w-32" : "min-w-30"),
                          warningId ? "text-warning" : "text-muted-foreground",
                        )}
                      >
                        {warningId ? "Disconnects on save" : status}
                      </span>
                    )}
                    <Switch
                      {...getSearchablePickerItemProps(!readOnly)}
                      aria-label={`${project.name}${showAlias ? " " + project.alias : ""}${status && !warningId ? " · " + status : ""}`}
                      aria-describedby={warningId}
                      checked={checked}
                      disabled={readOnly}
                      onCheckedChange={(enabled) => toggle(project._id, enabled)}
                    />
                  </Label>
                );
              })}
            </div>
          )}
        </div>
      )}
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
      <DialogContent className={cn(TALL_DIALOG, !enrollment && "sm:max-w-xl")}>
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
              <DialogDescription>A machine the organization owns. The workspaces you allow can connect it and run their agents on it.</DialogDescription>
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
            <DialogFooter className="flex-row justify-end">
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
  const changed = projects.allProjects !== environment.allProjects || (
    !projects.allProjects && (projects.selected.length !== current.length || projects.selected.some((id) => !current.includes(id)))
  );
  const canSave = changed && !!projects.selection && !busy;

  const save = async (selection: "all" | Id<"projects">[], dropped: EditableEnvironment["projects"]) => {
    setSaving(true);
    try {
      await setProjects({ environmentId: environment._id, projects: selection, disconnect: dropped.map((project) => project._id) });
      toast.success("Workspaces saved");
      onClose();
    } catch (error) {
      showConvexErrorToast(error, "Failed to save workspaces");
      setConfirming(null);
    } finally {
      setSaving(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const { selection } = projects;
    if (!selection || !canSave) return;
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
          className={cn(NAMED_DIALOG, "sm:max-w-xl")}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            returnFocus()?.focus();
          }}
        >
          <form onSubmit={(event) => void submit(event)} className="min-w-0 space-y-4">
            <DialogHeader>
              <DialogTitle className="text-base font-semibold">Edit workspaces{" "}<span className="sr-only">on {environment.name}</span></DialogTitle>
              <DialogDescription>{environment.name}</DialogDescription>
            </DialogHeader>
            <ProjectPicker state={projects} autoFocus connected={environment.projects.filter((project) => project.connected).map((project) => project._id)} disabled={busy} />
            <DialogFooter className="flex-row justify-end">
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <ActionButton ref={saveButton} busy={busy} disabled={!canSave}>Save</ActionButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirming && confirming.running !== null && (
        <DisconnectDialog
          title={confirming.dropped.length === 1 ? "Disconnect 1 workspace" : `Disconnect ${confirming.dropped.length} workspaces`}
          subject={`Members of ${confirming.dropped.length === 1 ? "this workspace" : "these workspaces"} can no longer run agents on ${environment.name}.`}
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
          {subject} Every space there is removed. Workspace automations that use this machine skip new events until their space is set up again. Files stay on the machine.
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
