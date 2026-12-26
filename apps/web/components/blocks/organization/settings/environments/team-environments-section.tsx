"use client";

import { useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Eraser, FolderCog, MoreHorizontal, Pencil, Terminal, Unplug, Users } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty } from "@/components/custom/empty-state";
import { DeleteEnvironmentDialog, RenameEnvironmentDialog, WorktreeCleanupDialog } from "@/components/blocks/user/settings/environments";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { CLI_TYPE_MAP } from "@/lib/cli-runtime-ui/registry";
import { showConvexErrorToast } from "@/lib/errors";
import { EnvironmentDot, EnvironmentLoad } from "@/components/blocks/cli/environment-load";
import { EnvironmentList } from "./environment-list";
import { EditProjectsDialog, EnrollCommandDialog, type Enrollment } from "./team-environment-dialogs";
import { SpacesDialog } from "./spaces-dialog";

type TeamEnvironment = FunctionReturnType<typeof api.cli.environments.listTeam>[number];

function presence({ enrolled, isOnline, lastSeenAt }: TeamEnvironment) {
  if (isOnline) return { online: true, label: "Online" };
  if (!enrolled || lastSeenAt === undefined) return { online: false, label: "Waiting for the machine" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

/** Which projects may use it, and which of them connected it: separate from any member's setup (OS-2690). */
function projectStates({ allProjects, projects }: TeamEnvironment) {
  const label = (project: TeamEnvironment["projects"][number]) => `${project.name} (${project.alias})`;
  const connected = projects.filter((project) => project.connected).map(label);
  if (allProjects) return ["All projects", `${connected.length} connected`, ...connected].join(" · ");
  if (!projects.length) return "No project";
  // The count first, so a cut-off line still says how many.
  return [`${connected.length} of ${projects.length} connected`, ...projects.map((project) => `${label(project)} ${project.connected ? "connected" : "not connected"}`)].join(" · ");
}

/** The machine's team default keys; nothing until it reports them. */
function keyState({ teamKeyRuntimes }: TeamEnvironment) {
  if (teamKeyRuntimes === undefined) return null;
  if (!teamKeyRuntimes.length) return "No team default key. On the machine, run convoy keys use <name> --team";
  return `Team default key for ${teamKeyRuntimes.map((runtime) => CLI_TYPE_MAP[runtime as keyof typeof CLI_TYPE_MAP] ?? runtime).join(", ")}`;
}

function TeamEnvironmentRow({ environment, menuButton, onNewCommand, onSpaces, onProjects, onRename, onCleanup, onDelete }: {
  environment: TeamEnvironment;
  menuButton: (element: HTMLButtonElement | null) => void;
  onNewCommand: () => void;
  onSpaces: () => void;
  onProjects: () => void;
  onRename: () => void;
  onCleanup: () => void;
  onDelete: () => void;
}) {
  const { online, label } = presence(environment);
  const keys = keyState(environment);
  const states = projectStates(environment);
  return (
    <div className="flex min-w-0 items-center gap-3 px-4 py-3 max-sm:flex-wrap max-sm:gap-y-1">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <EnvironmentDot isOnline={online} level={environment.loadLevel} />
          <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
        </span>
        {/* State first, so a narrow row cuts the hostname, not the state. */}
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {label}
          {environment.hostname && environment.hostname !== environment.name && ` · ${environment.hostname}`}
          {environment.createdByName && ` · Added by ${environment.createdByName}`}
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={states}>{states}</span>
        {keys && <span className="mt-0.5 block text-xs text-muted-foreground [overflow-wrap:anywhere]">{keys}</span>}
      </div>
      {online && <EnvironmentLoad.Button environmentId={environment._id} name={environment.name} level={environment.loadLevel} />}
      {/* Not modal: a modal menu still closing under a dialog that goes first leaves the page unclickable. */}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button ref={menuButton} variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`Environment options for ${environment.name}`}>
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          {!environment.connected && <DropdownMenuItem onSelect={onNewCommand}><Terminal className="size-3.5" />New command</DropdownMenuItem>}
          {environment.enrolled && <DropdownMenuItem onSelect={onSpaces}><Users className="size-3.5" />Workspaces</DropdownMenuItem>}
          <DropdownMenuItem onSelect={onProjects}><FolderCog className="size-3.5" />Edit projects</DropdownMenuItem>
          <DropdownMenuItem onSelect={onRename}><Pencil className="size-3.5" />Rename</DropdownMenuItem>
          <DropdownMenuItem onSelect={onCleanup}><Eraser className="size-3.5" />Worktree cleanup</DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onSelect={onDelete}><Unplug className="size-3.5" />Deregister</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Organization settings → Environments. Spec: docs/specs/cli-team-environments.md#organization-settings--environments */
export function TeamEnvironmentsSection({ organizationId }: { organizationId: Id<"organizations"> }) {
  const myRole = useQuery(api.organizations.members.getMyRole, { organizationId });
  const canManage = hasOrgPermission(myRole, OrgPermission.ENVIRONMENTS_MANAGE);
  const environments = useQuery(api.cli.environments.listTeam, canManage ? { organizationId } : "skip");
  const createEnrollmentToken = useMutation(api.cli.environments.createEnrollmentToken);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [toRename, setToRename] = useState<TeamEnvironment | null>(null);
  const [toClean, setToClean] = useState<TeamEnvironment | null>(null);
  // By id too, so an open Workspaces follows a rename and closes when the environment goes.
  const [spacesId, setSpacesId] = useState<Id<"environments"> | null>(null);
  const spaces = environments?.find((environment) => environment._id === spacesId);
  // A new object each time it opens, so a save that ends late never closes a later one.
  const [editing, setEditing] = useState<{ _id: Id<"environments"> } | null>(null);
  const toEdit = environments?.find((environment) => environment._id === editing?._id);
  // Each row's menu button, so closing Workspaces or Edit projects, opened from its menu, focuses it again.
  const menuButtons = useRef(new Map<Id<"environments">, HTMLButtonElement>());
  // By id, so an open Deregister dialog shows the live row and closes when it goes.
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

  if (myRole !== undefined && !canManage) return <Empty variant="dashed">Only organization owners and admins can manage environments.</Empty>;

  return (
    <section className="flex min-w-0 flex-1 flex-col space-y-5" data-testid="organization-environments-section">
      <EnvironmentList environments={environments} organizationId={canManage ? organizationId : null}>
        {(environment) => (
          <TeamEnvironmentRow
            key={environment._id}
            environment={environment}
            menuButton={(element) => { if (element) menuButtons.current.set(environment._id, element); else menuButtons.current.delete(environment._id); }}
            onNewCommand={() => void newCommand(environment)}
            onSpaces={() => setSpacesId(environment._id)}
            onProjects={() => setEditing({ _id: environment._id })}
            onRename={() => setToRename(environment)}
            onCleanup={() => setToClean(environment)}
            onDelete={() => setToDeleteId(environment._id)}
          />
        )}
      </EnvironmentList>
      <EnrollCommandDialog enrollment={enrollment} onClose={() => setEnrollment(null)} />
      {spaces && <SpacesDialog key={spaces._id} environment={spaces} returnFocus={() => menuButtons.current.get(spaces._id)} onClose={() => setSpacesId(null)} />}
      {toEdit && <EditProjectsDialog key={toEdit._id} organizationId={organizationId} environment={toEdit} returnFocus={() => menuButtons.current.get(toEdit._id)} onClose={() => setEditing((current) => current === editing ? null : current)} />}
      <RenameEnvironmentDialog environment={toRename} onClose={() => setToRename(null)} />
      <WorktreeCleanupDialog environment={toClean} onClose={() => setToClean(null)} />
      {/* Keyed and unmounted with its row, so a typed confirmation never carries over to another row. */}
      {toDelete && (
        <DeleteEnvironmentDialog key={toDelete._id} environment={{ ...toDelete, team: { connected: toDelete.connected } }} onClose={() => setToDeleteId(null)} />
      )}
    </section>
  );
}
