"use client";

import { useMemo } from "react";
import { useQueries } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConnectionInfo } from "@/convex/integrations/lib/validators";
import { actionTitle } from "@/lib/integrations/naming";
import { cn } from "@/lib/utils";
import { gatewayBrand, github } from "./presentation";
import { ServiceLogo, useLogoLook } from "./service-logo";

const brandOf = (provider: string) => (provider === "github" ? github : gatewayBrand(provider));

export function ServiceIcon({ provider, name }: { provider: string; name: string }) {
  const brand = brandOf(provider);
  const look = useLogoLook(brand ? undefined : provider);
  if (brand) return <brand.icon className={cn("size-3.5 shrink-0", brand.tint)} />;
  return (
    <span className="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm">
      <ServiceLogo slug={provider} name={name} look={look} large={false} compact />
    </span>
  );
}

/** Whether a service's icon is only a letter, because its logo can't be loaded. */
export const useHasNoLogo = (provider: string) => useLogoLook(brandOf(provider) ? undefined : provider) === null;

/** Undefined until the project's connections have loaded, and for one that isn't among them. `title` needs an operation. */
export function useConnectorTool(projectId: Id<"projects">, connectionId: string, operation?: string) {
  const queries = useMemo(() => ({
    connections: { query: api.integrations.connectors.list, args: { projectId } },
  }), [projectId]);
  const { connections }: { connections?: ConnectionInfo[] | Error } = useQueries(queries);
  const match = Array.isArray(connections) ? connections.find((item) => item.connectionId === connectionId) : undefined;
  const service = match && (brandOf(match.provider)?.name ?? match.service);
  if (!service) return;
  const { provider } = match;
  return { icon: <ServiceIcon provider={provider} name={service} />, service, title: operation ? actionTitle(operation, provider) : undefined };
}
