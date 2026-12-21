"use client";

import { useId, useState } from "react";
import { useQuery } from "convex/react";
import { Check, ChevronDown, ChevronRight, Folder, Github, Plus, Plug, Search, Unplug } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, appRoute, useNavigation } from "@/lib/navigation";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { ConnectionDetail } from "./connection-detail";
import { availableServices, ServicePicker, ServiceShortcuts } from "./pickers";
import { group, Health, Mark, present, reference, row, SearchBox, type Account } from "./presentation";
import { ReferenceSetup, ReferenceSites } from "./reference";

type Props = { projectId: Id<"projects"> | null; organizationSlug: string; projectAlias: string; projectName?: string };
const filters = ["All connections", "Native viewing on", "Agent reads on"];

export function ConnectorsSection({ projectId, organizationSlug, projectAlias, projectName }: Props) {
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
  const choose = (item: Account) =>
    navigation.push(detail(item.connectionId, tab === "agent" && item.agent !== null ? "agent" : undefined));
  if (!projectId || !settings) return <Loading detail={id !== null} agent={tab === "agent"} />;
  const { sites } = settings;
  const accounts = settings.accounts.flatMap((item) => present(item, !!sites));
  const current = accounts.find((item) => item.connectionId === id);
  const results = accounts.filter(
    (item) =>
      [item.name, item.service.name, item.identity, ...item.resources].join(" ").toLowerCase().includes(query.trim().toLowerCase()) &&
      (filter === filters[0] || (filter === filters[1] ? item.native : item.agent))
  );
  const project = projectName ?? projectAlias;
  const close = () => show(null);
  const add = () => show("reference");
  const services = availableServices({
    count: accounts.filter((item) => item.service === reference).length,
    reference: sites ? add : undefined,
    github: () => {
      close();
      navigation.push(github);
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
        current ? (
          <ConnectionDetail
            key={current.connectionId}
            projectId={projectId}
            account={current}
            accounts={accounts}
            back={directory()}
            choose={choose}
            add={add}
            tab={tab}
            changeTab={(value) => navigation.replace(detail(current.connectionId, value === "agent" ? value : undefined))}
            disconnected={() => navigation.replace(directory())}
          >
            {current.service === reference && sites && <ReferenceSites projectId={projectId} sites={sites} account={current} />}
          </ConnectionDetail>
        ) : (
          <ConnectionEmpty
            services={services}
            icon={Unplug}
            title="Connection unavailable"
            description="This connection may have been disconnected or belong to another project."
          >
            <Button size="sm" variant="outline" asChild>
              <AppLink href={directory()}>Back to connections</AppLink>
            </Button>
            {addButton}
          </ConnectionEmpty>
        )
      ) : (
        <>
          <div className="mb-6 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="mb-1 truncate text-xs text-muted-foreground">{project} · Project</p>
              <h1 className="hidden text-2xl font-semibold tracking-tight md:block">Connections</h1>
            </div>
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
            <section className="mt-6">
              <h2 className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Folder className="size-3.5" />
                Project connections <span>{results.length}</span>
              </h2>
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
                    </div>
                    <span className="hidden w-36 text-xs text-muted-foreground sm:block">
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
            >
              <Button size="sm" variant="outline" onClick={() => navigation.replace(directory("", filters[0]))}>
                Clear filters
              </Button>
              {addButton}
            </ConnectionEmpty>
          ) : (
            <ConnectionEmpty
              services={services}
              icon={Plug}
              title="No project connections yet"
              description="Connect a service to bring its data into this project. You choose what Convoy can show and what agents can access."
            >
              {addButton}
            </ConnectionEmpty>
          )}
          {!sites && (
            <p className="mt-4 text-muted-foreground">
              Reference setup is unavailable. Check the deployment configuration and encryption key.
            </p>
          )}
          {results.length > 0 && (
            <AppLink href={github} className="mt-6 inline-flex items-center gap-2 text-muted-foreground hover:text-foreground">
              <Github className="size-4" />
              Manage GitHub repositories
              <ChevronRight className="size-4" />
            </AppLink>
          )}
        </>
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

function ConnectionEmpty({ icon: Icon, title, description, services, children }: {
  services: ReturnType<typeof availableServices>;
  icon: typeof Plug;
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="mt-6 flex flex-col items-center rounded-2xl border bg-gradient-to-b from-muted/30 to-transparent px-4 pt-7 pb-5 text-center sm:pt-10 sm:pb-8">
      <div aria-hidden className="relative mb-4 flex h-14 w-36 items-center justify-center">
        <div className="absolute inset-0 bg-[radial-gradient(currentColor_1px,transparent_1px)] bg-size-[8px_8px] text-muted-foreground/30 mask-radial-from-30%" />
        <div className="relative grid size-12 place-items-center rounded-2xl border bg-background shadow-sm ring-4 ring-muted/60">
          <Icon className="size-6 text-muted-foreground" strokeWidth={1.6} />
        </div>
      </div>
      <h2 id={heading} className="text-lg font-semibold tracking-tight">{title}</h2>
      <p className="mt-1.5 max-w-sm text-pretty leading-relaxed text-muted-foreground">{description}</p>
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2 max-sm:w-full max-sm:flex-col-reverse max-sm:[&>*]:h-10 max-sm:[&>*]:w-full">
        {children}
      </div>
      <ServiceShortcuts services={services} />
    </section>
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
