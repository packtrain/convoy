"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { useConvex, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DEFAULT_RECURRENCE_RULE,
  applyRuleChange,
  describeRule,
  firstSlotAfter,
  nextSlots,
  ruleError,
  rulesEqual,
  type RecurrenceRule,
  type RecurrenceUnit,
} from "@/lib/tasks/recurrence/rule";
import { LastRunValue, NextValue } from "./recurrence-next";
import { FormRow, RecurrenceRuleForm } from "./recurrence-rule-form";
import { createInKey, CreateInPicker, type CreateIn } from "./recurrence-create-in";
import { ActingUserWarning, AgentWarning, CliProfileWarning, TargetListWarning, WorkflowWarning } from "./recurrence-warning";
import type { ComposerWorkflowSelection } from "@/lib/threads/hooks/use-workflow-run-composer";
import { REMOVE_REPEAT_DESCRIPTION } from "./recurrence-menu-items";
import {
  applyAgentSeed,
  applyWorkflowSeed,
  canHoldWorktree,
  isOwnTarget,
  RecurrenceThreadComposer,
  threadDraftKey,
  toStoredComposer,
  toThreadDraft,
  type ThreadDraft,
  type WorkflowSeedState,
} from "./recurrence-thread-composer";
import { useRecurrenceMutations } from "./use-recurrence-mutations";

