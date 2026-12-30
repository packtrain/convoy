"use client";

import { useCallback, useEffect, useState } from "react";
import { useAction, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ExternalLink, LockKeyhole, RefreshCw, RotateCcw } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/custom/search-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import type { IntegrationStatus } from "./use-integration-status";

type Candidate = FunctionReturnType<typeof api.integrations.github.setup.listSetupRepositories>["repositories"][number];

/** Group the listed repositories under their owner, in listing order. */
function groupByOwner(repositories: Candidate[]): [string, Candidate[]][] {
  const groups = new Map<string, Candidate[]>();
  for (const repository of repositories) {
    const owner = repository.fullName.split("/")[0];
    groups.set(owner, [...(groups.get(owner) ?? []), repository]);
  }
  return [...groups];
}

/**
 * Choose the project's repositories: checked ones the admin's GitHub account
 * administers connect (GitHub rechecks each), and unchecked connected ones disconnect.
 * `installationId` limits the list and the changes to one App installation.
 */
export function RepositoryPickerDialog({
  setupId,
  installUrl,
  connections,
  installationId,
  onClose,
}: {
  setupId: Id<"integrationSetups">;
  installUrl: string | null;
  connections: IntegrationStatus["connections"];
  installationId?: number;
  onClose: () => void;
}) {
  const inScope = (item: { installationId: number }) => installationId === undefined || item.installationId === installationId;
  const listRepositories = useAction(api.integrations.github.setup.listSetupRepositories);
  const saveRepositories = useAction(api.integrations.github.setup.saveRepositories);
  const cancelSetup = useMutation(api.integrations.github.setup.cancelSetup);
  const active = connections.filter((connection) => connection.status === "active" && inScope(connection));
  const activeIds = new Set(active.map((connection) => connection.repository.providerRepositoryId));
  const [page, setRepositories] = useState<{ repositories: Candidate[]; installationIds: number[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Only what the user toggled: repositories to add, and the links they unchecked. A link that appears meanwhile stays.
  const [adds, setAdds] = useState<Set<number>>(() => new Set());
  const [removes, setRemoves] = useState<Set<Id<"integrationRepositoryLinks">>>(() => new Set());
  const [shareConsent, setShareConsent] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [query, setQuery] = useState("");

  // Follows every cursor (one per App installation page) and lists all at once, so a reload never shrinks the list.
  const fetchAll = useCallback(async () => {
    try {
      const all: Candidate[] = [];
      let cursor: string | undefined;
      let installationIds: number[] = [];
      do {
        const page = await listRepositories({ setupId, cursor, installationId });
        all.push(...page.repositories);
        installationIds = page.installationIds;
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      setRepositories({ repositories: all, installationIds });
    } catch (error) {
      setLoadError(getErrorMessage(error, "Could not load your GitHub repositories"));
    } finally {
      setLoading(false);
    }
  }, [installationId, listRepositories, setupId]);

  // One request chain at a time: Refresh and the focus reload wait until it settles.
  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    void fetchAll();
  }, [fetchAll]);

  useEffect(() => {
    void fetchAll();
  }, [fetchAll]);

  // Installing the App happens in a GitHub tab; coming back reloads the list.
  useEffect(() => {
    if (loading) return;
    const reload = () => load();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [load, loading]);

  // Connected repositories this GitHub account cannot see stay listed, so they can be removed.
  const listed = page && page.repositories.filter(inScope);
  const repositories = listed && [
    ...listed,
    ...active
      .filter((connection) => !listed.some((candidate) => candidate.providerRepositoryId === connection.repository.providerRepositoryId))
      .map(({ repository, installationId: installation }) => ({
        providerRepositoryId: repository.providerRepositoryId,
        installationId: installation,
        fullName: `${repository.owner}/${repository.name}`,
        isPrivate: repository.isPrivate,
        isAdmin: false,
      })),
  ];
  const empty = repositories?.length === 0;
  const showList = repositories === null ? !loadError : !empty;
  const shown = repositories?.filter((repository) => repository.fullName.toLowerCase().includes(query.trim().toLowerCase())) ?? [];

  const cancel = () => {
    cancelSetup({ setupId }).catch(() => {});
    onClose();
  };

  const linkOf = (id: number) => active.find((connection) => connection.repository.providerRepositoryId === id)?.repositoryLinkId;
  const isChecked = (id: number) => {
    const link = linkOf(id);
    return link ? !removes.has(link) : adds.has(id);
  };
  // Only repositories the latest listing still offers and the user administers.
  const added = [...adds].filter((id) => !activeIds.has(id) && listed?.some((candidate) => candidate.providerRepositoryId === id && candidate.isAdmin));
  const removed = active.filter((connection) => removes.has(connection.repositoryLinkId));
  const toggle = (id: number, checked: boolean) => {
    const link = linkOf(id);
    const change = <T,>(set: Set<T>, value: T, on: boolean) => {
      const next = new Set(set);
      if (on) next.add(value);
      else next.delete(value);
      return next;
    };
    if (link) setRemoves((current) => change(current, link, !checked));
    else setAdds((current) => change(current, id, checked));
  };

  const save = async () => {
    setConnecting(true);
    try {
      // One transaction: a failed connect leaves the removed repositories connected.
      await saveRepositories({
        setupId,
        providerRepositoryIds: added,
        removeRepositoryLinkIds: removed.map((connection) => connection.repositoryLinkId),
      });
      onClose();
    } catch (error) {
      setConnecting(false);
      showConvexErrorToast(error, "Could not save the repositories");
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !connecting && cancel()}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <DialogHeader>
          <DialogTitle>Choose repositories</DialogTitle>
          <DialogDescription>Pick the repositories whose pull requests this workspace shows.</DialogDescription>
        </DialogHeader>
        {repositories?.length ? (
          <SearchInput
            aria-label="Search repositories"
            placeholder="Search repositories…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        ) : null}
        {listed?.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {installationId !== undefined && !page?.installationIds.includes(installationId)
              ? "This GitHub account is no longer available to you. Add it again from Add connection → GitHub."
              : page?.installationIds.length === 0
                ? "The GitHub App isn’t installed on any GitHub account you can access. Install it to choose repositories."
                : "The GitHub App can’t see any repositories you can access. Give it access to more repositories on GitHub."}
          </p>
        ) : null}
        {showList ? (
          <div role="group" aria-label="Repositories" className="max-h-72 min-h-0 overflow-y-auto rounded-md border">
            {repositories === null && !loadError ? (
              <div className="space-y-2 p-3" aria-label="Loading repositories">
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-2/3" />
              </div>
            ) : null}
            {repositories?.length && !shown.length ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">No repositories match “{query.trim()}”</p>
            ) : null}
            {groupByOwner(shown).map(([owner, members]) => (
              <div key={owner} role="group" aria-label={owner}>
                <p className="sticky top-0 bg-background px-3 py-3 text-xs font-medium text-muted-foreground">{owner}</p>
                {members.map((repository) => {
                  const id = repository.providerRepositoryId;
                  const checked = isChecked(id);
                  // Connecting needs GitHub admin; removing an already connected repository does not.
                  const disabled = (!repository.isAdmin && !activeIds.has(id)) || connecting;
                  return (
                    <label
                      key={id}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-sm hover:bg-muted/50 has-disabled:cursor-not-allowed has-disabled:opacity-60",
                        checked && "bg-muted"
                      )}
                    >
                      <Checkbox checked={checked} disabled={disabled} onCheckedChange={(value) => toggle(id, value === true)} />
                      {repository.isPrivate ? <LockKeyhole className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : null}
                      <span className="min-w-0 flex-1 truncate">{repository.fullName}</span>
                      {!repository.isAdmin && !activeIds.has(id) ? (
                        <span className="text-xs text-muted-foreground">Needs admin access on GitHub</span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        ) : null}
        {loadError ? (
          <div className="flex items-center gap-2 text-sm text-destructive">
            {loadError}
            <Button variant="outline" size="sm" disabled={loading} onClick={() => load()}>
              <RotateCcw />
              Retry
            </Button>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {installUrl ? (
            <Button variant="outline" size="sm" asChild>
              <a href={installUrl} target="_blank" rel="noreferrer">
                <ExternalLink />
                Manage access on GitHub
              </a>
            </Button>
          ) : null}
          {repositories?.length ? (
            <Button
              variant="ghost"
              size="icon-sm"
              className="ml-auto"
              aria-label="Refresh"
              title="Refresh"
              disabled={loading}
              onClick={() => load()}
            >
              <RefreshCw />
            </Button>
          ) : null}
        </div>
        {added.length ? (
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <Checkbox checked={shareConsent} onCheckedChange={(checked) => setShareConsent(checked === true)} className="mt-0.5" />
            Every member of this workspace, including viewers, can read the selected repositories&apos; pull requests and diffs in Convoy.
          </label>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={connecting} onClick={cancel}>
            Cancel
          </Button>
          <Button
            disabled={(!added.length && !removed.length) || (added.length > 0 && !shareConsent) || connecting}
            onClick={() => void save()}
          >
            Save repositories
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
