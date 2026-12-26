"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Check, ChevronDown, ChevronRight, Plus, Plug, Search, Unplug } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute, useNavigation } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptySection, EmptyShortcut, EmptyState } from "@/components/custom/empty-state";
import { cn } from "@/lib/utils";
import { ConnectionDetail } from "./connection-detail";
import { availableServices, ServicePicker, type Services } from "./pickers";
import { useGithubSetup } from "../github/github-connection";
import { GithubDetail, installationOf, presentGithub } from "./github";
import { GatewayResources, GatewaySetup } from "./gateway-service";
import { gatewayBrand, group, Health, Mark, present, reference, row, SearchBox, type Entry } from "./presentation";
import { ReferenceSetup, ReferenceSites } from "./reference";

type Props = { projectId: Id<"projects"> | null; organizationSlug: string; projectAlias: string; projectName?: string; showIssues?: boolean };
const filters = ["All connections", "Native viewing on", "Agent reads on"];

export function ConnectorsSection({ projectId, organizationSlug, projectAlias, projectName, showIssues = false }: Props) {
  const settings = useQuery(api.integrations.connectors.settings, projectId ? { projectId } : "skip");
  const navigation = useNavigation();
  const params = new URLSearchParams(navigation.location.search);
  const id = params.get("connection");
  const tab = params.get("tab");
  const query = params.get("q") ?? "";
  const filter = filters.find((label) => label === params.get("filter")) ?? filters[0];
  const [dialog, show] = useState<"catalog" | "reference" | null>(null);
  const github = appRoute.projectGithubIntegration(organizationSlug, projectAlias);
  const directory = (q = query, selected = filter) =>
    appRoute.projectConnections(organizationSlug, projectAlias, { q, filter: selected === filters[0] ? undefined : selected });
  const detail = (connection: string, active?: string) =>
    appRoute.projectConnections(organizationSlug, projectAlias, {
      connection,
      tab: active,
      q: query,
      filter: filter === filters[0] ? undefined : filter,
    });
  const choose = (item: Entry) =>
    navigation.push(
      detail(
        item.connectionId,
        (tab === "agent" && item.agent !== null) || (tab === "route" && item.via) ? tab : undefined
      )
    );
  // The picker closes back to the page it opened on.
  const leave = () => navigation.replace(id === null ? directory() : detail(id, tab ?? undefined));
  // A gateway service's panel lives in the URL, so a sign-in returns to it and Back reopens it on the same account.
  const connecting = gatewayBrand(params.get("service"));
  const githubSetup = connecting ? null : params.get("setup");
  const { status, start, connecting: startingGithub, picker } = useGithubSetup(projectId ?? undefined, githubSetup, leave, installationOf(id));
  if (!projectId || !settings || status === undefined) return <Loading detail={id !== null} agent={tab === "agent"} />;
  const { sites, gateways } = settings;
  const repositories = presentGithub(status);
  const references = settings.accounts.flatMap((item) => present(item, !!sites));
  const accounts: Entry[] = [...repositories, ...references];
  const current = references.find((item) => item.connectionId === id);
  const installation = repositories.find((item) => item.connectionId === id);
  const results = accounts.filter(
    (item) =>
      [item.name, item.service.name, item.identity, ...item.resources, ...(item.keywords ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === filters[0] || (filter === filters[1] ? item.native : item.agent))
  );
  const project = projectName ?? projectAlias;
  const close = () => show(null);
  const panel = (service: string, gateway?: string) =>
    appRoute.projectConnections(organizationSlug, projectAlias, {
      connection: id ?? undefined,
      tab: tab ?? undefined,
      q: query,
      filter: filter === filters[0] ? undefined : filter,
      service,
      gateway,
    });
  const another = gatewayBrand(current?.provider ?? null);
  const add = !another ? () => show("reference") : gateways ? () => navigation.push(panel(another.id)) : undefined;
  const services = availableServices({
    count: (service) => references.filter((item) => item.service === service).length,
    githubCount: repositories.length,
    reference: sites ? () => show("reference") : undefined,
    gateway: gateways
      ? ({ id }) => {
          close();
          navigation.push(panel(id));
        }
      : undefined,
    // GitHub's own page explains a deployment without the App, or a member who cannot manage it.
    github: () => {
      close();
      if (status?.configured && status.canManage) void start(directory());
      else navigation.push(github);
    },
  });
  const addButton = (
    <Button size="sm" onClick={() => show("catalog")}>
      <Plus />
      Add connection
    </Button>
  );
  return (
    <div className="min-w-0 text-sm">
      {id !== null ? (
        installation && status ? (
          <GithubDetail
            key={installation.connectionId}
            projectId={projectId}
            status={status}
            account={installation}
            accounts={accounts}
            back={directory()}
            self={detail(installation.connectionId)}
            choose={choose}
            start={(returnTo) => void start(returnTo)}
            connecting={startingGithub}
            showIssues={showIssues}
            organizationSlug={organizationSlug}
          />
        ) : current ? (
          <ConnectionDetail
            key={current.connectionId}
            projectId={projectId}
            account={current}
            accounts={accounts}
            back={directory()}
            choose={choose}
            add={add}
            tab={tab}
            changeTab={(value) => navigation.replace(detail(current.connectionId, value === "resources" ? undefined : value))}
            disconnected={() => navigation.replace(directory())}
          >
            {current.service === reference && sites && <ReferenceSites projectId={projectId} sites={sites} account={current} />}
            {another && <GatewayResources projectId={projectId} service={another} account={current} />}
          </ConnectionDetail>
        ) : (
          <ConnectionEmpty
            services={services}
            icon={Unplug}
            title="Connection unavailable"
            description="This connection may have been disconnected or belong to another project."
            action={
              <>
                <Button size="sm" variant="outline" asChild>
                  <AppLink href={directory()}>Back to connections</AppLink>
                </Button>
                {addButton}
              </>
            }
          />
        )
      ) : (
        <>
          <div className="mb-6 flex items-center justify-between gap-2">
            <h1 className="hidden text-2xl font-semibold tracking-tight md:block">Connections</h1>
            {results.length > 0 && addButton}
          </div>
          {accounts.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <div className="min-w-40 flex-1">
                <SearchBox label="Search connections" value={query} change={(value) => navigation.replace(directory(value))} />
              </div>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    {filter}
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {filters.map((label) => (
                    <DropdownMenuItem key={label} onSelect={() => navigation.replace(directory(query, label))}>
                      {label}
                      {filter === label && <Check className="ml-auto" />}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}
          {results.length > 0 ? (
            <section className="mt-6" aria-label="Connections">
              <div className={group}>
                {results.map((item) => (
                  <AppLink
                    key={item.connectionId}
                    href={detail(item.connectionId)}
                    className={cn(row, "group py-2.5 hover:bg-muted/60 max-sm:gap-2 max-sm:px-3")}
                  >
                    <Mark provider={item.service} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{item.name}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {item.service.name} · {item.identity}
                      </div>
                      {item.via && <div className="truncate text-xs text-muted-foreground sm:hidden">{item.via}</div>}
                    </div>
                    <span className="hidden w-44 text-xs text-muted-foreground sm:block">
                      {item.via && <span className="block truncate">{item.via}</span>}
                      {item.service.summary(item.resources.length)}
                    </span>
                    <span className="sm:w-24">
                      <Health account={item} />
                    </span>
                    <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground" />
                  </AppLink>
                ))}
              </div>
            </section>
          ) : accounts.length ? (
            <ConnectionEmpty
              services={services}
              icon={Search}
              title="No matching connections"
              description="Try another account or service name, or clear your filters to see all connections."
              action={
                <>
                  <Button size="sm" variant="outline" onClick={() => navigation.replace(directory("", filters[0]))}>
                    Clear filters
                  </Button>
                  {addButton}
                </>
              }
            />
          ) : (
            <ConnectionEmpty
              services={services}
              icon={Plug}
              title="No project connections yet"
              description="Connect a service to bring its data into this project. You choose what Convoy can show and what agents can access."
              action={addButton}
            />
          )}
        </>
      )}
      {picker}
      {connecting && gateways && (
        <GatewaySetup
          key={connecting.id}
          service={connecting}
          projectId={projectId}
          project={project}
          gateways={gateways}
          connections={references}
          initial={params.get("gateway")}
          returned={{ setupId: params.get("setup"), state: params.get("state") }}
          remember={(gateway) => navigation.replace(panel(connecting.id, gateway))}
          close={leave}
          created={(connection) => navigation.replace(detail(connection))}
        />
      )}
      {dialog === "catalog" && <ServicePicker project={project} services={services} close={close} />}
      {dialog === "reference" && sites && (
        <ReferenceSetup
          back={() => show("catalog")}
          sites={sites}
          projectId={projectId}
          close={close}
          created={(connection) => {
            close();
            navigation.push(detail(connection));
          }}
        />
      )}
    </div>
  );
}

function ConnectionEmpty({ services, ...props }: React.ComponentProps<typeof EmptyState> & { services: Services }) {
  return (
    <EmptyState variant="panel" titleAs="h2" className="mt-6" {...props}>
      <EmptySection label="Quick connect">
        {services.slice(0, 2).map((service) => (
          <EmptyShortcut key={service.name} icon={service.icon} onClick={service.open}>
            {service.name}
          </EmptyShortcut>
        ))}
      </EmptySection>
    </EmptyState>
  );
}

function Loading({ detail, agent }: { detail: boolean; agent: boolean }) {
  return (
    <div aria-label="Loading connections" role="status" className="space-y-5">
      {detail ? (
        <>
          <Skeleton className="h-7 w-56" />
          <div className="flex items-center gap-5 rounded-2xl border p-4 sm:p-7">
            <Skeleton className="size-14 rounded-2xl sm:size-20" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-7 w-2/3" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-3 w-20" />
            </div>
            <Skeleton className="size-7 self-start" />
          </div>
          <Skeleton className="h-9 w-44" />
        </>
      ) : (
        <>
          <div className="flex justify-between">
            <Skeleton className="h-12 w-36" />
            <Skeleton className="h-7 w-32" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-8 flex-1" />
            <Skeleton className="h-8 w-32" />
          </div>
        </>
      )}
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-40" />
        {detail && !agent && <Skeleton className="h-7 w-24" />}
      </div>
      <div className={group}>
        {(detail ? (agent ? [1] : [1, 2]) : [1, 2, 3]).map((index) => (
          <div key={index} className={row}>
            <Skeleton className={detail ? "size-4" : "size-9"} />
            <div className="flex-1 space-y-1">
              <Skeleton className="h-4 w-28" />
              {(!detail || agent) && <Skeleton className="h-3 w-36 max-w-full" />}
            </div>
            <Skeleton className={detail ? "h-5 w-10" : "h-4 w-16"} />
          </div>
        ))}
      </div>
      {detail && !agent && (
        <>
          <Skeleton className="h-4 w-24" />
          <div className="flex items-center justify-between rounded-xl border p-4">
            <Skeleton className="h-9 w-2/3" />
            <Skeleton className="h-5 w-10" />
          </div>
        </>
      )}
    </div>
  );
}
