"use client";

import { useIsMobile } from "@/hooks/browser/use-mobile";
import { useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { ChevronRight, Eraser, HardDrive, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/custom/empty-state";
import { cn } from "@/lib/utils";
import { EnvironmentDot, EnvironmentLoad } from "@/components/blocks/cli/environment-load";
import { formatFileSize } from "@/lib/tasks/files";
import { WORKTREE_SAVED_CHANGES_MAX_BYTES } from "@/convex/cli/lib/constants";

const SAVED_CHANGES_LIMIT = formatFileSize(WORKTREE_SAVED_CHANGES_MAX_BYTES);
import { AddEnvironmentDialog, DeleteEnvironmentDialog, RenameEnvironmentDialog, WorktreeCleanupDialog } from "./environment-dialogs";

type Environment = FunctionReturnType<typeof api.cli.environments.listMine>[number];
type EnvironmentProject = FunctionReturnType<typeof api.cli.setupRequests.listProjects>[number];

function presence({ isOnline, lastSeenAt }: Environment) {
  if (isOnline) return { online: true, label: "Online" };
  if (lastSeenAt === undefined) return { online: false, label: "Never connected" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

const MODE_MEANING: Record<Environment["mode"], string> = {
  shared: "Agents run as you and can read your files.",
  isolated: "Each project runs in its own sandbox.",
};

/** Problems first, so a failure stays in view. */
const STATE_ORDER: Record<EnvironmentProject["state"], number> = { failed: 0, pending: 1, ready: 2, none: 3 };

function projectState(project: EnvironmentProject, environment: Environment): { text: string; failed?: boolean; folder?: boolean } {
  if (project.state === "ready") return project.folder ? { text: project.folder, folder: true } : { text: "Ready" };
  if (project.state === "failed") return { text: project.error ?? "Setup failed", failed: true };
  if (project.state === "pending") return { text: environment.isOnline ? "Setting up…" : `Waiting for ${environment.name}` };
  return { text: "Not set up" };
}

/** Read only while the row is open. */
function EnvironmentProjects({ environment }: { environment: Environment }) {
  const projects = useQuery(api.cli.setupRequests.listProjects, { environmentId: environment._id });
  const listed = projects?.filter((project) => project.state !== "none").sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  return (
    <div className="border-t border-border px-3 py-2.5 text-xs">
      <div className="mb-2 space-y-0.5 text-muted-foreground">
        <p className="text-foreground">{MODE_MEANING[environment.mode]}</p>
        <p>Environment ID <span className="select-all break-all font-mono text-foreground">{environment._id}</span></p>
        <p>Registered {new Date(environment.createdAt).toLocaleString()}</p>
      </div>
      {listed === undefined ? (
        <div className="space-y-1.5" aria-label="Loading projects">
          {[0, 1].map((value) => <Skeleton key={value} className="h-4 w-full" />)}
        </div>
      ) : listed.length === 0 ? (
        <p className="text-muted-foreground">
          {projects?.length
            ? `No projects set up yet. Pick ${environment.name} in a project's working-directory menu to set one up.`
            : "No projects where you can run threads."}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {listed.map((project) => {
            const state = projectState(project, environment);
            // Project, then organization, wrapping onto their own lines when narrow; the state goes under them.
            return (
              <li key={project.projectId} className="min-w-0">
                <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 break-words text-foreground">{project.name}</span>
                  <span className="min-w-0 break-words text-muted-foreground">{project.organizationName}</span>
                </span>
                <span
                  className={cn("block min-w-0", state.failed ? "break-words text-destructive" : "text-muted-foreground", state.folder && "truncate font-mono text-[11px]")}
                  title={state.folder ? state.text : undefined}
                >
                  {state.text}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function EnvironmentRow({ environment, onRename, onCleanup, onDelete }: { environment: Environment; onRename: () => void; onCleanup: () => void; onDelete: () => void }) {
  const isMobile = useIsMobile();
  const { online, label } = presence(environment);
  const [open, setOpen] = useState(false);
  const projects = environment.projectCount === 1 ? "1 project set up" : `${environment.projectCount} projects set up`;
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border border-border bg-background">
      <div className="flex min-w-0 items-center gap-3 px-3 py-2.5 max-sm:flex-wrap max-sm:gap-y-1">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`${open ? "Hide" : "Show"} projects for ${environment.name}`}>
            <ChevronRight className={cn("transition-transform", open && "rotate-90")} />
          </Button>
        </CollapsibleTrigger>
        <div className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2 max-sm:flex-wrap max-sm:gap-y-0.5">
            <EnvironmentDot isOnline={online} level={environment.loadLevel} />
            <span className="truncate text-sm font-medium text-foreground max-sm:break-words max-sm:whitespace-normal">{environment.name}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground" title={environment._id}>{environment._id.slice(-5)}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-muted-foreground max-sm:break-words max-sm:whitespace-normal">
            {environment.hostname && environment.hostname !== environment.name && `${environment.hostname} · `}
            {label} · {projects}
            {environment.failedCount > 0 && <> · <span className="text-destructive">{environment.failedCount} failed</span></>}
          </span>
          {environment.oversizedWorktrees && (
            <span className="mt-0.5 block text-xs text-warning">
              {environment.oversizedWorktrees.count === 1 ? "1 worktree wasn't" : `${environment.oversizedWorktrees.count} worktrees weren't`} cleaned up:
              their uncommitted changes ({formatFileSize(environment.oversizedWorktrees.bytes)}) are over the {SAVED_CHANGES_LIMIT} Convoy saves.
              Commit them or remove the worktree.
            </span>
          )}
        </div>
        {online && <EnvironmentLoad.Button environmentId={environment._id} name={environment.name} level={environment.loadLevel} />}
        <DropdownMenu modal={!isMobile}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`Environment options for ${environment.name}`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onSelect={onRename}><Pencil className="size-3.5" />Rename</DropdownMenuItem>
            <DropdownMenuItem onSelect={onCleanup}><Eraser className="size-3.5" />Worktree cleanup</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 className="size-3.5" />Delete</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <CollapsibleContent>
        {open && <EnvironmentProjects environment={environment} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Same height as an EnvironmentRow: dot + name line over the detail line. */
function EnvironmentsLoading() {
  return (
    <div className="space-y-2" aria-label="Loading environments">
      {[0, 1].map((value) => (
        <div key={value} className="flex min-w-0 items-center gap-3 rounded-lg border border-border px-3 py-2.5 max-sm:flex-wrap max-sm:gap-y-1">
          <Skeleton className="size-7 rounded-md" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-4 w-40 max-w-full" />
            <Skeleton className="h-3 w-64 max-w-full" />
          </div>
          <Skeleton className="h-7 w-24 max-sm:order-last max-sm:basis-full" />
          <Skeleton className="size-7 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** Settings → Environments: the user's enrolled machines across organizations. Spec: docs/specs/cli-user-environments.md#settings */
export function EnvironmentsSection({ onOpenProfiles }: { onOpenProfiles: () => void }) {
  const environments = useQuery(api.cli.environments.listMine, {});
  const [adding, setAdding] = useState(false);
  const [toRename, setToRename] = useState<Environment | null>(null);
  const [toDelete, setToDelete] = useState<Environment | null>(null);
  const [toClean, setToClean] = useState<Environment | null>(null);

  return (
    <div className="min-w-0 space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Environments</h2>
        <p className="text-sm text-muted-foreground">Machines you enrolled. Each runs your threads in every organization.</p>
        {/* The working-directory menu opens this section, and a profile's Rename and Delete live in that one. */}
        <p className="mt-1 text-sm text-muted-foreground">
          To rename or delete one project&apos;s connection, open{" "}
          <button type="button" className="cursor-pointer text-foreground underline underline-offset-4" onClick={onOpenProfiles}>CLI profiles</button>.
        </p>
      </div>

      {environments?.length ? (
        <Button variant="outline" size="sm" className="cursor-pointer" onClick={() => setAdding(true)}>
          <Plus className="size-4" />Add environment
        </Button>
      ) : null}

      {environments === undefined ? <EnvironmentsLoading /> : environments.length === 0 ? (
        <EmptyState
          icon={HardDrive}
          title="No environments"
          description="Enroll a laptop, dev box, VM or container once. It then runs your threads without registering each project by hand."
          action={
            <Button variant="secondary" className="cursor-pointer" onClick={() => setAdding(true)}>
              <Plus className="size-4" />Add environment
            </Button>
          }
        />
      ) : (
        <div className="space-y-2">
          {environments.map((environment) => (
            <EnvironmentRow
              key={environment._id}
              environment={environment}
              onRename={() => setToRename(environment)}
              onCleanup={() => setToClean(environment)}
              onDelete={() => setToDelete(environment)}
            />
          ))}
        </div>
      )}

      <AddEnvironmentDialog open={adding} onOpenChange={setAdding} />
      <RenameEnvironmentDialog environment={toRename} onClose={() => setToRename(null)} />
      <DeleteEnvironmentDialog environment={toDelete} onClose={() => setToDelete(null)} />
      <WorktreeCleanupDialog environment={toClean} onClose={() => setToClean(null)} />
    </div>
  );
}
