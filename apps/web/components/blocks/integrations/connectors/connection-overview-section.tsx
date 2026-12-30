"use client";

import { useEffect, useState } from "react";
import { useConvex, useQuery } from "convex/react";
import { CircleAlert, Folder, Globe, Plug, Search } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConnectionOverview } from "@/convex/integrations/lib/validators";
import { SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/custom/empty-state";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { getMutationErrorMessage } from "@/lib/errors";
import { cn, getInitials } from "@/lib/utils";
import { catalogBrand, composio, gatewayBrand, github, group, Health, healthLabels, Mark, row, SearchBox } from "./presentation";

// By the container's width, not the screen's: beside the sidebar, a tablet leaves no room for the columns.
const grid = "@3xl:grid @3xl:grid-cols-[minmax(0,1fr)_9rem_12rem_6.5rem] @3xl:gap-3";
const any = "any";
const noFilters = { project: any, service: any, health: any };

/** Organization settings → Connections: read-only, for organization admins. Spec: docs/specs/connectors.md#organization-overview */
export function ConnectionOverviewSection({ organizationId }: { organizationId: Id<"organizations"> }) {
  const role = useQuery(api.organizations.members.getMyRole, { organizationId });
  const canReview = hasOrgPermission(role, OrgPermission.PROJECTS_MANAGE_ALL);
  const { rows, error, retry } = useOverview(canReview ? organizationId : null);
  const [query, search] = useState("");
  const [filters, filter] = useState(noFilters);

  if (role !== undefined && !canReview)
    return <p className="text-sm text-muted-foreground">Only organization owners and admins can review every workspace’s connections.</p>;
  if (rows === undefined) return <Loading />;
  if (rows === null)
    return (
      <EmptyState
        variant="panel"
        titleAs="h2"
        icon={CircleAlert}
        title="Couldn’t load connections"
        description={error}
        action={
          <Button size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        }
      />
    );
  if (rows.length === 0)
    return (
      <EmptyState
        variant="panel"
        titleAs="h2"
        icon={Plug}
        title="No workspace connections yet"
        description="Connections appear here when workspace admins add them in their workspace’s settings."
      />
    );

  const items = rows.map(present);
  const term = query.trim().toLowerCase();
  const results = items.filter(
    (item) =>
      (filters.project === any || filters.project === item.project.projectId) &&
      (filters.service === any || filters.service === item.service.name) &&
      (filters.health === any || filters.health === item.health) &&
      [item.name, item.service.name, item.project.name, item.project.alias, item.via, item.connectedBy?.name].join(" ").toLowerCase().includes(term)
  );
  const projects = new Map(items.map((item) => [item.project.projectId, item.project]));
  const choices = [
    { key: "project", title: "Workspace", all: "All workspaces", items: [...projects.values()].map((project) => ({ value: project.projectId as string, label: <ProjectName {...project} /> })) },
    { key: "service", title: "Service", all: "All services", items: distinct(items.map((item) => item.service.name)) },
    { key: "health", title: "Status", all: "Any status", items: distinct(items.map((item) => item.health)) },
  ] as const;
  return (
    <div className="@container min-w-0 text-sm">
      <div className="flex flex-wrap gap-2">
        <div className="min-w-48 flex-1 @max-3xl:basis-full">
          <SearchBox label="Search connections" value={query} change={search} />
        </div>
        {choices.map(({ key, title, all, items }) => (
          <SheetSelect
            key={key}
            title={title}
            triggerLabel={title}
            triggerClassName="max-w-44 max-sm:min-w-0 max-sm:flex-1 max-sm:text-xs *:data-[slot=select-value]:min-w-0"
            value={filters[key]}
            onValueChange={(value) => filter({ ...filters, [key]: value })}
            items={[{ value: any, label: all }, ...items]}
          />
        ))}
      </div>
      {[...projects.values()].map((project) => {
        const list = results.filter((item) => item.project.projectId === project.projectId);
        if (list.length === 0) return null;
        return (
          <section key={project.projectId} aria-label={`${project.name} (${project.alias})`} className="mt-7">
            <div className={cn("mb-2.5 text-xs font-medium text-muted-foreground @3xl:px-[17px]", grid)}>
              <h2 className="flex min-w-0 items-center gap-2">
                <Folder className="size-3.5 shrink-0" />
                <ProjectName {...project} />
                <span className="font-normal">{list.length}</span>
              </h2>
              <span aria-hidden className="hidden @3xl:block">Connected by</span>
              <span aria-hidden className="hidden @3xl:block">Route</span>
              <span aria-hidden className="hidden @3xl:block">Status</span>
            </div>
            <ul className={group}>
              {list.map((item) => {
                const person = item.connectedBy?.name ?? "Not recorded";
                return (
                  <li key={item.connectionId} className={cn(row, grid)}>
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <Mark provider={item.service} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium" title={item.name}>
                          {item.name}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {item.service.name}
                          <span className="@3xl:hidden"> · {item.via}</span>
                        </p>
                        <p className="truncate text-xs text-muted-foreground @3xl:hidden">Connected by: {person}</p>
                      </div>
                    </div>
                    <span className="hidden min-w-0 items-center gap-2 @3xl:flex">
                      <span className="sr-only">Connected by</span>
                      {item.connectedBy && (
                        <Avatar size="sm" aria-hidden>
                          <AvatarImage src={item.connectedBy.avatarUrl ?? undefined} alt="" />
                          <AvatarFallback>{getInitials(person)}</AvatarFallback>
                        </Avatar>
                      )}
                      <span className={cn("truncate", !item.connectedBy && "text-xs text-muted-foreground")} title={person}>
                        {person}
                      </span>
                    </span>
                    <span className="hidden truncate text-xs text-muted-foreground @3xl:block" title={item.via}>
                      <span className="sr-only">Route: </span>
                      {item.via}
                    </span>
                    <Health account={item} />
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {results.length === 0 && (
        <EmptyState
          variant="panel"
          titleAs="h2"
          className="mt-6"
          icon={Search}
          title="No matching connections"
          description="Try another name, or clear your filters to see every workspace’s connections."
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                search("");
                filter(noFilters);
              }}
            >
              Clear filters
            </Button>
          }
        />
      )}
    </div>
  );
}

function unlisted({ provider, service }: ConnectionOverview) {
  return service ? catalogBrand(provider, service) : { name: provider, icon: Globe, tint: "text-info" };
}

function present(item: ConnectionOverview) {
  return {
    ...item,
    service: item.provider === "github" ? github : (gatewayBrand(item.provider) ?? unlisted(item)),
    health: healthLabels[item.health],
    via: item.route ? `${composio.name} · ${item.route.name}` : "Direct",
  };
}

function distinct(values: string[]) {
  return [...new Set(values)].sort().map((value) => ({ value, label: value }));
}

/** With the alias, since two projects can share a name. */
function ProjectName({ name, alias }: ConnectionOverview["project"]) {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{name}</span>{" "}
      <span className="shrink-0 font-normal text-muted-foreground">{alias}</span>
    </span>
  );
}

type Loaded = { organizationId: Id<"organizations">; rows: ConnectionOverview[] | null; error?: string };

/** Read when the page opens, not subscribed: every repository sync in the organization would run it again. Null rows mean it failed. */
function useOverview(organizationId: Id<"organizations"> | null) {
  const convex = useConvex();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    const settle = (result: Omit<Loaded, "organizationId">) => !cancelled && setLoaded({ organizationId, ...result });
    convex
      .query(api.integrations.connectors.overview, { organizationId })
      // The reference connector's test connections stay out of the app; the CLI lists them.
      .then((rows) => settle({ rows: rows.filter((row) => !row.provider.startsWith("reference")) }))
      .catch((error: unknown) => settle({ rows: null, error: getMutationErrorMessage(error, "Check your connection, then try again.") }));
    return () => {
      cancelled = true;
    };
  }, [convex, organizationId, attempt]);
  function retry() {
    setLoaded(null);
    setAttempt((count) => count + 1);
  }
  const current = loaded?.organizationId === organizationId ? loaded : null;
  return { rows: current?.rows, error: current?.error, retry };
}

function Loading() {
  return (
    <div role="status" aria-label="Loading connections" className="@container">
      <div className="flex flex-wrap gap-2">
        <Skeleton className="h-8 min-w-48 flex-1 @max-3xl:basis-full" />
        {[1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-8 w-28 max-sm:flex-1" />
        ))}
      </div>
      {[2, 1].map((count) => (
        <div key={count} className="mt-7">
          <Skeleton className="mb-2.5 h-4 w-32 @3xl:ml-[17px]" />
          <div className={group}>
            {Array.from({ length: count }, (_, index) => (
              <div key={index} className={cn(row, grid)}>
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <Skeleton className="size-9 rounded-lg" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-3 w-20" />
                    <Skeleton className="h-3 w-32 @3xl:hidden" />
                  </div>
                </div>
                <Skeleton className="hidden h-6 w-24 @3xl:block" />
                <Skeleton className="hidden h-3 w-32 @3xl:block" />
                <Skeleton className="h-3 w-16" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
