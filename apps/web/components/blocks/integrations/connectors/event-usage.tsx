"use client";

import { eventPrices } from "@convoy/integrations";
import { useQuery } from "convex/react";
import { TriangleAlert } from "lucide-react";
import { InfoPopover } from "@/components/custom/info-popover";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";

/** How many events arrived this month for a connection or an automation, and what they cost. For an automation also why none arrive (docs/specs/connectors.md#what-events-cost). */
export function EventUsage({ className, ...of }: { className?: string } & ({ connectionId: Id<"connectorConnections"> } | { automationId: Id<"automations"> })) {
  const usage = useQuery(api.integrations.events.usage, { ...of, month: new Date().toISOString().slice(0, 7) });
  if (!usage) return null;
  const count = (
    <span className={cn("flex items-center gap-1 text-xs text-muted-foreground", className)}>
      {usage.events.toLocaleString("en")} {usage.events === 1 ? "event" : "events"} this month
      <InfoPopover label="About events">
        Composio’s free plan includes {eventPrices.free.toLocaleString("en")} of these events a month. On a paid plan, an extra event costs ${eventPrices.instant}, or ${eventPrices.timer} if Composio checks the service on a timer.
      </InfoPopover>
    </span>
  );
  if (!usage.error || !("automationId" in of)) return count;
  return (
    <>
      <p className="flex gap-2 text-sm text-warning-foreground">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
        {usage.error}
      </p>
      {count}
    </>
  );
}
