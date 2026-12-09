"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { ArrowLeft } from "lucide-react";
import { AccountUsage } from "@/components/blocks/account-usage";
import type { CliAccountUsage } from "@/convex/lib/contracts/validators";
import { AppLink, routeTarget } from "@/lib/navigation";
import { cn } from "@/lib/utils";

type UsageWindow = CliAccountUsage["buckets"][number]["windows"][number];

const SCENARIOS = ["no reading", "two windows", "undated", "live"] as const;
type Scenario = (typeof SCENARIOS)[number];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Fixtures: the frozen fallback report built from thread.metadata.usageLimits, and one live report. */
function buildUsage(scenario: Scenario, now: number): CliAccountUsage {
  const fiveHourReset = Math.round((now + 2.6 * HOUR) / 1000);
  const weeklyReset = Math.round((now + 47 * HOUR) / 1000);
  const windows: Record<Scenario, UsageWindow[]> = {
    "no reading": [{ name: "weekly", label: "Weekly limit", resetsAt: weeklyReset, reportedAt: now - 2 * MINUTE }],
    "two windows": [
      { name: "5h", label: "5-hour limit", usedPercent: 38, resetsAt: fiveHourReset, reportedAt: now - 2 * MINUTE },
      { name: "weekly", label: "Weekly limit", usedPercent: 71, resetsAt: weeklyReset, reportedAt: now - 3 * HOUR, isUsingOverage: true },
    ],
    undated: [{ name: "weekly", label: "Weekly limit", usedPercent: 71, resetsAt: weeklyReset }],
    live: [
      { name: "five_hour", label: "5-hour limit", usedPercent: 38, resetsAt: fiveHourReset },
      { name: "weekly", label: "Weekly limit", usedPercent: 71, resetsAt: weeklyReset, isUsingOverage: true },
      { name: "weekly_opus", label: "Weekly Opus limit" },
    ],
  };
  if (scenario === "live") {
    return {
      provider: "claude-code",
      source: "reported",
      account: "gecko@example.com",
      refreshedAt: now,
      detail: "Claude may return cached data.",
      buckets: [{ id: "claude", windows: windows.live }],
      extraUsage: { enabled: true, usedPercent: 12 },
    };
  }
  return {
    provider: "claude-code",
    source: "last-reported",
    account: "Historical thread data; account unverified",
    refreshedAt: now,
    detail: "Subscription quota requires a Claude account login on this runner.",
    buckets: windows[scenario].map((window) => ({ id: window.name, windows: [window] })),
  };
}

function AccountUsageStalePlayground() {
  const [scenario, setScenario] = useState<Scenario>("no reading");
  const [now] = useState(() => Date.now());

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl space-y-8 px-4 py-8 sm:px-8 sm:py-12">
        <header className="space-y-4">
          <AppLink href={routeTarget("/playground")} className="inline-flex items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden="true" className="size-3.5" /> Playground
          </AppLink>
          <h1 className="text-2xl font-semibold">Account usage without a login</h1>
          <p className="text-sm leading-6 text-muted-foreground">
            The real <code>/usage</code> card on fixtures. With no Claude account login on the runner it falls back to the limits this thread last
            saw: a warning callout gives the reason and a badge in the corner says how old they are. Click the badge for the full date. Rows carry
            their own time only when windows disagree. The last option is a live report, for comparison.
          </p>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
            <span className="text-muted-foreground">report</span>
            <div className="flex rounded-md border border-border p-0.5">
              {SCENARIOS.map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setScenario(option)}
                  className={cn("rounded px-2 py-0.5", option === scenario ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {option}
                </button>
              ))}
            </div>
          </div>
        </header>

        <AccountUsage usage={buildUsage(scenario, now)} />
      </div>
    </main>
  );
}

// Fixture times come from Date.now(), so render on the client only.
export default dynamic(() => Promise.resolve(AccountUsageStalePlayground), { ssr: false });
