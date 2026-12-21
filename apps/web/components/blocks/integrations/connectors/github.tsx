import { useState } from "react";
import { useMutation } from "convex/react";
import { ArrowUpRight, Ellipsis, Github, LockKeyhole, Plus, Unplug } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { showConvexErrorToast } from "@/lib/errors";
import { type RouteTarget } from "@/lib/navigation";
import { IssuesSwitch, RepositoryRow, syncSummary } from "../github/github-connection";
import { YourGithubAccountSection } from "../github/linked-github-account";
import { repositoryCount, type IntegrationStatus } from "../github/use-integration-status";
import { DetailHeader, group, type Entry, type Service } from "./presentation";

type Connection = IntegrationStatus["connections"][number];
export type GithubAccount = Entry & { connections: Connection[] };

const PREFIX = "github-";
/** The installation a `?connection=` ID names, if it is a GitHub one. */
export function installationOf(connectionId: string | null): number | undefined {
  const id = connectionId?.startsWith(PREFIX) ? Number(connectionId.slice(PREFIX.length)) : NaN;
  return Number.isSafeInteger(id) ? id : undefined;
}

export const github: Service = {
  name: "GitHub",
  icon: Github,
  tint: "text-[#8197b7]",
  resourceLabel: "Repositories",
  summary: repositoryCount,
};

/** One row per App installation with links in this project, active or retained (docs/specs/connectors.md#github). */
export function presentGithub(status: IntegrationStatus | null): GithubAccount[] {
  const configured = status?.configured === true;
  const installations = new Map<number, Connection[]>();
  for (const connection of status?.connections ?? []) {
    installations.set(connection.installationId, [...(installations.get(connection.installationId) ?? []), connection]);
  }
  return [...installations].map(([installationId, connections]) => {
    const active = connections.filter((connection) => connection.status === "active");
    const sync = (state: string) => active.some((connection) => connection.repository.syncStatus === state);
    return {
      connectionId: `${PREFIX}${installationId}`,
      name: connections[0].accountLogin,
      service: github,
      identity: "App installation",
      resources: active.map(({ repository }) => `${repository.owner}/${repository.name}`),
      keywords: connections.map(({ repository }) => `${repository.owner}/${repository.name}`),
      native: active.length > 0,
      agent: null,
      health: !active.length
        ? "Disconnected"
        : !configured
          ? "Unavailable"
          : sync("error")
            ? "Sync failed"
            : sync("importing")
              ? "Importing"
              : "Connected",
      connections,
    };
  });
}

type Props = {
  projectId: Id<"projects">;
  status: IntegrationStatus;
  account: GithubAccount;
  accounts: Entry[];
  back: RouteTarget;
  /** This page with the directory's search and filter, for the OAuth round trips to return to. */
  self: RouteTarget;
  choose: (account: Entry) => void;
  start: (returnTo: RouteTarget) => void;
  connecting: boolean;
  showIssues: boolean;
  organizationSlug: string;
};

export function GithubDetail({ projectId, status, account, accounts, back, self, choose, start, connecting, showIssues, organizationSlug }: Props) {
  const disconnect = useMutation(api.integrations.github.core.disconnect);
  const [confirming, confirm] = useState(false);
  const { canManage, installUrl, configured } = status;
  // Setup needs the App; disconnecting and deleting are Convoy-only and work without it.
  const canSetup = configured && canManage;
  const active = account.connections.filter((connection) => connection.status === "active");
  const manage = installUrl && (
    <a className="flex items-center gap-1 hover:text-foreground" href={installUrl} target="_blank" rel="noreferrer">
      Manage on GitHub
      <ArrowUpRight className="size-3.5" />
    </a>
  );
  return (
    <>
      <DetailHeader
        back={back}
        account={account}
        accounts={accounts}
        choose={choose}
        add={() => start(back)}
        available={canSetup && !connecting}
        actions={
          canManage && active.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button className="self-start bg-background" variant="outline" size="icon-sm" aria-label="Connection actions">
                  <Ellipsis />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={() => confirm(true)}>
                  <Unplug />
                  Disconnect {account.name}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null
        }
      />
      {!configured && (
        <p className="mt-5 rounded-lg border border-warning/40 bg-warning-soft p-4 text-warning-foreground">
          GitHub isn’t set up on this deployment, so repositories don’t sync. A deployment operator needs to restore the GitHub App
          credentials. You can still disconnect repositories.
        </p>
      )}
      <section className="mt-6">
        <div className="mb-3 flex items-center justify-between gap-2 font-medium">
          <h2>
            Connected repositories <span className="ml-1 text-muted-foreground">{active.length}</span>
          </h2>
          {canSetup && (
            <Button size="sm" disabled={connecting} onClick={() => start(self)}>
              <Plus />
              Add repositories
            </Button>
          )}
        </div>
        {!active.length && <p className="mb-3 text-muted-foreground">No repositories connected. Add repositories to sync their pull requests and issues.</p>}
        <ul aria-label="Repositories" className={group}>
          {account.connections.map((connection) => (
            <RepositoryRow
              key={connection.repositoryLinkId}
              projectId={projectId}
              connection={connection}
              canManage={canManage}
              configured={configured}
            />
          ))}
        </ul>
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          <span className="mr-auto">{syncSummary(account.connections)}</span>
          {manage}
        </div>
        <p className="mt-4 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
          <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          Connected repositories are readable by every project member, including viewers.
        </p>
      </section>
      <section className="mt-7 border-t pt-6">
        <IssuesSwitch projectId={projectId} checked={showIssues} />
      </section>
      {configured && (
        <section className="mt-7 border-t pt-6">
          <YourGithubAccountSection organizationSlug={organizationSlug} returnTo={self} />
        </section>
      )}
      {confirming && (
        <ConfirmDialog
          open
          title={`Disconnect ${account.name}?`}
          text={`Pull requests from ${account.name} disappear from this project right away. Convoy keeps their metadata for 30 days, so reconnecting the same repositories brings them back. Other GitHub accounts and projects keep their access.`}
          onClose={() => confirm(false)}
          confirm={{
            label: "Disconnect",
            variant: "destructive",
            onClick: () =>
              Promise.all(active.map((link) => disconnect({ projectId, repositoryLinkId: link.repositoryLinkId }))).catch((error: unknown) =>
                showConvexErrorToast(error, "Could not disconnect GitHub")
              ),
          }}
        />
      )}
    </>
  );
}
