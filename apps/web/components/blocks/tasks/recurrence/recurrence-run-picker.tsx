"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { DialogFooter, TitledDialog } from "@/components/ui/dialog";
import { WorkingDirectorySelector } from "@/components/blocks/thread/working-directory-selector";
import { defaultWorkingDirectory } from "@/lib/threads/draft-flow";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { isOwnTarget } from "@/components/blocks/thread/stored-thread-composer";
import { useRecurrenceMutations, type RunTarget } from "./use-recurrence-mutations";

/** The caller's own profile and path, prefilled as the new-thread composer prefills until they pick. */
function useRunTarget(projectId: Id<"projects">, script?: string) {
  const { profiles, isLoading } = useCliProfiles(projectId);
  const [picked, setPicked] = useState<{ profileId: string; pathId: string } | null>(null);
  const value = picked ?? defaultWorkingDirectory(profiles);
  const path = profiles.find((profile) => profile._id === value.profileId)?.paths.find((entry) => entry.id === value.pathId)?.path;
  const target: RunTarget | null = isOwnTarget(value, profiles) ? { profileId: value.profileId as Id<"cliProfiles">, pathId: value.pathId, ...(script ? { authorizedPath: path } : {}) } : null;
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
const NO_PROFILES = "Connect a CLI profile in this workspace to run it.";

function ScriptReview({ script }: { script: string }) {
  return (
    <div className="min-w-0 text-sm">
      Review the Bash script before allowing it to run once with your local permissions.
      <pre className="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-xs">{script}</pre>
    </div>
  );
}

export function RunOnMachinePicker({
  script,
  projectId,
  busy,
  onRun,
  onCancel,
}: {
  projectId: Id<"projects">;
  script?: string;
  busy: boolean;
  onRun: (target: RunTarget) => void;
  onCancel: () => void;
}) {
  const { target, selector, noProfiles } = useRunTarget(projectId, script);
  return (
    <div className="flex w-full flex-col gap-2">
      <p className="text-sm font-medium">Run on your machine</p>
      <p className="text-xs text-muted-foreground">{noProfiles ? NO_PROFILES : EXPLAINER}</p>
      {script && <ScriptReview script={script} />}
      {script && <code className="break-all text-xs">{target?.authorizedPath}</code>}
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{selector}</div>
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="sm" disabled={busy || !target} onClick={() => target && onRun(target)}>
          {script ? "Allow and run" : "Run now"}
        </Button>
      </div>
    </div>
  );
}

/** The same picker for the task action menu's Run now, which unmounts its items on close. */
export function RunOnMachineDialog({
  skipPrecheck = false,
  taskId,
  projectId,
  open,
  onOpenChange,
}: {
  taskId: Id<"tasks">;
  projectId: Id<"projects">;
  open: boolean;
  skipPrecheck?: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <TitledDialog open={open} onClose={() => onOpenChange(false)} title="Run on your machine" description={EXPLAINER} size="md">
      {open ? <RunOnMachineDialogBody skipPrecheck={skipPrecheck} taskId={taskId} projectId={projectId} onDone={() => onOpenChange(false)} /> : null}
    </TitledDialog>
  );
}

function RunOnMachineDialogBody({ taskId, projectId, onDone, skipPrecheck }: { taskId: Id<"tasks">; projectId: Id<"projects">; onDone: () => void; skipPrecheck: boolean }) {
  const recurrence = useQuery(api.tasks.recurrences.core.get, skipPrecheck ? "skip" : { taskId });
  const script = recurrence?.startThread ? recurrence.checkScript : undefined;
  const { target, selector, noProfiles } = useRunTarget(projectId, script);
  const { runNow } = useRecurrenceMutations(taskId);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!target) return;
    setBusy(true);
    const ok = await runNow({ target, skipPrecheck, authorizedScript: script });
    setBusy(false);
    if (ok) onDone();
  };
  return (
    <>
      {noProfiles ? <p className="text-sm text-muted-foreground">{NO_PROFILES}</p> : selector}
      {script && <ScriptReview script={script} />}
      {script && <code className="break-all text-xs">{target?.authorizedPath}</code>}
      <DialogFooter>
        <Button variant="secondary" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
        <Button disabled={busy || !target || (!skipPrecheck && !recurrence)} onClick={() => void run()}>
          {script ? "Allow and run" : "Run now"}
        </Button>
      </DialogFooter>
    </>
  );
}
