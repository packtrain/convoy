"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Check, CircleHelp, Github, LockKeyhole, MoreHorizontal, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { api } from "@/convex/_generated/api";
import { errors } from "@/convex/integrations/github/errors";
import type { Id } from "@/convex/_generated/dataModel";
import { EmptyState } from "@/components/custom/empty-state";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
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
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { showConvexErrorToast } from "@/lib/errors";
import { appRoute, href, useNavigation, type RouteTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { useLeavingForSignIn, YourGithubAccountSection } from "./linked-github-account";
import { RepositoryPickerDialog } from "./repository-picker-dialog";
import { repositoryCount, syncErrorText, useIntegrationStatus, type IntegrationStatus } from "./use-integration-status";

type Connection = IntegrationStatus["connections"][number];

/** One card per GitHub account (organization or user) the App is installed on. */
function groupByAccount(connections: Connection[]): { account: string; connections: Connection[] }[] {
  const groups = new Map<string, Connection[]>();
  for (const connection of connections) {
    groups.set(connection.accountLogin, [...(groups.get(connection.accountLogin) ?? []), connection]);
  }
  return [...groups].map(([account, members]) => ({ account, connections: members }));
}

type GithubConnectionProps = { projectId: Id<"projects"> | undefined; organizationSlug: string; projectAlias: string };

/**
 * The project's GitHub status, `start` (leaves for GitHub's authorization, then back to `returnTo`), and the
 * repository picker once a returned `setupId` is authorized, limited to `installationId` if set. `leave` drops the setup from the URL.
 */
export function useGithubSetup(projectId: Id<"projects"> | undefined, setupId: string | null, leave: () => void, installationId?: number) {
  const status = useIntegrationStatus(projectId, setupId ?? undefined);
  const beginSetup = useMutation(api.integrations.github.setup.beginSetup);
  const [connecting, setConnecting] = useLeavingForSignIn();
  // Set once the picker closes on purpose, so its own setup deletion is not reported as expiry.
  const closedSetup = useRef(false);
  const setupExpired = Boolean(setupId && status && !status.setup);

  useEffect(() => {
    if (!setupExpired || closedSetup.current) return;
    closedSetup.current = true;
    toast.error(errors.SETUP_EXPIRED);
    leave();
  }, [leave, setupExpired]);

  // Every add, manage, and reconnect goes through GitHub's authorization, then the picker.
  const start = async (returnTo?: RouteTarget) => {
    if (!projectId) return;
    setConnecting(true);
    try {
      const { authorizeUrl } = await beginSetup(returnTo ? { projectId, returnTo: href(returnTo) } : { projectId });
      window.location.assign(authorizeUrl);
    } catch (error) {
      setConnecting(false);
      showConvexErrorToast(error, "Could not start the GitHub connection");
    }
  };
  const picker =
    status?.setup?.status === "authorized" ? (
      <RepositoryPickerDialog
        setupId={status.setup.setupId}
        installUrl={status.installUrl}
        connections={status.connections}
        installationId={installationId}
        onClose={() => {
          closedSetup.current = true;
          leave();
        }}
      />
    ) : null;
  return { status, start, connecting, picker };
}

/** The GitHub settings card: connected accounts, their repositories, and the connect flow. */
export function GithubConnection({ projectId, organizationSlug, projectAlias }: GithubConnectionProps) {
  const navigation = useNavigation();
  const setupId = new URLSearchParams(navigation.location.search).get("setup");
  const leave = useCallback(
    () => navigation.replace(appRoute.projectGithubIntegration(organizationSlug, projectAlias)),
    [navigation, organizationSlug, projectAlias]
  );
  const { status, start, connecting, picker } = useGithubSetup(projectId, setupId, leave);
  const startConnect = () => void start();
  const disconnect = useMutation(api.integrations.github.core.disconnect);
  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null);

  if (status === undefined || !projectId) {
    return <Skeleton className="h-20 w-full rounded-lg" aria-label="Loading integrations" />;
  }
  if (status === null) {
    return null;
  }
  if (!status.configured) {
    return (
      <EmptyState
        fill
        icon={Github}
        title="GitHub isn't set up on this deployment"
        description="A deployment operator needs to add the GitHub App credentials before workspaces can connect repositories."
      />
    );
  }

  const accounts = groupByAccount(status.connections);
  const disconnecting = accounts.find((group) => group.account === confirmDisconnect);

  return (
    <div className="flex flex-1 flex-col space-y-4">
      <section aria-labelledby="connected-organizations-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 id="connected-organizations-heading" className="text-sm font-medium">
            Connected organizations
          </h3>
          {status.canManage ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Add organization"
              title="Add organization"
              disabled={connecting}
              onClick={startConnect}
            >
              <Plus />
            </Button>
          ) : null}
        </div>
        {accounts.length ? (
          accounts.map((group) => (
            <AccountCard
              key={group.account}
              projectId={projectId}
              account={group.account}
              connections={group.connections}
              canManage={status.canManage}
              connecting={connecting}
              onManage={startConnect}
              onDisconnect={() => setConfirmDisconnect(group.account)}
            />
          ))
        ) : (
          <div className="flex items-center gap-3 rounded-lg border p-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">No repository connected</p>
              <p className="mt-1 text-xs text-muted-foreground">Connect repositories to browse their pull requests here.</p>
            </div>
            {status.canManage ? (
              <Button variant="outline" size="settings" disabled={connecting} onClick={startConnect}>
                Connect GitHub
              </Button>
            ) : null}
          </div>
        )}
      </section>

      <p className="flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        Connected repositories are readable by every workspace member, including viewers.
        {status.canManage ? " Only workspace admins can manage this connection." : " Ask a workspace admin to manage this connection."}
      </p>

      <YourGithubAccountSection organizationSlug={organizationSlug} returnTo={appRoute.projectGithubIntegration(organizationSlug, projectAlias)} />

      {picker}

      <AlertDialog open={Boolean(disconnecting)} onOpenChange={(open) => !open && setConfirmDisconnect(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {confirmDisconnect}?</AlertDialogTitle>
            <AlertDialogDescription>
              Pull requests from {confirmDisconnect} disappear from this workspace right away. Convoy keeps their metadata for 30 days, so
              reconnecting the same repositories before then brings them back. After 30 days, or sooner with Delete now, it is deleted. Other organizations and
              workspaces keep their access.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                const links = disconnecting?.connections.filter((connection) => connection.status === "active") ?? [];
                Promise.all(links.map((link) => disconnect({ projectId, repositoryLinkId: link.repositoryLinkId }))).catch(
                  (error: unknown) => showConvexErrorToast(error, "Could not disconnect GitHub")
                );
              }}
            >
              Disconnect
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function AccountCard({
  projectId,
  account,
  connections,
  canManage,
  connecting,
  onManage,
  onDisconnect,
}: {
  projectId: Id<"projects">;
  account: string;
  connections: Connection[];
  canManage: boolean;
  connecting: boolean;
  onManage: () => void;
  onDisconnect: () => void;
}) {
  const active = connections.filter((connection) => connection.status === "active");
  const importing = active.filter((connection) => connection.repository.syncStatus === "importing");
  const failed = active.some((connection) => connection.repository.syncStatus === "error");

  const [dot, state] = !active.length
    ? ["bg-muted-foreground", "Disconnected"]
    : failed
      ? ["bg-amber-500", "Sync failed"]
      : importing.length
        ? ["bg-amber-500", "Importing pull requests…"]
        : ["bg-success", "Pull requests synced"];

  return (
    <section aria-label={`${account} organization`} className="overflow-hidden rounded-lg border">
      <div className="flex items-center gap-3 p-4">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-semibold" aria-hidden="true">
          {account[0]?.toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{account}</p>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden="true" />
            {state}
            {active.length ? <span>· {repositoryCount(active.length)}</span> : null}
          </p>
        </div>
        {canManage && !active.length ? (
          <Button variant="outline" size="settings" disabled={connecting} onClick={onManage}>
            Reconnect GitHub
          </Button>
        ) : null}
        {canManage && active.length ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`${account} actions`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuItem disabled={connecting} onSelect={onManage}>
                Manage repositories
              </DropdownMenuItem>
              <DropdownMenuItem className="text-destructive" onSelect={onDisconnect}>
                Disconnect {account}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
      <ul className="divide-y border-y">
        {connections.map((connection) => (
          <RepositoryRow key={connection.repositoryLinkId} projectId={projectId} connection={connection} canManage={canManage} />
        ))}
      </ul>
      <p className="px-4 py-3 text-xs text-muted-foreground">{syncSummary(connections)}</p>
    </section>
  );
}

/** One account's sync line: its least recently synced repository, the import progress, or the retention date. */
export function syncSummary(connections: Connection[]): string {
  const active = connections.filter((connection) => connection.status === "active");
  const synced = active.map((connection) => connection.repository.lastSuccessAt);
  const oldestSync = synced.every((at) => at !== undefined) && synced.length ? Math.min(...(synced as number[])) : null;
  const retainedUntil = Math.min(...connections.map((connection) => connection.deleteAfter ?? Infinity));
  if (!active.length)
    return `Pull requests are hidden.${Number.isFinite(retainedUntil) ? ` They'll be deleted on ${new Date(retainedUntil).toLocaleDateString()} unless you reconnect.` : ""}`;
  if (oldestSync !== null) return `PR metadata last synced ${formatDistanceToNow(oldestSync, { addSuffix: true })}`;
  const importing = active.filter((connection) => connection.repository.syncStatus === "importing");
  if (!importing.length) return "Sync failed before the first import finished";
  const imported = importing.reduce((sum, connection) => sum + (connection.repository.importedCount ?? 0), 0);
  return `Importing open pull requests… ${imported} so far`;
}

/** `configured` false hides what needs the GitHub App (Sync again, the synced check); disconnect and Delete now stay. */
export function RepositoryRow({
  projectId,
  connection,
  canManage,
  configured = true,
}: {
  projectId: Id<"projects">;
  connection: Connection;
  canManage: boolean;
  configured?: boolean;
}) {
  const retrySync = useMutation(api.integrations.github.core.retrySync);
  const deleteRetained = useMutation(api.integrations.github.core.deleteRetained);
  const disconnect = useMutation(api.integrations.github.core.disconnect);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const { repository } = connection;
  const fullName = `${repository.owner}/${repository.name}`;
  const active = connection.status === "active";
  const detail = !active
    ? null
    : repository.syncStatus === "error"
      ? `${syncErrorText(repository)}. Showing the last synced pull requests.`
      : repository.syncStatus === "importing"
        ? `Importing… ${repository.importedCount ?? 0} so far`
        : null;
  return (
    <li className="flex items-center gap-3 px-4 py-3">
      {repository.isPrivate ? (
        <LockKeyhole className="size-3.5 shrink-0 text-muted-foreground" aria-label="Private repository" role="img" />
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <a href={repository.htmlUrl} target="_blank" rel="noreferrer" className="truncate text-sm hover:underline">
            {fullName}
          </a>
          {active ? null : <Badge variant="secondary">Disconnected</Badge>}
        </div>
        {detail ? <p className="mt-1 text-xs text-muted-foreground">{detail}</p> : null}
      </div>
      {!active && connection.deleteAfter ? (
        <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          Will be deleted on {new Date(connection.deleteAfter).toLocaleDateString()}
          <RetentionHelp repository={fullName} deleteAfter={connection.deleteAfter} reason={connection.error} />
        </span>
      ) : null}
      {active && repository.syncStatus === "error" && canManage && configured ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            retrySync({ projectId, repositoryLinkId: connection.repositoryLinkId }).catch((error: unknown) =>
              showConvexErrorToast(error, "Could not restart the sync")
            )
          }
        >
          Sync again
        </Button>
      ) : null}
      {active && repository.syncStatus !== "error" && configured ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span tabIndex={0} role="img" aria-label="Connected" className="shrink-0 text-muted-foreground">
              <Check className="size-3.5" />
            </span>
          </TooltipTrigger>
          <TooltipContent>Connected. Pull request changes on GitHub show up here automatically.</TooltipContent>
        </Tooltip>
      ) : null}
      {active && canManage ? (
        <>
          {/* Removing is a Convoy-only change, so it works without GitHub access to the repository. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={`${fullName} actions`} className="text-muted-foreground">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuItem className="text-destructive" onSelect={() => setConfirmDisconnect(true)}>
                Disconnect repository
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Disconnect {fullName}?</AlertDialogTitle>
                <AlertDialogDescription>
                  Its pull requests disappear from this workspace right away. Convoy keeps their metadata for 30 days, so reconnecting it
                  before then brings them back. After 30 days, or sooner with Delete now, it is deleted. Other workspaces keep their access.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() =>
                    disconnect({ projectId, repositoryLinkId: connection.repositoryLinkId }).catch((error: unknown) =>
                      showConvexErrorToast(error, "Could not disconnect the repository")
                    )
                  }
                >
                  Disconnect
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      ) : null}
      {!active && canManage ? (
        <>
          <Button variant="outline" size="xs" aria-label={`Delete ${fullName} now`} onClick={() => setConfirmDelete(true)}>
            Delete now
          </Button>
          <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Delete {fullName} now?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  Its pull requests are deleted from this workspace now instead of after 30 days. Connecting it again later imports them from
                  GitHub. Other workspaces that connect it keep their access.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() =>
                    deleteRetained({ projectId, repositoryLinkId: connection.repositoryLinkId }).catch((error: unknown) =>
                      showConvexErrorToast(error, "Could not delete the pull requests")
                    )
                  }
                >
                  Delete now
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      ) : null}
    </li>
  );
}

function RetentionHelp({ repository, deleteAfter, reason }: { repository: string; deleteAfter: number; reason?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`About deleting ${repository}`} className="size-5 text-muted-foreground">
          <CircleHelp className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 text-xs text-muted-foreground">
        {reason ? `${reason}. ` : null}After a disconnect, Convoy hides this repository&apos;s pull requests and keeps them for 30 days, so reconnecting it brings them
        back. On {new Date(deleteAfter).toLocaleDateString()} they are deleted. Delete now removes them sooner.
      </PopoverContent>
    </Popover>
  );
}

/** Turns the Issues page and sidebar link on for the project (docs/specs/github-issues.md#turning-issues-on). */
export function IssuesSwitch({ projectId, checked }: { projectId: Id<"projects"> | undefined; checked: boolean }) {
  const canManage = useIntegrationStatus(projectId)?.canManage === true;
  const update = useMutation(api.projects.core.update);
  const [isSaving, setIsSaving] = useState(false);
  const handleChange = async (showIssues: boolean) => {
    if (!projectId) return;
    setIsSaving(true);
    try {
      await update({ id: projectId, showIssues });
    } catch (error) {
      showConvexErrorToast(error, "Failed to save");
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-1">
        <Label>Show Issues</Label>
        <p className="text-sm text-muted-foreground">Adds an Issues page to the workspace sidebar for the connected repositories&apos; GitHub issues.</p>
      </div>
      <Switch
        aria-label="Show Issues"
        checked={checked}
        onCheckedChange={(value) => void handleChange(value)}
        disabled={!canManage || isSaving}
        className="shrink-0 cursor-pointer"
      />
    </div>
  );
}
