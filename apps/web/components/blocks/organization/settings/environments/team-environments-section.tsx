"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Eraser, HardDrive, MoreHorizontal, Pencil, Plus, Terminal, Trash2, Users } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyState } from "@/components/custom/empty-state";
import { DeleteEnvironmentDialog, RenameEnvironmentDialog, WorktreeCleanupDialog } from "@/components/blocks/user/settings/environments";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { AddTeamEnvironmentDialog, EnrollCommandDialog, type Enrollment } from "./team-environment-dialogs";
import { SpacesDialog } from "./spaces-dialog";

type TeamEnvironment = FunctionReturnType<typeof api.cli.environments.listTeam>[number];

function presence({ enrolled, isOnline, lastSeenAt }: TeamEnvironment) {
  if (isOnline) return { online: true, label: "Online" };
  if (!enrolled || lastSeenAt === undefined) return { online: false, label: "Waiting for the machine" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

function TeamEnvironmentRow({ environment, menuButton, onNewCommand, onSpaces, onRename, onCleanup, onDelete }: {
  environment: TeamEnvironment;
  menuButton: (element: HTMLButtonElement | null) => void;
  onNewCommand: () => void;
  onSpaces: () => void;
  onRename: () => void;
  onCleanup: () => void;
  onDelete: () => void;
}) {
  const { online, label } = presence(environment);
  const projects = environment.projects.map((project) => project.name).join(", ") || "No project";
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", online ? "bg-success" : "bg-muted-foreground/40")} aria-hidden />
          <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
        </span>
        {/* State first, so a narrow row cuts the hostname, not the state. */}
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {label}
          {environment.hostname && environment.hostname !== environment.name && ` · ${environment.hostname}`}
          {` · ${projects}`}
          {environment.createdByName && ` · Added by ${environment.createdByName}`}
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={menuButton} variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`Environment options for ${environment.name}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {!environment.connected && <DropdownMenuItem onSelect={onNewCommand}><Terminal className="size-3.5" />New command</DropdownMenuItem>}
          {environment.enrolled && <DropdownMenuItem onSelect={onSpaces}><Users className="size-3.5" />Workspaces</DropdownMenuItem>}
          <DropdownMenuItem onSelect={onRename}><Pencil className="size-3.5" />Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={onCleanup}><Eraser className="size-3.5" />Worktree cleanup</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}><Trash2 className="size-3.5" />Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** The loaded section's shape: the Add button above rows of a name line over the detail line, and the menu button. */
function TeamEnvironmentsLoading() {
  return (
    <div className="flex min-w-0 flex-1 flex-col space-y-5" aria-label="Loading environments">
      <Skeleton className="h-7 w-36 rounded-md" />
      <div className="space-y-2">
        {[0, 1].map((value) => (
          <div key={value} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-72" />
            </div>
            <Skeleton className="size-7 rounded-md" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Organization settings → Environments. Spec: docs/specs/cli-team-environments.md#organization-settings--environments */
export function TeamEnvironmentsSection({ organizationId }: { organizationId: Id<"organizations"> }) {
  const myRole = useQuery(api.organizations.members.getMyRole, { organizationId });
  const canManage = hasOrgPermission(myRole, OrgPermission.ENVIRONMENTS_MANAGE);
  const environments = useQuery(api.cli.environments.listTeam, canManage ? { organizationId } : "skip");
  const createEnrollmentToken = useMutation(api.cli.environments.createEnrollmentToken);
  const [adding, setAdding] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [toRename, setToRename] = useState<TeamEnvironment | null>(null);
  const [toClean, setToClean] = useState<TeamEnvironment | null>(null);
  // By id too, so an open Workspaces follows a rename and closes when the environment goes.
  const [spacesId, setSpacesId] = useState<Id<"environments"> | null>(null);
  const spaces = environments?.find((environment) => environment._id === spacesId);
  // Each row's menu button, so closing Workspaces, opened from its menu, focuses it again.
  const menuButtons = useRef(new Map<Id<"environments">, HTMLButtonElement>());
  // By id, so an open Delete shows the live row and closes when it goes.
  const [toDeleteId, setToDeleteId] = useState<Id<"environments"> | null>(null);
  const toDelete = environments?.find((environment) => environment._id === toDeleteId);

  // Each call replaces the previous token, so a double click must not issue two.
  const issuing = useRef(false);
  const newCommand = async (environment: TeamEnvironment) => {
    if (issuing.current) return;
    issuing.current = true;
    try {
      const { token } = await createEnrollmentToken({ environmentId: environment._id });
      setEnrollment({ name: environment.name, token });
    } catch (error) {
      showConvexErrorToast(error, "Failed to create a command");
    } finally {
      issuing.current = false;
    }
  };

  if (myRole === undefined || (canManage && environments === undefined)) return <TeamEnvironmentsLoading />;
  if (!canManage) return <Empty variant="dashed">Only organization owners and admins can manage environments.</Empty>;

  return (
    <section className="flex min-w-0 flex-1 flex-col space-y-5" data-testid="organization-environments-section">
      {environments?.length ? (
        <>
          <div>
            <Button variant="outline" size="sm" className="cursor-pointer" onClick={() => setAdding(true)}>
              <Plus className="size-4" />Add environment
            </Button>
          </div>
          <div className="space-y-2">
            {environments.map((environment) => (
              <TeamEnvironmentRow
                key={environment._id}
                environment={environment}
                menuButton={(element) => { if (element) menuButtons.current.set(environment._id, element); else menuButtons.current.delete(environment._id); }}
                onNewCommand={() => void newCommand(environment)}
                onSpaces={() => setSpacesId(environment._id)}
                onRename={() => setToRename(environment)}
                onCleanup={() => setToClean(environment)}
                onDelete={() => setToDeleteId(environment._id)}
              />
            ))}
          </div>
        </>
      ) : (
        <EmptyState
          fill
          icon={HardDrive}
          title="No environments"
          description="Add an isolated machine the team's agents can run on, even when every laptop is offline."
          action={
            <Button variant="secondary" className="cursor-pointer" onClick={() => setAdding(true)}>
              <Plus className="size-4" />Add environment
            </Button>
          }
        />
      )}

      {/* Unmounted on close, so a create that finishes later can't show its command in the next Add. */}
      {adding && <AddTeamEnvironmentDialog organizationId={organizationId} open onOpenChange={setAdding} />}
      <EnrollCommandDialog enrollment={enrollment} onClose={() => setEnrollment(null)} />
      {spaces && <SpacesDialog key={spaces._id} environment={spaces} returnFocus={() => menuButtons.current.get(spaces._id)} onClose={() => setSpacesId(null)} />}
      <RenameEnvironmentDialog environment={toRename} onClose={() => setToRename(null)} />
      <WorktreeCleanupDialog environment={toClean} onClose={() => setToClean(null)} />
      {/* Keyed and unmounted with its row, so a typed confirmation never carries over to another row. */}
      {toDelete && (
        <DeleteEnvironmentDialog key={toDelete._id} environment={{ ...toDelete, team: { connected: toDelete.connected } }} onClose={() => setToDeleteId(null)} />
      )}
    </section>
  );
}
