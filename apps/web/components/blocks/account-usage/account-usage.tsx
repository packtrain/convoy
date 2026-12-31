"use client";

import { useEffect, useState } from "react";
import { Clock, Info, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { CliAccountUsage } from "@/convex/lib/contracts/validators";
import { formatUsageLimitReset } from "@/lib/cli-stream-ui/usage-limit";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/format-relative-time";

function windowLabel(minutes: number | undefined, name: string): string {
  if (minutes === undefined) return `${name === "primary" ? "Primary" : "Secondary"} limit`;
  if (minutes === 10080) return "Weekly limit";
  if (minutes === 1440) return "Daily limit";
  if (minutes % 1440 === 0) return `${minutes / 1440}-day limit`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`;
  return `${minutes}-minute limit`;
}

function creditAmount(value: number | undefined, currency: string | undefined): string {
  if (value === undefined || !currency) return "unavailable";
  try {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
    const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(value / 10 ** digits);
  } catch {
    return "unavailable";
  }
}

function seenAgo(time: number | undefined): string {
  return time === undefined ? "at an unknown time" : formatRelativeTime(time).toLowerCase();
}

/** Codex reports carry no provider. */
const REGION_LABELS: Record<NonNullable<CliAccountUsage["provider"]> | "codex", string> = {
  "claude-code": "Claude account usage",
  antigravity: "Antigravity account usage",
  codex: "Codex account usage",
};

export function AccountUsage({ usage }: { usage: CliAccountUsage }) {
  const [now, setNow] = useState(usage.refreshedAt);
  useEffect(() => {
    const update = () => setNow(Date.now());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, []);

  // The thread's last seen limits, shown when the live lookup failed (docs/specs/cli-sdk-integration.md).
  const stale = usage.source === "last-reported";
  const seenTimes = usage.buckets.flatMap(bucket => bucket.windows.map(window => window.reportedAt));
  const knownTimes = seenTimes.filter(time => time !== undefined);
  const lastSeen = knownTimes.length > 0 ? Math.max(...knownTimes) : undefined;
  const seenPerRow = stale && new Set(seenTimes).size > 1;

  return (
    <section aria-label={REGION_LABELS[usage.provider ?? "codex"]} className="my-2 w-full space-y-4 rounded-xl border bg-muted/30 px-4 py-3.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Account usage</p>
        {stale ? (
          <Popover>
            <PopoverTrigger asChild>
              <Badge asChild variant="outline" className="cursor-pointer text-muted-foreground hover:text-foreground">
                <button type="button">
                  <Clock aria-hidden="true" />
                  {`Last seen ${seenAgo(lastSeen)}`}
                </button>
              </Badge>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto max-w-72 text-sm">
              {lastSeen === undefined ? "This thread saw these limits at an unknown time." : `This thread last saw these limits on ${formatAbsoluteTime(lastSeen)}.`} They may belong to a previous login.
            </PopoverContent>
          </Popover>
        ) : (
          <Popover>
            <PopoverTrigger asChild>
              <button type="button" aria-label="Account information" className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <Info className="size-3.5" aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)]">
              <p className="break-all">{usage.account}</p>
            </PopoverContent>
          </Popover>
        )}
      </div>
      {stale && (
        <div className="flex gap-2.5 rounded-lg bg-warning-soft px-3 py-2.5 text-sm">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <div className="space-y-0.5">
            <p className="font-medium text-warning-foreground">Live quota unavailable</p>
            {usage.detail && <p className="text-muted-foreground">{usage.detail}</p>}
          </div>
        </div>
      )}
      {usage.source === "unavailable" && <p className="text-sm text-muted-foreground">Account quota unavailable</p>}
      {!stale && usage.detail && <p className="text-sm text-muted-foreground">{usage.detail}</p>}
      {usage.buckets.map(bucket => (
        <div key={bucket.id} className="space-y-4">
          {(usage.provider === "antigravity" || (usage.provider !== "claude-code" && usage.buckets.length > 1)) && <p className="text-xs font-medium text-muted-foreground">{bucket.name ?? bucket.id}</p>}
          {bucket.windows.length === 0 && <p className="text-sm text-muted-foreground">Quota windows unavailable</p>}
          {bucket.windows.map(window => {
            const label = window.label ?? windowLabel(window.durationMinutes, window.name);
            const remaining = window.usedPercent === undefined ? undefined : Number((100 - window.usedPercent).toFixed(2));
            const resetDate = window.resetsAt === undefined ? undefined : new Date(window.resetsAt * 1000);
            const expired = window.resetsAt !== undefined && window.resetsAt * 1000 <= now;
            // agy leaves the reset out until the window's first use.
            const unused = usage.provider === "antigravity" && window.usedPercent === 0;
            const reset = window.resetsAt === undefined ? (unused ? "Not used yet" : undefined) : expired ? "Reset passed · Run /usage to refresh" : `Resets ${formatUsageLimitReset(window.resetsAt, now)}`;
            // Under the bar: the reset, unless it already stands in for a missing reading above.
            const notes = [remaining === undefined ? undefined : reset ?? "Reset time unavailable", window.isUsingOverage ? "Using extra usage" : undefined].filter(Boolean).join(" · ");
            return (
              <div key={window.name} className="-mx-4 border-t px-4 pt-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
                  <span className="font-medium">{label}</span>
                  {remaining !== undefined ? <span className="font-medium tabular-nums">{remaining}% left</span>
                    : reset ? <span className="text-muted-foreground" title={resetDate?.toLocaleString()}>{reset}</span>
                    : <span className="font-medium">Usage unavailable</span>}
                </div>
                {remaining !== undefined && (
                  <div role="progressbar" aria-label={`${bucket.name ?? bucket.id} · ${label}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={remaining} aria-valuetext={`${remaining}% remaining`} title={`${window.usedPercent}% used`} className="mt-2.5 h-2 overflow-hidden rounded-full bg-foreground/10">
                    <div className={`h-full rounded-full ${stale ? "bg-foreground/40" : "bg-foreground/80"}`} style={{ width: `${remaining}%` }} />
                  </div>
                )}
                {(notes || seenPerRow) && (
                  <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm text-muted-foreground">
                    <span title={remaining === undefined ? undefined : resetDate?.toLocaleString()}>{notes}</span>
                    {seenPerRow && <span title={window.reportedAt === undefined ? undefined : formatAbsoluteTime(window.reportedAt)}>Seen {seenAgo(window.reportedAt)}</span>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {usage.extraUsage && <div className="-mx-4 border-t px-4 pt-3 text-sm">
        <p className="font-medium">Extra usage {usage.extraUsage.enabled ? "enabled" : "disabled"}</p>
        <p className="mt-1 text-muted-foreground">{usage.extraUsage.usedPercent === undefined ? "Usage unavailable" : `${usage.extraUsage.usedPercent}% used`}</p>
        {(usage.extraUsage.monthlyLimit !== undefined || usage.extraUsage.usedCredits !== undefined) && <p className="mt-1 text-xs text-muted-foreground">
          Spent: {creditAmount(usage.extraUsage.usedCredits, usage.extraUsage.currency)} · Monthly limit: {creditAmount(usage.extraUsage.monthlyLimit, usage.extraUsage.currency)}
        </p>}
      </div>}
    </section>
  );
}
