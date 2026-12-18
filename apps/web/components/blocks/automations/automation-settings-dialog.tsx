"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { Button } from "@/components/ui/button";
import { DialogFooter, TitledDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MAX_RUNS_PER_HOUR } from "@/convex/lib/contracts/automations";
import { showConvexErrorToast } from "@/lib/errors";

/** "Automation settings": the project's Runs per hour (docs/specs/automations.md#the-run-limit). */
export function AutomationSettingsDialog({
  projectId,
  runsPerHour,
  canChange,
  onClose,
}: {
  projectId: Id<"projects">;
  runsPerHour: number;
  canChange: boolean;
  onClose: () => void;
}) {
  const setRunLimit = useMutation(api.automations.core.setRunLimit);
  const [value, setValue] = useState(String(runsPerHour));
  const [saving, setSaving] = useState(false);
  const parsed = Number(value);
  const valid = Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_RUNS_PER_HOUR;

  const save = async () => {
    setSaving(true);
    try {
      await setRunLimit({ projectId, runsPerHour: parsed });
      onClose();
    } catch (error) {
      showConvexErrorToast(error, "Could not save the automation settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <TitledDialog open title="Automation settings" size="md" onClose={onClose}>
      <div className="space-y-2">
        <Label htmlFor="automation-runs-per-hour">Runs per hour</Label>
        <Input
          id="automation-runs-per-hour"
          type="number"
          min={1}
          max={MAX_RUNS_PER_HOUR}
          step={1}
          value={value}
          disabled={!canChange}
          aria-invalid={valid ? undefined : true}
          aria-describedby={valid ? undefined : "automation-runs-per-hour-error"}
          onChange={(event) => setValue(event.target.value)}
        />
        {/* The range shows whenever the value is out of it, so Save off always says why. */}
        {valid ? null : (
          <p id="automation-runs-per-hour-error" className="text-xs text-destructive">
            Enter a whole number from 1 to {MAX_RUNS_PER_HOUR.toLocaleString("en")}.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Each automation in the project counts its own runs. After that many runs in an hour, its next matching event pauses it, and the member it runs as is notified.
          {canChange ? null : " Only a project admin can change it."}
        </p>
      </div>
      <DialogFooter>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={!canChange || !valid || saving || parsed === runsPerHour} onClick={() => void save()}>
          Save
        </Button>
      </DialogFooter>
    </TitledDialog>
  );
}
