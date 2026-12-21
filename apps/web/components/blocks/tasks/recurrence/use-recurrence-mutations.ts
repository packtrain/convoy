"use client";

import { useConvex, useMutation, type ConvexReactClient } from "convex/react";
import { appRoute, href, useRouteParams } from "@/lib/navigation";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { showConvexErrorToast } from "@/lib/errors";
import type { StoredComposer } from "@/convex/lib/contracts/storedComposer";
import type { RecurrenceRule } from "@/lib/tasks/recurrence/rule";

/** A member's own CLI profile and path for one Run now. */
export type RunTarget = { profileId: Id<"cliProfiles">; pathId: string; authorizedPath?: string };

function followRun(client: ConvexReactClient, taskId: Id<"tasks">, requestId: string, link?: string) {
  const options = { id: requestId, action: link ? { label: "Recent runs", onClick: () => window.location.assign(link) } : undefined };
  toast.success(`Precheck pending: ${requestId}`, options);
  const watch = client.watchQuery(api.tasks.recurrences.core.get, { taskId });
  const stop = () => {
    unsubscribe();
    clearTimeout(timeout);
  };
  const consume = () => {
    let recurrence;
    try {
      recurrence = watch.localQueryResult();
    } catch {
      recurrence = null;
    }
    const run = recurrence?.recentRuns?.find((entry) => entry.requestId === requestId);
    if (recurrence === undefined || run?.precheck === "pending" || (recurrence && !run)) return;
    stop();
    if (run?.outcome === "created") toast.success(`Created ${run.occurrenceRefId ?? "an occurrence"}`, options);
    else if (run?.precheck === "skipped") toast.success(run.message ?? "Precheck skipped", options);
    else toast.error(run?.message ?? "The repeat is no longer available", options);
  };
  const unsubscribe = watch.onUpdate(consume);
  const timeout = setTimeout(stop, 27 * 60_000);
  consume();
}

/** Save, Pause or Resume, Run now and Remove repeat for one task. Each resolves to whether it worked; a failure shows a toast. */
export function useRecurrenceMutations(taskId: Id<"tasks">) {
  const client = useConvex();
  const { organizationSlug } = useRouteParams<{ organizationSlug?: string }>() ?? {};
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
      checkScript?: string | null;
      authorizedPath?: string;
      skipReason?: string | null;
      checkTimeoutSeconds?: number;
      thread?: StoredComposer;
      delegatedToAgentId?: Id<"projectAgents"> | null;
    }) =>
      run(() => setRecurrence({ taskId, ...fields }), "Could not save the repeat"),
    setPaused: (paused: boolean) => run(() => setRecurrence({ taskId, paused }), paused ? "Could not pause" : "Could not resume"),
    remove: () => run(() => removeRecurrence({ taskId }), "Could not remove the repeat"),
    // A gone Acting user comes back as a result, not an error, so its flag write commits.
    // `onNeedsProfile` opens the "Run on your machine" picker for a member who is not the Acting user.
    runNow: async ({ target, onNeedsProfile, skipPrecheck, authorizedScript }: {
      target?: RunTarget;
      onNeedsProfile?: () => void;
      skipPrecheck?: boolean;
      authorizedScript?: string;
    } = {}) => {
      try {
        const result = await runRecurrence({ taskId, ...target, ...(skipPrecheck ? { skipPrecheck } : {}), ...(authorizedScript ? { authorizedScript } : {}) });
        if (!result.ok) {
          if (result.needsProfile && onNeedsProfile) onNeedsProfile();
          else toast.error(result.message);
          return false;
        }
        if (result.pending) {
          followRun(client, taskId, result.requestId, organizationSlug && result.taskRef ? href(appRoute.task(organizationSlug, result.taskRef)) : undefined);
          return true;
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
