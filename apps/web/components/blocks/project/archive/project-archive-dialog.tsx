"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";

import { ConfirmDialog } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Doc } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";

export type ArchivableProject = Pick<Doc<"projects">, "_id" | "name" | "isArchived">;

/** Confirms flipping `project.isArchived`. Spec: docs/specs/project-archive.md */
export function ProjectArchiveDialog({
  project,
  onClose,
}: {
  project: ArchivableProject | null;
  onClose: () => void;
}) {
  const setArchived = useMutation(api.projects.core.setArchived);
  const [isBusy, setIsBusy] = useState(false);
  // `project` is the caller's snapshot, so the copy doesn't flip mid-mutation.
  const archiving = !project?.isArchived;
  const label = archiving ? "Archive workspace" : "Unarchive workspace";
  // Subscribed only while the Unarchive confirmation is open (docs/specs/recurring-tasks.md#archived-project).
  const hasPausedRecurringTasks = useQuery(
    api.projects.core.hasPausedRecurringTasks,
    project && !archiving ? { id: project._id } : "skip"
  );

  async function handleConfirm() {
    if (!project) {
      return;
    }
    setIsBusy(true);
    try {
      await setArchived({ id: project._id, isArchived: archiving });
      onClose();
    } catch (error) {
      showConvexErrorToast(error, `Failed to ${archiving ? "archive" : "unarchive"} workspace`);
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <ConfirmDialog
      open={project !== null}
      onClose={onClose}
      title={label}
      description={
        archiving
          ? `"${project?.name}" will be hidden from the sidebar and workspace pickers. Its tasks, threads, and links keep working, and you can unarchive it at any time. Any Recurring tasks and Automations in it are paused and stay paused after you unarchive it. Any team environment it uses is disconnected: threads running there fail, and files stay on the machine.`
          : `"${project?.name}" will show in the sidebar and workspace pickers again.${
              hasPausedRecurringTasks ? " Its Recurring tasks stay paused. Resume them one by one." : ""
            }`
      }
      // Confirm waits for the paused-task answer, so the line is never skipped.
      busy={isBusy || (!archiving && hasPausedRecurringTasks === undefined)}
      confirm={{ label, onClick: handleConfirm, autoCloseOnClick: false }}
      cancel={{ label: "Cancel" }}
    />
  );
}
