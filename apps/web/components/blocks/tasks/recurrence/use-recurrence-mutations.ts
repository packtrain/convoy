"use client";

import { useMutation } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import type { StoredComposer } from "@/convex/lib/contracts/storedComposer";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

/** A member's own CLI profile and path for one Run now. */
export type RunTarget = { profileId: Id<"cliProfiles">; pathId: string };

/** Save, Pause or Resume, Run now and Remove repeat for one task. Each resolves to whether it worked; a failure shows a toast. */
export function useRecurrenceMutations(taskId: Id<"tasks">) {
  const setRecurrence = useMutation(api.tasks.recurrences.core.set);
  const removeRecurrence = useMutation(api.tasks.recurrences.core.remove);
  const runRecurrence = useMutation(api.tasks.recurrences.core.runNow);
  const run = async (write: () => Promise<unknown>, fallback: string) => {
    try {
      await write();
      return true;
    } catch (error) {
      showConvexErrorToast(error, fallback);
      return false;
    }
  };
  return {
    save: (fields: {
      rule: RecurrenceRule;
      timezone: string;
      targetList?: string | null;
      datePrefix?: boolean;
      startThread?: boolean;
      thread?: StoredComposer;
      delegatedToAgentId?: Id<"projectAgents"> | null;
    }) =>
      run(() => setRecurrence({ taskId, ...fields }), "Could not save the repeat"),
    setPaused: (paused: boolean) => run(() => setRecurrence({ taskId, paused }), paused ? "Could not pause" : "Could not resume"),
    remove: () => run(() => removeRecurrence({ taskId }), "Could not remove the repeat"),
    // A gone Acting user comes back as a result, not an error, so its flag write commits.
    // `onNeedsProfile` opens the "Run on your machine" picker for a member who is not the Acting user.
    runNow: async ({ target, onNeedsProfile }: { target?: RunTarget; onNeedsProfile?: () => void } = {}) => {
      try {
        const result = await runRecurrence({ taskId, ...target });
        if (!result.ok) {
          if (result.needsProfile && onNeedsProfile) onNeedsProfile();
          else toast.error(result.message);
          return false;
        }
        const { fallback } = result;
        const reason = fallback && (fallback.name ? `${fallback.name} is archived` : "its List was deleted");
        toast.success(reason ? `Created ${result.refId} in the default List: ${reason}` : `Created ${result.refId}`);
        return true;
      } catch (error) {
        showConvexErrorToast(error, "Could not run the task");
        return false;
      }
    },
  };
}