type RecurrencePopoverProps = {
  taskId: Id<"tasks">;
  refId: string;
  /** The stored Recurrence, null for a plain task, undefined while it loads. */
  recurrence: RecurrenceReturn | null | undefined;
  /** The task copy's unit, so the loading rows match the editor's. */
  unit?: RecurrenceUnit;
  /** False while the task is closed or archived: Run now would only fail. */
  canRun?: boolean;
  /** For the "Create in" picker, which is left out without it. */
  projectId?: Id<"projects">;
  /** The task's delegated agent, live: the composer's agent. */
  delegatedAgentId?: Id<"projectAgents">;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

/** The repeat popup. It opens from the sidebar's Repeat row and the table chip, and holds the draft until Save. */
export function RecurrencePopover({ open, onOpenChange, children, unit = "week", ...props }: RecurrencePopoverProps) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild onClick={(event) => event.stopPropagation()}>
        {children}
      </PopoverTrigger>
      {/* Clicks bubble through the portal to the table row, so stop them here. */}
      <PopoverContent
        align="start"
        className="max-h-(--radix-popover-content-available-height) w-[30rem] gap-3 overflow-y-auto p-3"
        onClick={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {props.recurrence === undefined ? (
          <RecurrenceEditorSkeleton unit={unit} withCreateIn={props.projectId !== undefined} />
        ) : (
          <RecurrenceEditor {...props} recurrence={props.recurrence} onDone={() => onOpenChange(false)} />
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The editor's own rows for the rule's unit, at their heights: Next, the rule rows, the preview, and the footer. */
function RecurrenceEditorSkeleton({ unit, withCreateIn }: { unit: RecurrenceUnit; withCreateIn: boolean }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <div className="-mx-3 flex flex-col gap-2 border-b border-border px-3 pb-3">
        <FormRow label="Next">
          <Skeleton className="h-5 w-32" />
        </FormRow>
        <FormRow label="Last run">
          <Skeleton className="h-5 w-40" />
        </FormRow>
      </div>
      <FormRow label="Repeat every">
        <Skeleton className="h-7 w-14" />
        <Skeleton className="h-8 w-28" />
      </FormRow>
      {unit === "week" || unit === "month" || unit === "year" ? (
        <FormRow label={unit === "month" ? "On day" : "On"}>
          <Skeleton className={unit === "week" ? "h-8 w-full" : "h-8 w-32"} />
        </FormRow>
      ) : null}
      <FormRow label={unit === "hour" ? "Timezone" : "At"}>
        {unit === "hour" ? null : <Skeleton className="h-7 w-20" />}
        <Skeleton className="h-8 flex-1" />
      </FormRow>
      <div className="space-y-1">
        <Skeleton className="h-4 w-44" />
        <Skeleton className="h-4 w-72" />
      </div>
      {withCreateIn ? (
        <>
          <FormRow label="Create in">
            <Skeleton className="h-8 w-36" />
          </FormRow>
          <div className="flex items-center justify-between">
            <Skeleton className="h-4 w-56" />
            <Skeleton className="h-5 w-9 rounded-full" />
          </div>
        </>
      ) : null}
      <div className="-mx-3 flex items-center gap-1 border-t border-border px-3 pt-3">
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-8 w-16" />
        <Skeleton className="h-8 w-28" />
        <Skeleton className="ml-auto h-8 w-14" />
      </div>
    </div>
  );
}

function browserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function RecurrenceEditor({
  taskId,
  refId,
  recurrence,
  canRun = true,
  projectId,
  delegatedAgentId,
  onDone,
}: Omit<RecurrencePopoverProps, "open" | "onOpenChange" | "children" | "recurrence"> & {
  recurrence: RecurrenceReturn | null;
  onDone: () => void;
}) {
  const [rule, setRule] = useState<RecurrenceRule>(recurrence?.rule ?? DEFAULT_RECURRENCE_RULE);
  const [timezone, setTimezone] = useState(recurrence?.timezone ?? browserTimezone);
  const storedCreateIn = recurrence?.targetList ?? null;
  // Undefined until the user picks, so an untouched choice follows the live List.
  const [picked, setCreateIn] = useState<CreateIn | undefined>(undefined);
  const createIn = picked === undefined ? storedCreateIn : picked;
  const createInChanged = createInKey(createIn) !== createInKey(storedCreateIn);
  const [saving, setSaving] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const storedStartThread = recurrence?.startThread ?? false;
  // The composer is left out without a project, so nothing about it is checked then.
  const canEditThread = projectId !== undefined;
  // A new Recurrence on a task with a delegated agent starts with the switch on.
  const [startThread, setStartThread] = useState(recurrence?.startThread ?? (canEditThread && delegatedAgentId !== undefined));
  const [storedThreadDraft] = useState(() => toThreadDraft(recurrence?.thread ?? null));
  const [threadDraft, setThreadDraft] = useState<ThreadDraft>(storedThreadDraft);
  // Undefined until the user picks, so an untouched agent follows the task's.
  const [pickedAgent, setPickedAgent] = useState<{ id: Id<"projectAgents"> | undefined } | undefined>(undefined);
  const agentId = pickedAgent ? pickedAgent.id : delegatedAgentId;
  const agentChanged = agentId !== delegatedAgentId;
  const projectAgents = useQuery(api.agents.projectAgents.listByProject, canEditThread && startThread ? { projectId } : "skip");
  // Bumped when an agent seeds the prompt: the editor reads its content only on mount.
  const [composerKey, setComposerKey] = useState(0);
  const applySeed = (from: string | undefined, to: string | undefined) => {
    const { draft, seeded } = applyAgentSeed(threadDraft, projectAgents ?? [], { from, to });
    setThreadDraft(draft);
    if (seeded) setComposerKey((key) => key + 1);
  };
  // A new Recurrence starts seeded with the task's agent once the agents load, unless the user edited first.
  const [seedPending, setSeedPending] = useState(recurrence === null && delegatedAgentId !== undefined);
  if (seedPending && projectAgents) {
    setSeedPending(false);
    if (threadDraftKey(threadDraft) === threadDraftKey(storedThreadDraft)) applySeed(undefined, delegatedAgentId);
  }
  const changeAgent = (id: string | undefined) => {
    applySeed(agentId, id);
    setPickedAgent({ id: id as Id<"projectAgents"> | undefined });
  };
  const convex = useConvex();
  // Read after the workflow loads, so edits made meanwhile are kept; only the newest pick applies.
  const latestDraft = useRef(threadDraft);
  useEffect(() => {
    latestDraft.current = threadDraft;
  }, [threadDraft]);
  const workflowSeed = useRef<WorkflowSeedState>({ text: null });
  const workflowPick = useRef(0);
  const changeWorkflow = async (next: ComposerWorkflowSelection | null) => {
    const pick = ++workflowPick.current;
    let workflow = null;
    if (next) {
      // Read once on pick, as the new-thread composer seeds from the workflow's draft.
      try {
        workflow = await convex.query(api.workflows.core.get, { workflowId: next._id });
      } catch {
        workflow = null;
      }
      if (pick !== workflowPick.current) return;
      // Null: the read failed, or the workflow was deleted since the list loaded.
      if (!workflow) {
        toast.error("Could not load the workflow");
        return;
      }
    }
    const seed = applyWorkflowSeed(latestDraft.current, next && workflow && { ...next, draftDefinition: workflow.draftDefinition }, workflowSeed.current);
    workflowSeed.current = seed.state;
    setThreadDraft(seed.draft);
    if (seed.seeded) setComposerKey((key) => key + 1);
  };
  const composerChanged = threadDraftKey(threadDraft) !== threadDraftKey(storedThreadDraft);
  // Mounted while the composer is, with its own subscriptions, and while it holds edits.
  const { profiles, isLoading: profilesLoading } = useCliProfiles(
    canEditThread && (startThread || composerChanged) ? projectId : undefined,
    { withModelCatalogs: true }
  );
  // The popup is short-lived, so the preview counts from when it opened.
  const [now] = useState(Date.now);
  const { save, setPaused, remove, runNow } = useRecurrenceMutations(taskId);
  // Saving makes the saver the Acting user, so Save is on even with no change.
  const actingUserGone = recurrence !== null && !recurrence.actingUser.isMember;

  const changeRule = (fields: Partial<RecurrenceRule>) => setRule((current) => applyRuleChange(current, fields));
  const scheduleUnchanged = recurrence !== null && rulesEqual(recurrence.rule, rule) && recurrence.timezone === timezone;
  const startThreadChanged = startThread !== storedStartThread;
  const profileGone = storedStartThread && recurrence?.thread?.available === false;
  // Your own path that cannot hold a worktree hides the choice, so it saves as Work locally, even unedited.
  const draftToStore =
    isOwnTarget(threadDraft, profiles) && !canHoldWorktree(threadDraft, profiles) ? { ...threadDraft, workspace: undefined } : threadDraft;
  const threadEdited = threadDraftKey(draftToStore) !== threadDraftKey(storedThreadDraft);
  // A change, a takeover or a gone profile needs the saver's own profile: it makes them the Acting user.
  const needsOwnProfile =
    canEditThread && startThread && (threadEdited || startThreadChanged || actingUserGone || profileGone || !recurrence?.thread);
  // With the switch off the composer is hidden, so its edits are kept only when they can be stored.
  const threadChanged = threadEdited && (startThread || isOwnTarget(threadDraft, profiles));
  const threadProblem =
    needsOwnProfile && !profilesLoading && !isOwnTarget(threadDraft, profiles) ? "Pick your CLI profile and path" : null;
  const unchanged = scheduleUnchanged && !createInChanged && !threadChanged && !startThreadChanged && !agentChanged;
  // A stored rule the CLI accepted may not be valid for its new unit yet; slots would throw.
  const invalid = ruleError(rule);
  // The server keeps the first slot unless the rule or timezone changes, so the preview does too.
  const upcoming = invalid
    ? []
    : nextSlots(rule, timezone, scheduleUnchanged ? recurrence.firstSlotAt : firstSlotAfter(rule, timezone, now), now, 3);

  const act = async (write: () => Promise<boolean>) => {
    setSaving(true);
    const ok = await write();
    setSaving(false);
    if (ok) onDone();
  };
  const handleSave = () =>
    act(() =>
      save({
        rule,
        timezone,
        ...(createInChanged ? { targetList: createIn?.ref ?? null } : {}),
        ...(startThreadChanged ? { startThread } : {}),
        ...(threadChanged ? { thread: toStoredComposer(draftToStore) } : {}),
        ...(agentChanged ? { delegatedToAgentId: agentId ?? null } : {}),
      })
    );

  return (
    <>
      {recurrence ? (
        <div className="-mx-3 flex flex-col gap-2 border-b border-border px-3 pb-3">
          <FormRow label="Next">
            <NextValue recurrence={recurrence} />
          </FormRow>
          <FormRow label="Last run">
            <LastRunValue recurrence={recurrence} />
          </FormRow>
        </div>
      ) : (
        <p className="text-sm font-medium">Repeat {refId}</p>
      )}
      <div className="flex flex-col gap-3">
        <RecurrenceRuleForm rule={rule} timezone={timezone} onRuleChange={changeRule} onTimezoneChange={setTimezone} />
        {invalid ? (
          <p className="text-xs text-destructive">{invalid}</p>
        ) : (
          <div className="space-y-0.5 text-xs">
            <p>{describeRule(rule)}</p>
            <p className="text-muted-foreground">
              Next: {upcoming.map((slot) => format(slot, rule.unit === "year" ? "MMM d, yyyy" : "EEE, MMM d, HH:mm")).join(" · ")}
            </p>
          </div>
        )}
      </div>
      {projectId ? (
        <div className="flex flex-col gap-1.5">
          <FormRow label="Create in">
            <CreateInPicker projectId={projectId} value={createIn} onChange={setCreateIn} />
          </FormRow>
          {createIn?.gone ? <TargetListWarning name={createIn.name} /> : null}
        </div>
      ) : null}
      {projectId ? (
        <div className="flex flex-col gap-2">
          <label className="flex items-center justify-between gap-3 text-sm">
            Start a thread for every occurrence
            <Switch checked={startThread} onCheckedChange={setStartThread} />
          </label>
          {startThread ? (
            <>
              <RecurrenceThreadComposer
                key={composerKey}
                projectId={projectId}
                profiles={profiles}
                value={threadDraft}
                onChange={setThreadDraft}
                projectAgents={projectAgents ?? []}
                projectAgentId={agentId}
                onProjectAgentChange={changeAgent}
                onWorkflowChange={changeWorkflow}
              />
              {threadProblem ? <p className="text-xs text-destructive">{threadProblem}</p> : null}
            </>
          ) : null}
        </div>
      ) : null}
      {actingUserGone ? <ActingUserWarning name={recurrence.actingUser.name} /> : null}
      {profileGone && !actingUserGone ? <CliProfileWarning /> : null}
      {startThread && recurrence?.agentGone && !agentChanged && !profileGone && !actingUserGone ? <AgentWarning /> : null}
      {startThread && recurrence?.thread?.workflow?.gone && threadDraft.workflow?._id === recurrence.thread.workflowId && !profileGone && !actingUserGone ? (
        <WorkflowWarning />
      ) : null}
      {confirmingRemove ? (
        <div className="-mx-3 flex items-center gap-1 border-t border-border px-3 pt-3">
          <p className="mr-auto text-xs text-muted-foreground">Remove repeat? {REMOVE_REPEAT_DESCRIPTION}</p>
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setConfirmingRemove(false)}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={saving} onClick={() => act(remove)}>
            Remove repeat
          </Button>
        </div>
      ) : (
        <div className="-mx-3 flex items-center gap-1 border-t border-border px-3 pt-3">
          {recurrence ? (
            <>
              {/* Closing on success would drop an unsaved draft. */}
              <Button variant="ghost" size="sm" disabled={saving || !unchanged || !canRun} onClick={() => act(runNow)}>
                Run now
              </Button>
              {/* Pausing sends only `paused`, so it waits until the draft is saved. */}
              <Button variant="ghost" size="sm" disabled={saving || !unchanged} onClick={() => act(() => setPaused(!recurrence.paused))}>
                {recurrence.paused ? "Resume" : "Pause"}
              </Button>
              {/* It also deletes the stored composer, so it asks first. */}
              <Button variant="ghost" size="sm" disabled={saving} onClick={() => setConfirmingRemove(true)}>
                Remove repeat
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            className="ml-auto"
            disabled={
              saving || (unchanged && !actingUserGone) || invalid !== null || threadProblem !== null || (needsOwnProfile && profilesLoading)
            }
            onClick={handleSave}
          >
            {recurrence ? "Save" : "Make recurring"}
          </Button>
        </div>
      )}
    </>
  );
}
