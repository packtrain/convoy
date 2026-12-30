"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ChevronRight, Plus, Plug, Search, Unplug } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute, useNavigation } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptySection, EmptyShortcut, EmptyState } from "@/components/custom/empty-state";
import { cn } from "@/lib/utils";
import { ConnectionDetail } from "./connection-detail";
import { availableServices, ServicePicker, targetOf, useCatalog, type Services } from "./pickers";
import { useGithubSetup } from "../github/github-connection";
import { GithubDetail, installationOf, presentGithub } from "./github";
import { GatewaySetup } from "./gateway-service";
import { group, Health, Mark, present, row, SearchBox, type Entry } from "./presentation";

type Props = { projectId: Id<"projects"> | null; organizationSlug: string; projectAlias: string; projectName?: string; showIssues?: boolean };

export function ConnectorsSection({ projectId, organizationSlug, projectAlias, projectName, showIssues = false }: Props) {
  const settings = useQuery(api.integrations.connectors.settings, projectId ? { projectId } : "skip");
  const navigation = useNavigation();
  const params = new URLSearchParams(navigation.location.search);
  const id = params.get("connection");
  const tab = params.get("tab");
  const query = params.get("q") ?? "";
  const [adding, setAdding] = useState(false);
  const github = appRoute.projectGithubIntegration(organizationSlug, projectAlias);
  const directory = (q = query) => appRoute.projectConnections(organizationSlug, projectAlias, { q });
  const detail = (connection: string, active?: string) =>
    appRoute.projectConnections(organizationSlug, projectAlias, {
      connection,
      tab: active,
      q: query,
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
  const wanted = params.get("service");
  const catalog = useCatalog(projectId, settings?.gateways ?? [], !!settings?.gateways?.length && (adding || (wanted !== null && !targetOf(wanted, null))));
  const connecting = targetOf(wanted, catalog.services);
  const githubSetup = wanted ? null : params.get("setup");
  const { status, start, connecting: startingGithub, picker } = useGithubSetup(projectId ?? undefined, githubSetup, leave, installationOf(id));
  if (!projectId || !settings || status === undefined) return <Loading detail={id !== null} agent={tab === "agent"} />;
  const { gateways } = settings;
  const repositories = presentGithub(status);
  const managed = settings.accounts.flatMap((item) => present(item) ?? []);
  const accounts: Entry[] = [...repositories, ...managed];
  const current = managed.find((item) => item.connectionId === id);
  const installation = repositories.find((item) => item.connectionId === id);
  const results = accounts.filter((item) =>
    [item.name, item.service.name, item.identity, ...item.resources, ...(item.keywords ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  );
  const project = projectName ?? projectAlias;
  const close = () => setAdding(false);
  const panel = (service: string, gateway?: string, write = false) =>
    appRoute.projectConnections(organizationSlug, projectAlias, {
      connection: id ?? undefined,
      tab: tab ?? undefined,
      q: query,
      service,
      gateway,
      access: write ? "write" : undefined,
    });
  const add = current && gateways ? (write?: boolean) => navigation.push(panel(current.provider, undefined, write)) : undefined;
  const services = availableServices({
    count: (provider) => managed.filter((item) => item.provider === provider).length,
    catalog: catalog.services,
    githubCount: repositories.length,
    gateway: gateways
      ? (service) => {
          close();
          navigation.push(panel(service));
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
    <Button size="sm" onClick={() => setAdding(true)}>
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
          />
        ) : (
          <ConnectionEmpty
            services={services}
            icon={Unplug}
            title="Connection unavailable"
            description="This connection may have been disconnected or belong to another workspace."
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
            <SearchBox label="Search connections" value={query} change={(value) => navigation.replace(directory(value))} />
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
                        {[item.service.name, item.identity].filter(Boolean).join(" · ")}
                      </div>
                      {item.via && <div className="truncate text-xs text-muted-foreground sm:hidden">{item.via}</div>}
                    </div>
                    <span className="hidden w-44 text-xs text-muted-foreground sm:block">
                      {item.via && <span className="block truncate">{item.via}</span>}
                      <span className="block truncate">{item.resourceName || item.service.summary(item.resources.length)}</span>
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
              description="Try another account or service name, or clear your search to see all connections."
              action={
                <>
                  <Button size="sm" variant="outline" onClick={() => navigation.replace(directory(""))}>
                    Clear search
                  </Button>
                  {addButton}
                </>
              }
            />
          ) : (
            <ConnectionEmpty
              services={services}
              icon={Plug}
              title="No workspace connections yet"
              description="Connect a service to bring its data into this workspace. You choose what Convoy can show and what agents can access."
              action={addButton}
            />
          )}
        </>
      )}
      {picker}
      {wanted !== null && !connecting && gateways && (gateways.length === 0 || catalog.services || catalog.error) && (
        <UnknownService error={catalog.error} retry={catalog.retry} close={leave} />
      )}
      {connecting && gateways && (
        <GatewaySetup
          key={connecting.id}
          service={connecting}
          projectId={projectId}
          project={project}
          gateways={gateways}
          connections={managed}
          initial={params.get("gateway")}
          initialWrite={params.get("access") === "write"}
          returned={{ setupId: params.get("setup"), state: params.get("state") }}
          remember={(gateway, write) => navigation.replace(panel(connecting.id, gateway, write))}
          close={leave}
          created={(connection) => navigation.replace(detail(connection))}
        />
      )}
      {adding && <ServicePicker project={project} services={services} catalog={gateways?.length ? catalog : null} close={close} />}
    </div>
  );
}

/** A panel's address that names nothing this project can connect. */
function UnknownService({ error, retry, close }: { error: string | null; retry: () => void; close: () => void }) {
  return (
    <ConfirmDialog
      open
      title={error ? "Couldn’t load this service" : "This service isn’t available"}
      text={error ?? "No gateway account of this workspace offers it. Choose another service in Add connection."}
      onClose={close}
      cancel={{ visible: error !== null }}
      confirm={error ? { label: "Try again", autoCloseOnClick: false, onClick: retry } : { label: "Close" }}
    />
  );
}

function ConnectionEmpty({ services, ...props }: React.ComponentProps<typeof EmptyState> & { services: Services }) {
  return (
    <EmptyState variant="panel" titleAs="h2" className="mt-6" {...props}>
      <EmptySection label="Quick connect">
        {services.slice(0, 2).map((service) => (
          <EmptyShortcut key={service.id} icon={service.icon} onClick={service.open}>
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
          <Skeleton className="h-8" />
        </>
      )}
      <div className="flex items-center justify-between">
        <Skeleton className="h-4 w-40" />
        {detail && !agent && <Skeleton className="h-7 w-24" />}
      </div>
      <div className={group}>
        {(detail ? (agent ? [1, 2, 3] : [1, 2]) : [1, 2, 3]).map((index) => (
          <div key={index} className={row}>
            {!agent && <Skeleton className={detail ? "size-4" : "size-9"} />}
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
