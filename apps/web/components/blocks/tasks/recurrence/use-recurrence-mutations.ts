"use client";

import { useMutation } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

/** Save, Pause or Resume, and Remove repeat for one task. Each resolves to whether it worked; a failure shows a toast. */
export function useRecurrenceMutations(taskId: Id<"tasks">) {
  const setRecurrence = useMutation(api.tasks.recurrences.core.set);
  const removeRecurrence = useMutation(api.tasks.recurrences.core.remove);
  const run = async (write: () => Promise<null>, fallback: string) => {
    try {
      await write();
      return true;
    } catch (error) {
      showConvexErrorToast(error, fallback);
      return false;
    }
  };
  return {
    save: (fields: { rule: RecurrenceRule; timezone: string }) =>
      run(() => setRecurrence({ taskId, ...fields }), "Could not save the repeat"),
    setPaused: (paused: boolean) => run(() => setRecurrence({ taskId, paused }), paused ? "Could not pause" : "Could not resume"),
    remove: () => run(() => removeRecurrence({ taskId }), "Could not remove the repeat"),
  };
}
