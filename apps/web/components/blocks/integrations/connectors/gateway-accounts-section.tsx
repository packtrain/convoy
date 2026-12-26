"use client";

import { useQuery } from "convex/react";
import { ChevronRight, Plus, Router } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/custom/empty-state";
import { SettingsPageHeader } from "@/components/custom/settings-layout";
import { hasOrgPermission, OrgPermission } from "@/lib/authz/permissions";
import { AppLink, appRoute, ORGANIZATION_SETTINGS_SECTION_DESCRIPTIONS, ORGANIZATION_SETTINGS_SECTION_LABELS, useNavigation } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { GatewayAccountForm } from "./gateway-account-form";
import { composio, group, Health, healthLabels, Mark, row } from "./presentation";

/** Organization settings → Gateway accounts. Spec: docs/specs/connectors.md#gateway-accounts */
export function GatewayAccountsSection({ organizationId, organizationSlug }: { organizationId: Id<"organizations">; organizationSlug: string }) {
  const role = useQuery(api.organizations.members.getMyRole, { organizationId });
  const canManage = hasOrgPermission(role, OrgPermission.GATEWAYS_MANAGE);
  const settings = useQuery(api.integrations.gateways.list, canManage ? { organizationId } : "skip");
  const navigation = useNavigation();
  const id = new URLSearchParams(navigation.location.search).get("account");
  const list = appRoute.organizationGateways(organizationSlug);

  if (role !== undefined && !canManage)
    return (
      <>
        <Header />
        <p className="text-sm text-muted-foreground">Only organization owners and admins can manage gateway accounts.</p>
      </>
    );
  if (!settings) return <Loading detail={id !== null} />;

  const account = settings.accounts.find((item) => item.gatewayAccountId === id);
  if (account || (id === "new" && settings.available))
    return (
      <GatewayAccountForm
        key={account?.gatewayAccountId ?? "new"}
        organizationId={organizationId}
        account={account}
        accounts={settings.accounts}
        back={list}
        connection={(projectAlias, connection) => appRoute.projectConnections(organizationSlug, projectAlias, { connection })}
        added={(created) => navigation.replace(appRoute.organizationGateways(organizationSlug, created))}
        removed={() => navigation.replace(list)}
      />
    );
  const add = (
    <Button size="sm" disabled={!settings.available} onClick={() => navigation.push(appRoute.organizationGateways(organizationSlug, "new"))}>
      <Plus />
      Add gateway account
    </Button>
  );
  return (
    <div className="min-w-0 text-sm">
      <div className="mb-6 flex items-start justify-between gap-3">
        <Header />
        {settings.accounts.length > 0 && add}
      </div>
      {!settings.available && (
        <p className="mb-6 text-muted-foreground">
          This deployment isn’t set up to add accounts or replace keys. You can still turn off access and disconnect accounts.
        </p>
      )}
      {id !== null && id !== "new" && <p className="mb-6 text-muted-foreground">That gateway account isn’t connected anymore.</p>}
      {settings.accounts.length > 0 ? (
        <div className={group}>
          {settings.accounts.map((item) => {
            const enabled = item.projects.filter((project) => project.enabled).length;
            return (
              <AppLink
                key={item.gatewayAccountId}
                href={appRoute.organizationGateways(organizationSlug, item.gatewayAccountId)}
                className={cn(row, "group py-2.5 hover:bg-muted/60")}
              >
                <Mark provider={composio} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{item.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    Composio · {enabled} {enabled === 1 ? "project" : "projects"}
                  </div>
                </div>
                <Health account={{ health: healthLabels[item.health] }} />
                <ChevronRight className="size-4 text-muted-foreground group-hover:text-foreground" />
              </AppLink>
            );
          })}
        </div>
      ) : (
        <EmptyState
          variant="panel"
          titleAs="h2"
          icon={Router}
          title="No gateway accounts yet"
          description="Add a Composio account, then choose which projects can connect services through it."
          action={add}
        />
      )}
    </div>
  );
}

function Header() {
  return (
    <SettingsPageHeader
      title={ORGANIZATION_SETTINGS_SECTION_LABELS.gateways}
      description={ORGANIZATION_SETTINGS_SECTION_DESCRIPTIONS.gateways}
      className="hidden md:block"
    />
  );
}

function Loading({ detail }: { detail: boolean }) {
  if (!detail)
    return (
      <div role="status" aria-label="Loading gateway accounts">
        <div className="mb-6 flex items-start justify-between gap-3">
          <Header />
          <Skeleton className="h-7 w-40" />
        </div>
        <div className={group}>
          {[1, 2].map((index) => (
            <div key={index} className={cn(row, "py-2.5")}>
              <Skeleton className="size-9 rounded-lg" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-36" />
              </div>
              <Skeleton className="h-4 w-20" />
            </div>
          ))}
        </div>
      </div>
    );
  return (
    <div role="status" aria-label="Loading gateway account">
      <Skeleton className="mb-5 h-4 w-48" />
      <div className="flex items-center gap-5 rounded-2xl border p-4 sm:p-7">
        <Skeleton className="size-14 rounded-2xl sm:size-20" />
        <div className="flex-1 space-y-2">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-3 w-20" />
        </div>
      </div>
      <div className="mt-7 space-y-5">
        {[1, 2].map((index) => (
          <div key={index} className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-9 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="mt-7 mb-3 h-4 w-28" />
      <div className={group}>
        {[1, 2, 3].map((index) => (
          <div key={index} className={cn(row, "h-12 py-0")}>
            <Skeleton className="h-4 w-32" />
            <Skeleton className="ml-auto h-5 w-9 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
