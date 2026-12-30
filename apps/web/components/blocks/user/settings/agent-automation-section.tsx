"use client";

import { useId, useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { API_ERROR_CONTINUATION_DELAYS_MS, CONTINUATION_CONTENT, MAX_USAGE_LIMIT_CONTINUATIONS } from "@/convex/cli/lib/constants";
import { showConvexErrorToast } from "@/lib/errors";
import { useUserPreferences } from "@/lib/preferences/use-user-preferences";

const CHOICE_LABELS = {
  ask: "Ask each time",
  auto: "Start automatically",
} as const;

type Choice = "agentAutoStart" | "guideAutoStart";
type Preferences = Record<Choice, boolean>;

/**
 * Personal agent choices: per project, assignment automation (OS-1131) and Generate guide
 * (OS-2414) as dropdowns so the default reads as a decision, below the continuation switches.
 */
export function AgentAutomationSection() {
  const projects = useQuery(api.projects.core.listAccessible, {});
  const preferences = useQuery(api.users.projectPreferences.listForUser, {});
  const upsertPreferences = useMutation(api.users.projectPreferences.upsert);
  const isLoading = projects === undefined || preferences === undefined;

  const preferencesByProject = useMemo(
    () => new Map<Id<"projects">, Preferences>((preferences ?? []).map(({ projectId, ...choices }) => [projectId, choices])),
    [preferences]
  );
  const sortedProjects = useMemo(
    () => [...(projects ?? [])].sort((a, b) => a.organizationName.localeCompare(b.organizationName) || a.name.localeCompare(b.name)),
    [projects]
  );

  const handleChange = (projectId: Id<"projects">, choice: Choice, value: string) => {
    void upsertPreferences({ projectId, [choice]: value === "auto" }).catch((error) => {
      showConvexErrorToast(error, "Could not update the auto-start preference");
    });
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Agents</h2>
        <p className="text-sm text-muted-foreground">These choices apply only to you.</p>
      </div>

      <ContinuationFields />

      <div>
        <h3 className="text-sm font-medium">Starting threads</h3>
        <p className="text-sm text-muted-foreground">
          What happens when you assign a task to an automation-enabled agent or click Generate guide on a pull request.
          &quot;Start automatically&quot; skips the composer and starts the thread immediately.
        </p>
      </div>

      {isLoading ? (
        <div className="divide-y divide-border rounded-lg border border-border">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="flex items-start justify-between gap-4 px-4 py-3">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Skeleton className="h-4 w-40 max-w-full rounded-sm" />
                <Skeleton className="h-3 w-24 max-w-full rounded-sm" />
              </div>
              <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-3 gap-y-1">
                {Array.from({ length: 2 }).map((_, choice) => [
                  <Skeleton key={`label-${choice}`} className="h-3 w-24 rounded-sm" />,
                  <Skeleton key={`select-${choice}`} className="h-8 w-40 rounded-md" />,
                ])}
              </div>
            </div>
          ))}
        </div>
      ) : sortedProjects.length === 0 ? (
        <p className="text-sm text-muted-foreground">You do not have access to any workspaces yet.</p>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border">
          {sortedProjects.map((project) => {
            const choices = preferencesByProject.get(project._id);
            const select = (choice: Choice, flow: string) => (
              <Select value={choices?.[choice] ? "auto" : "ask"} onValueChange={(value) => handleChange(project._id, choice, value)}>
                <SelectTrigger variant="badge" className="shrink-0" aria-label={`${flow} for ${project.name}`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ask">{CHOICE_LABELS.ask}</SelectItem>
                  <SelectItem value="auto">{CHOICE_LABELS.auto}</SelectItem>
                </SelectContent>
              </Select>
            );
            return (
              <div key={project._id} className="flex items-start justify-between gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-sm font-medium">{project.name}</h3>
                  <p className="truncate text-xs text-muted-foreground">{project.organizationName}</p>
                </div>
                <div className="grid shrink-0 grid-cols-[auto_auto] items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>Assigned to an agent</span>
                  {select("agentAutoStart", "Assignment automation")}
                  <span>Generate PR guide</span>
                  {select("guideAutoStart", "Generate PR guide")}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Per-user opt-ins to automatic continuations (docs/specs/scheduled-thread-messages.md#usage-limit-continuation). */
function ContinuationFields() {
  const preferences = useUserPreferences();
  return (
    <>
      <ContinuationField
        title="Continue after a usage limit"
        description={`After a run stops at your plan's usage limit, send "${CONTINUATION_CONTENT}" Up to ${MAX_USAGE_LIMIT_CONTINUATIONS} times per thread per day.`}
        checked={preferences.continueAfterUsageLimit}
        disabled={preferences.isLoading}
        onCheckedChange={preferences.setContinueAfterUsageLimit}
      />
      <ContinuationField
        title="Continue after an API error"
        description={`After a run fails on a provider error such as an outage or overload, send "${CONTINUATION_CONTENT}" after 5, 10, then 15 minutes, up to ${API_ERROR_CONTINUATION_DELAYS_MS.length} times.`}
        checked={preferences.continueAfterApiError}
        disabled={preferences.isLoading}
        onCheckedChange={preferences.setContinueAfterApiError}
      />
    </>
  );
}

function ContinuationField({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => Promise<void>;
}) {
  const descriptionId = useId();
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-border px-4 py-3">
      <div className="space-y-1">
        <h3 className="text-sm font-medium">{title}</h3>
        <p id={descriptionId} className="text-sm text-muted-foreground">
          {description}
        </p>
      </div>
      <Switch
        aria-label={title}
        aria-describedby={descriptionId}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => void onCheckedChange(next)}
      />
    </div>
  );
}
