"use client";

import { eventPrices } from "@convoy/integrations";
import { useQuery } from "convex/react";
import { InfoPopover } from "@/components/custom/info-popover";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";

/** How many events arrived this month for a connection or an automation, and what they cost (docs/specs/connectors.md#what-events-cost). */
export function EventUsage({ className, ...of }: { className?: string } & ({ connectionId: Id<"connectorConnections"> } | { automationId: Id<"automations"> })) {
  const usage = useQuery(api.integrations.events.usage, { ...of, month: new Date().toISOString().slice(0, 7) });
  if (!usage) return null;
  return (
    <span className={cn("flex items-center gap-1 text-xs text-muted-foreground", className)}>
      {usage.events.toLocaleString("en")} {usage.events === 1 ? "event" : "events"} this month
      <InfoPopover label="About events">
        Composio’s free plan includes {eventPrices.free.toLocaleString("en")} of these events a month. On a paid plan, an extra event costs ${eventPrices.instant}, or ${eventPrices.timer} if Composio checks the service on a timer.
      </InfoPopover>
    </span>
  );
}
