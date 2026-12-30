"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_RUNS_PER_HOUR } from "@/convex/lib/contracts/automations";
import { showConvexErrorToast } from "@/lib/errors";

export function RunLimitSkeleton() {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex-1 space-y-1">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-5 w-3/4" />
      </div>
      <Skeleton className="h-8 w-24" />
    </div>
  );
}

export function AutomationRunLimit({
  projectId,
  runsPerHour,
  canChange,
}: {
  projectId: Id<"projects">;
  runsPerHour: number;
  canChange: boolean;
}) {
  const setRunLimit = useMutation(api.automations.core.setRunLimit);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = draft ?? String(runsPerHour);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_RUNS_PER_HOUR;

  const save = async () => {
    if (!canChange || saving || draft === null || !valid) return;
    if (parsed === runsPerHour) {
      setDraft(null);
      return;
    }
    setSaving(true);
    try {
      await setRunLimit({ projectId, runsPerHour: parsed });
      setDraft(null);
    } catch (error) {
      showConvexErrorToast(error, "Could not save the automation settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-1">
        <Label htmlFor="automation-runs-per-hour">Runs per hour</Label>
        <p id="automation-limit-description" className="text-sm text-muted-foreground">
          Convoy pauses an automation if it exceeds this limit and notifies the member it runs as.
          {!canChange && " Only a workspace admin can change it."}
        </p>
        {!valid && (
          <p id="automation-limit-error" role="alert" className="text-xs text-destructive">
            Enter a whole number from 1 to {MAX_RUNS_PER_HOUR.toLocaleString("en")}.
          </p>
        )}
      </div>
      <Input
        id="automation-runs-per-hour"
        className="w-24 shrink-0 text-right"
        type="number"
        min={1}
        max={MAX_RUNS_PER_HOUR}
        value={value}
        disabled={!canChange || saving}
        aria-invalid={!valid}
        aria-describedby={valid ? "automation-limit-description" : "automation-limit-description automation-limit-error"}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key === "Escape") setDraft(null);
        }}
      />
    </div>
  );
}
