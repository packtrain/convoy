"use client";

import { useState } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { DialogFooter, TitledDialog } from "@/components/ui/dialog";
import { WorkingDirectorySelector } from "@/components/blocks/thread/working-directory-selector";
import { defaultWorkingDirectory } from "@/lib/threads/draft-flow";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { isOwnTarget } from "@/components/blocks/thread/stored-thread-composer";
import { useRecurrenceMutations, type RunTarget } from "./use-recurrence-mutations";

/** The caller's own profile and path, prefilled as the new-thread composer prefills until they pick. */
function useRunTarget(projectId: Id<"projects">) {
  const { profiles, isLoading } = useCliProfiles(projectId);
  const [picked, setPicked] = useState<{ profileId: string; pathId: string } | null>(null);
  const value = picked ?? defaultWorkingDirectory(profiles);
  const target: RunTarget | null = isOwnTarget(value, profiles) ? { profileId: value.profileId as Id<"cliProfiles">, pathId: value.pathId } : null;
  const selector = (
    <WorkingDirectorySelector
      profiles={profiles}
      profileId={value.profileId}
      pathId={value.pathId}
      onChange={(profileId, pathId) => setPicked({ profileId, pathId })}
      disabled={isLoading}
      projectId={projectId}
    />
  );
  return { target, selector, noProfiles: !isLoading && profiles.length === 0 };
}

const EXPLAINER = "This occurrence runs as you, on your machine. The repeat keeps its Acting user and profile.";
const NO_PROFILES = "Connect a CLI profile in this project to run it.";

/** "Run on your machine", in the Repeat popup's footer: Run now for a member who is not the Acting user. */
export function RunOnMachinePicker({
  projectId,
  busy,
  onRun,
  onCancel,
}: {
  projectId: Id<"projects">;
  busy: boolean;
  onRun: (target: RunTarget) => void;
  onCancel: () => void;
}) {
  const { target, selector, noProfiles } = useRunTarget(projectId);
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="text-sm font-medium">Run on your machine</p>
      <p className="text-xs text-muted-foreground">{noProfiles ? NO_PROFILES : EXPLAINER}</p>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{selector}</div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={busy || !target} onClick={() => target && onRun(target)}>
          Run now
        </Button>
      </div>
    </div>
  );
}

/** The same picker for the task action menu's Run now, which unmounts its items on close. */
export function RunOnMachineDialog({
  taskId,
  projectId,
  open,
  onOpenChange,
}: {
  taskId: Id<"tasks">;
  projectId: Id<"projects">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <TitledDialog open={open} onClose={() => onOpenChange(false)} title="Run on your machine" description={EXPLAINER} size="md">
      {open ? <RunOnMachineDialogBody taskId={taskId} projectId={projectId} onDone={() => onOpenChange(false)} /> : null}
    </TitledDialog>
  );
}

function RunOnMachineDialogBody({ taskId, projectId, onDone }: { taskId: Id<"tasks">; projectId: Id<"projects">; onDone: () => void }) {
  const { target, selector, noProfiles } = useRunTarget(projectId);
  const { runNow } = useRecurrenceMutations(taskId);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!target) return;
    setBusy(true);
    const ok = await runNow({ target });
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <>
      {noProfiles ? <p className="text-sm text-muted-foreground">{NO_PROFILES}</p> : selector}
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={busy || !target} onClick={() => void run()}>
          Run now
        </Button>
      </DialogFooter>
    </>
  );
}
