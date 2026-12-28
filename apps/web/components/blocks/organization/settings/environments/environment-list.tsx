"use client";

import { useState, type ReactNode } from "react";
import { HardDrive, Plus } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { Empty, EmptyState } from "@/components/custom/empty-state";
import { SearchInput } from "@/components/custom/search-input";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AppLink, appRoute } from "@/lib/navigation";
import { AddTeamEnvironmentDialog } from "./team-environment-dialogs";

export function EnvironmentList<Row extends { name: string }>({ environments, organizationId, projectId, organizationSlug, children }: {
  environments: Row[] | undefined;
  organizationId: Id<"organizations"> | null;
  projectId?: Id<"projects">;
  organizationSlug?: string;
  children: (environment: Row) => ReactNode;
}) {
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const query = search.trim().toLowerCase();
  const matches = environments?.filter(({ name }) => name.toLowerCase().includes(query));
  const empty = environments?.length === 0;
  const add = organizationId && (
    <Button variant={empty ? "default" : "outline"} className="shrink-0 cursor-pointer" onClick={() => setAdding(true)}>
      <Plus />Add environment
    </Button>
  );
  return (
    <>
      {empty ? (
        <EmptyState
          variant="panel"
          titleAs="h2"
          className="mt-6"
          icon={HardDrive}
          title="No environments"
          description={organizationId
            ? "Add a machine where team members can run agents in private workspaces."
            : "Ask an organization admin to allow this project to use a team machine."}
          action={(
            <>
              {add}
              {organizationId && organizationSlug && (
                <Button variant="outline" asChild>
                  <AppLink href={appRoute.organizationSettings(organizationSlug, "environments")}>Organization environments</AppLink>
                </Button>
              )}
            </>
          )}
        />
      ) : (
        <div className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <SearchInput
              aria-label="Search environments"
              placeholder="Search environments"
              className="sm:max-w-sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              showClearButton={!!search}
              onClear={() => setSearch("")}
            />
            {add}
          </div>
          <SettingsCatalogListFrame>
            {matches === undefined ? (
              <div role="status" aria-label="Loading environments" className="divide-y">
                {[0, 1].map((index) => (
                  <div key={index} className="flex flex-wrap items-center gap-3 px-4 py-3 max-sm:gap-y-1">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <Skeleton className="h-4 w-40 max-w-full" />
                      <Skeleton className="h-3 w-72 max-w-full" />
                      {/* Organization rows add the projects' connection states. */}
                      {!projectId && <Skeleton className="h-3 w-56 max-w-full" />}
                    </div>
                    {!projectId && <Skeleton className="h-7 w-24 max-sm:order-last max-sm:basis-full" />}
                    <Skeleton className={projectId ? "h-7 w-20" : "size-7"} />
                  </div>
                ))}
              </div>
            ) : matches.length ? matches.map(children) : <Empty>No matching environments</Empty>}
          </SettingsCatalogListFrame>
        </div>
      )}
      {adding && organizationId && (
        <AddTeamEnvironmentDialog organizationId={organizationId} initialProjectId={projectId} open onOpenChange={setAdding} />
      )}
    </>
  );
}
