"use client";

import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Check, Loader2, MoreHorizontal, Unplug } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { showConvexErrorToast } from "@/lib/errors";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { EnvironmentDot, EnvironmentLoad } from "@/components/blocks/cli/environment-load";
import { DisconnectDialog, EnvironmentList, SpacesDialog } from "@/components/blocks/organization/settings/environments";
import { PROJECT_SETTINGS_SECTION_DESCRIPTIONS } from "@/components/blocks/project/settings/project-settings-config";

type AllowedEnvironment = FunctionReturnType<typeof api.cli.environments.listForProject>[number];

function presence({ enrolled, isOnline, lastSeenAt }: AllowedEnvironment) {
  if (isOnline) return { online: true, label: "Online" };
  if (!enrolled || lastSeenAt === undefined) return { online: false, label: "Waiting for the machine" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

function EnvironmentRow({ environment, projectId, actionButton, onConnect, onDisconnect, onSpaces, connecting, checking }: {
  environment: AllowedEnvironment;
  projectId: Id<"projects">;
  /** The menu button, or Connect while it isn't connected. */
  actionButton: (element: HTMLButtonElement | null) => void;
  onConnect: () => void;
  onDisconnect: () => void;
  onSpaces: () => void;
  connecting: boolean;
  /** Counting its running threads before the disconnect prompt opens. */
  checking: boolean;
}) {
  const { online, label } = presence(environment);
  return (
    <div className="flex min-w-0 items-center gap-3 px-4 py-3 max-sm:flex-wrap max-sm:gap-y-1">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <EnvironmentDot isOnline={online} level={environment.loadLevel} />
          <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {label}{!environment.connected ? " · Not connected" : !environment.enrolled ? " · Members see it once the machine enrolls" : ""}
        </span>
      </div>
      {online && <EnvironmentLoad.Button environmentId={environment._id} projectId={projectId} name={environment.name} level={environment.loadLevel} />}
      {environment.connected ? (
        <>
          {environment.enrolled && <Button variant="ghost" size="sm" className="shrink-0 cursor-pointer" onClick={onSpaces}>Workspaces</Button>}
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5" aria-hidden /><span className="max-sm:sr-only">Connected</span></span>
          {/* Not modal: a modal menu still closing under a dialog that goes first leaves the page unclickable. */}
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button ref={actionButton} variant="ghost" size="icon-sm" className="shrink-0 cursor-pointer" aria-label={`Environment options for ${environment.name}`} aria-busy={checking}>{checking ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem variant="destructive" onSelect={onDisconnect}><Unplug className="size-3.5" />Disconnect</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      ) : (
        <Button ref={actionButton} variant="secondary" size="sm" className="shrink-0 cursor-pointer" disabled={connecting} onClick={onConnect}>Connect</Button>
      )}
    </div>
  );
}

/**
 * Project settings → Environments: the team environments the organization allows here, and Connect. Connecting sets
 * nothing up; each member's workspace starts on first use. Spec: docs/specs/cli-team-environments.md
 */
export function ProjectEnvironmentsSection({ projectId, organizationId, organizationSlug }: {
  projectId: Id<"projects"> | null;
  organizationId: Id<"organizations"> | null;
  organizationSlug: string;
}) {
  const role = useQuery(api.organizations.members.getMyRole, organizationId ? { organizationId } : "skip");
  const canManageOrganizationEnvironments = hasOrgPermission(role, OrgPermission.ENVIRONMENTS_MANAGE);
  const environments = useQuery(api.cli.environments.listForProject, projectId ? { projectId } : "skip");
  const connect = useMutation(api.cli.environments.connectProject);
  const [connecting, setConnecting] = useState<Id<"environments"> | null>(null);
  // Each row's menu button or Connect, for the focus that goes with the prompt or with Connect itself.
  const actionButtons = useRef(new Map<Id<"environments">, HTMLButtonElement>());
  const justConnected = useRef<Id<"environments"> | null>(null);
  useEffect(() => {
    const id = justConnected.current;
    if (!id || !environments?.some((environment) => environment._id === id && environment.connected)) return;
    justConnected.current = null;
    // Only the focus Connect lost by going away; the user may be typing elsewhere by now.
    if (document.activeElement === document.body) actionButtons.current.get(id)?.focus();
  }, [environments]);
  // By id, so an open Workspaces follows a rename and closes when the environment goes.
  const [spacesId, setSpacesId] = useState<Id<"environments"> | null>(null);
  const convex = useConvex();
  const disconnect = useMutation(api.cli.environments.disconnectProject);
  const [toDisconnect, setToDisconnect] = useState<{ _id: Id<"environments">; projectId: Id<"projects">; running: number | null } | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const disconnectRow = environments?.find((environment) => environment._id === toDisconnect?._id && toDisconnect.projectId === projectId && environment.connected);
  // The prompt, or its count on the way, goes with the project's connection, so a reconnected one is asked about again.
  if (toDisconnect && !disconnectRow) setToDisconnect(null);
  const spaces = environments?.find((environment) => environment._id === spacesId && environment.connected && environment.enrolled);

  return (
    <section className="space-y-2" data-testid="project-environments-section">
      {/* The mobile settings header has no description, and Connect needs it: who sees a connected environment. */}
      {!!environments?.length && <p className="pb-2 text-sm text-muted-foreground md:hidden">{PROJECT_SETTINGS_SECTION_DESCRIPTIONS.environments}</p>}
      <EnvironmentList
        environments={environments}
        organizationId={canManageOrganizationEnvironments ? organizationId : null}
        organizationSlug={organizationSlug}
        projectId={projectId ?? undefined}
      >
        {(environment) => projectId && (
          <EnvironmentRow
            key={environment._id}
            environment={environment}
            projectId={projectId}
            actionButton={(element) => { if (element) actionButtons.current.set(environment._id, element); else actionButtons.current.delete(environment._id); }}
            connecting={connecting === environment._id}
            onSpaces={() => setSpacesId(environment._id)}
            checking={toDisconnect?._id === environment._id && toDisconnect.running === null}
            onDisconnect={() => {
              if (toDisconnect) return;
              const asked = { _id: environment._id, projectId, running: null };
              setToDisconnect(asked);
              convex.query(api.cli.environments.countRunningThreads, { environmentId: environment._id, projectId })
                .then((counts) => setToDisconnect((current) => current === asked ? { ...asked, running: counts[0]?.running ?? 0 } : current))
                .catch((error: unknown) => {
                  showConvexErrorToast(error, "Failed to check for running threads. Nothing was disconnected.");
                  setToDisconnect((current) => current === asked ? null : current);
                });
            }}
            onConnect={() => {
              setConnecting(environment._id);
              justConnected.current = environment._id;
              connect({ environmentId: environment._id, projectId })
                .then(() => toast.success(`${environment.name} connected`))
                .catch((error: unknown) => { if (justConnected.current === environment._id) justConnected.current = null; showConvexErrorToast(error, "Failed to connect"); })
                .finally(() => setConnecting(null));
            }}
          />
        )}
      </EnvironmentList>
      {!!environments?.length && (
        <p className="pt-2 text-xs text-muted-foreground">
          Each project on a machine gets its own workspaces, but network access isn&apos;t isolated: runs can reach services on the machine&apos;s network.
        </p>
      )}
      {disconnectRow && toDisconnect && toDisconnect.running !== null && projectId && (
        <DisconnectDialog
          title={`Disconnect ${disconnectRow.name}`}
          subject="Members of this project can no longer run agents on it."
          running={toDisconnect.running}
          busy={disconnecting}
          onConfirm={() => {
            setDisconnecting(true);
            disconnect({ environmentId: disconnectRow._id, projectId })
              .then(() => { toast.success(`${disconnectRow.name} disconnected`); setToDisconnect((current) => current?._id === disconnectRow._id ? null : current); })
              .catch((error: unknown) => showConvexErrorToast(error, "Failed to disconnect"))
              .finally(() => setDisconnecting(false));
          }}
          returnFocus={() => actionButtons.current.get(disconnectRow._id)}
          onClose={() => setToDisconnect(null)}
        />
      )}
      {spaces && projectId && <SpacesDialog key={spaces._id} environment={spaces} projectId={projectId} onClose={() => setSpacesId(null)} />}
    </section>
  );
}
