"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { format } from "date-fns";
import { useConvex, useQuery } from "convex/react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { RecurrenceReturn } from "@/convex/tasks/recurrences/lib/validators";
import { Button } from "@/components/ui/button";
import { ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { usePrecheckFields } from "@/components/blocks/thread/precheck-fields";
import { Switch } from "@/components/ui/switch";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RecurrenceInfo } from "./recurrence-info";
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
import { externalRoutes } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { LastRunValue, localZoneLabel, NextValue } from "./recurrence-next";
import { FormRow, RecurrenceRuleForm, ValueColumn } from "./recurrence-rule-form";
import { createInKey, CreateInPicker, type CreateIn } from "./recurrence-create-in";
import { ActingUserWarning, AgentWarning, CliProfileWarning, TargetListWarning, WorkflowWarning } from "./recurrence-warning";
import type { ComposerWorkflowSelection } from "@/lib/threads/hooks/use-workflow-run-composer";
import { removeRepeatDescription } from "./recurrence-menu-items";
import {
  applyAgentSeed,
  applyWorkflowSeed,
  canHoldWorktree,
  isOwnTarget,
  StoredThreadComposer,
  threadDraftKey,
  toStoredComposer,
  toThreadDraft,
  type ThreadDraft,
  type WorkflowSeedState,
} from "@/components/blocks/thread/stored-thread-composer";
import { useRecurrenceMutations } from "./use-recurrence-mutations";
import { RunOnMachinePicker } from "./recurrence-run-picker";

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
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const hiddenBelow = useHiddenBelow(body);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild onClick={(event) => event.stopPropagation()}>
        {children}
      </PopoverTrigger>
      {/* Clicks bubble through the portal to the table row, so stop them here. */}
      <PopoverContent
        align="start"
        collisionPadding={8}
        // Rows keep their height and the body scrolls; a shrunk composer would clip its toolbar.
        className="max-h-(--radix-popover-content-available-height) w-[min(30rem,calc(100vw-1rem))] gap-3 overflow-y-auto p-3 pb-0 *:shrink-0"
        onClick={(event) => event.stopPropagation()}
        // Focus Interval here too: inside a modal sheet, its trap bounces the field's own autoFocus back to the trigger.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-label="Interval"]')?.focus();
        }}
      >
        <div ref={setBody} data-hidden-below={hiddenBelow || undefined} className="group/body flex flex-col gap-3">
          {props.recurrence === undefined ? (
            <RecurrenceEditorSkeleton unit={unit} withCreateIn={props.projectId !== undefined} />
          ) : (
            <RecurrenceEditor {...props} recurrence={props.recurrence} onDone={() => onOpenChange(false)} />
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Whether `body`'s scrolling parent has content below its fold, kept current on scroll and on either one resizing. */
function useHiddenBelow(body: HTMLElement | null): boolean {
  const [hiddenBelow, setHiddenBelow] = useState(false);
  useEffect(() => {
    const scroller = body?.parentElement;
    if (!body || !scroller) return;
    const update = () => setHiddenBelow(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1);
    update();
    scroller.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(body);
    observer.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [body]);
  return hiddenBelow;
}

/** The editor's own rows for the rule's unit, at their heights: Next, the rule rows, the preview, and the footer. */
function RecurrenceEditorSkeleton({ unit, withCreateIn }: { unit: RecurrenceUnit; withCreateIn: boolean }) {
  return (
    <div className="flex flex-col gap-3" aria-busy="true">
      <div className="-mx-3 flex flex-col gap-2 border-b border-border px-3 pb-3">
        <FormRow label="Next" plain>
          <Skeleton className="h-5 w-32" />
        </FormRow>
        <FormRow label="Last run" plain>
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
      <div className={cn("flex flex-col gap-3", withCreateIn && SCHEDULE_DIVIDER_CLASS)}>
        <FormRow label={unit === "hour" ? "Timezone" : "At"}>
          {unit === "hour" ? null : <Skeleton className="h-7 w-20" />}
          <Skeleton className="h-8 flex-1" />
        </FormRow>
        <ValueColumn>
          <div className="space-y-1">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-4 w-full" />
          </div>
        </ValueColumn>
      </div>
      {withCreateIn ? (
        <FormRow label="Create in">
          <Skeleton className="h-8 w-1/2" />
        </FormRow>
      ) : null}
      {/* The date prefix switch, then the thread switch, which shows with Create in. */}
      <SwitchRowSkeleton />
      {withCreateIn ? <SwitchRowSkeleton /> : null}
      <div className={FOOTER_CLASS}>
        <Skeleton className="h-8 w-20" />
        <Skeleton className="h-8 w-16" />
        <Skeleton className="h-8 w-28" />
        <Skeleton className="ml-auto h-8 w-14" />
      </div>
    </div>
  );
}

function SwitchRowSkeleton() {
  return (
    <div className="flex items-center justify-between">
      <Skeleton className="h-4 w-56" />
      <Skeleton className="h-5 w-9 rounded-full" />
    </div>
  );
}

// Divides the schedule from Create in, like the line under Next and Last run.
const SCHEDULE_DIVIDER_CLASS = "-mx-3 border-b border-border px-3 pb-3";

// Pinned to the bottom of the scrolling popup, so Save stays in view with the composer open; shaded while rows hide under it.
const FOOTER_CLASS = cn(
  "sticky bottom-0 -mx-3 flex items-center gap-1 border-t border-border bg-popover p-3 transition-shadow",
  "group-data-hidden-below/body:shadow-[0_-6px_12px_-6px_rgb(0_0_0/0.15)] dark:group-data-hidden-below/body:shadow-[0_-8px_16px_-6px_rgb(0_0_0/0.7)]"
);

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
  const storedDatePrefix = recurrence?.datePrefix ?? true;
  // Undefined until the user flips it, so an untouched switch follows the live value.
  const [pickedDatePrefix, setDatePrefix] = useState<boolean | undefined>(undefined);
  const datePrefix = pickedDatePrefix ?? storedDatePrefix;
  const datePrefixChanged = datePrefix !== storedDatePrefix;
  const storedBackgroundThread = recurrence?.backgroundThread ?? false;
  const [pickedBackgroundThread, setBackgroundThread] = useState<boolean | undefined>(undefined);
  const backgroundThread = pickedBackgroundThread ?? storedBackgroundThread;
  const backgroundThreadChanged = backgroundThread !== storedBackgroundThread;
  const [saving, setSaving] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  // Run now by a member who is not the Acting user asks for their own profile (docs/specs/recurring-tasks.md#run-now).
  const [pickingMachine, setPickingMachine] = useState<{ skipPrecheck: boolean } | null>(null);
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
  // The gone-profile warning and the connect hint already say what to pick.
  const noProfiles = !profilesLoading && profiles.length === 0;
  const directory = profiles.find((profile) => profile._id === draftToStore.profileId)?.paths.find((entry) => entry.id === draftToStore.pathId)?.path;
  const check = usePrecheckFields(recurrence, JSON.stringify([draftToStore.profileId, draftToStore.pathId, draftToStore.workspace]), directory ? [directory] : undefined);
  const checkChanged = canEditThread && startThread && check.changed;
  const unchanged = scheduleUnchanged && !createInChanged && !datePrefixChanged && !backgroundThreadChanged && !threadChanged && !startThreadChanged && !agentChanged && !checkChanged;
  // A stored rule the CLI accepted may not be valid for its new unit yet; slots would throw.
  const invalid = ruleError(rule);
  // The server keeps the first slot unless the rule or timezone changes, so the preview does too.
  const upcoming = invalid
    ? []
    : nextSlots(rule, timezone, scheduleUnchanged ? recurrence.firstSlotAt : firstSlotAfter(rule, timezone, now), now, 3);

  // Local times beside the rule's: name the viewer's zone when they differ, once if all dates share it (docs/specs/recurring-tasks.md#ui).
  const zones = upcoming.map((slot) => localZoneLabel(slot, timezone));
  const sharedZone = zones.every((zone) => zone === zones[0]) ? (zones[0] ?? null) : undefined;
  const previewLabel = `${recurrence?.paused ? "Once resumed" : "Next"}${sharedZone ? ` (${sharedZone})` : ""}`;
  const previewDates = upcoming
    .map((slot, index) => {
      const date = format(slot, rule.unit === "year" ? "MMM d, yyyy, HH:mm" : "EEE, MMM d, HH:mm");
      return sharedZone === undefined && zones[index] ? `${date} ${zones[index]}` : date;
    })
    .join("; ");
  const busyReason = !unchanged ? "Save your changes first" : undefined;

  const act = async (write: () => Promise<boolean>) => {
    setSaving(true);
    const ok = await write();
    setSaving(false);
    if (ok) onDone();
  };
  const run = (skipPrecheck = false) => act(() => runNow({ skipPrecheck, onNeedsProfile: () => setPickingMachine({ skipPrecheck }) }));
  const script = recurrence?.startThread && !pickingMachine?.skipPrecheck ? recurrence.checkScript : undefined;
  const handleSave = () =>
    act(() =>
      save({
        rule,
        timezone,
        ...(createInChanged ? { targetList: createIn?.ref ?? null } : {}),
        ...(datePrefixChanged ? { datePrefix } : {}),
        ...(backgroundThreadChanged ? { backgroundThread } : {}),
        ...(checkChanged ? check.patch : {}),
        ...(checkChanged && check.authorized ? { authorizedPath: directory } : {}),
        ...(startThreadChanged ? { startThread } : {}),
        ...(threadChanged ? { thread: toStoredComposer(draftToStore) } : {}),
        ...(agentChanged ? { delegatedToAgentId: agentId ?? null } : {}),
      })
    );

  return (
    <>
      {recurrence ? (
        <div className="-mx-3 flex flex-col gap-2 border-b border-border px-3 pb-3">
          <FormRow label="Next" plain>
            <NextValue recurrence={recurrence} />
          </FormRow>
          <FormRow label="Last run" plain>
            <LastRunValue recurrence={recurrence} />
          </FormRow>
        </div>
      ) : (
        <p className="text-sm font-medium">Repeat {refId}</p>
      )}
      <div className={cn("flex flex-col gap-3", projectId && SCHEDULE_DIVIDER_CLASS)}>
        <RecurrenceRuleForm rule={rule} timezone={timezone} onRuleChange={changeRule} onTimezoneChange={setTimezone} autoFocus />
        <ValueColumn>
          {invalid ? (
            <p className="text-xs text-destructive">{invalid}</p>
          ) : (
            <div className="space-y-0.5 text-xs">
              <p>{describeRule(rule)}</p>
              <p className="text-muted-foreground">
                {previewLabel}: {previewDates}
              </p>
            </div>
          )}
        </ValueColumn>
      </div>
      {projectId ? (
        <div className="flex flex-col gap-1.5">
          <FormRow label="Create in">
            <CreateInPicker projectId={projectId} value={createIn} onChange={setCreateIn} />
          </FormRow>
          {createIn?.gone ? (
            <ValueColumn>
              <TargetListWarning name={createIn.name} />
            </ValueColumn>
          ) : null}
        </div>
      ) : null}
      <label className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
        Add the date to occurrence names
        <Switch checked={datePrefix} onCheckedChange={setDatePrefix} />
      </label>
      {projectId ? (
        <div className="flex flex-col gap-2">
          <label className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
            Start a thread for every occurrence
            <Switch checked={startThread} onCheckedChange={setStartThread} />
          </label>
          {startThread ? (
            <>
              <StoredThreadComposer
                key={composerKey}
                placeholder="Prompt for every occurrence's thread. Type / to insert a saved prompt."
                projectId={projectId}
                profiles={profiles}
                value={threadDraft}
                onChange={setThreadDraft}
                projectAgents={projectAgents ?? []}
                projectAgentId={agentId}
                onProjectAgentChange={changeAgent}
                onWorkflowChange={changeWorkflow}
              />
              {/* Under the composer, whose pickers fix them ("Pick one in the composer"). */}
              {profileGone && !actingUserGone ? <CliProfileWarning editor /> : null}
              {recurrence?.agentGone && !agentChanged && !profileGone && !actingUserGone ? <AgentWarning editor /> : null}
              {recurrence?.thread?.workflow?.gone && threadDraft.workflow?._id === recurrence.thread.workflowId && !profileGone && !actingUserGone ? (
                <WorkflowWarning editor />
              ) : null}
              {noProfiles ? (
                <p className="text-xs text-muted-foreground">
                  Connect a CLI profile to start a thread.{" "}
                  <a href={externalRoutes.docsCliSetupAndConnect} target="_blank" rel="noopener noreferrer" className="text-primary underline">
                    Learn how
                  </a>
                  .
                </p>
              ) : threadProblem && !profileGone ? (
                <p className="text-xs text-destructive">{threadProblem}</p>
              ) : null}
              {check.fields}
              {/* A Workflow run is not one thread, so it ignores the switch. */}
              {threadDraft.workflow ? null : (
                <div className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
                  {/* Not a wrapping label: it would hand its clicks to the info button. */}
                  <span className="flex items-center gap-1">
                    <label htmlFor="recurrence-background-thread" className="cursor-pointer">
                      Run in a background thread
                    </label>
                    <RecurrenceInfo label="About background threads">
                      Keeps the thread out of the thread list. It still shows in Watch Tower and in Background threads.
                    </RecurrenceInfo>
                  </span>
                  <Switch id="recurrence-background-thread" checked={backgroundThread} onCheckedChange={setBackgroundThread} />
                </div>
              )}
            </>
          ) : null}
        </div>
      ) : null}
      {actingUserGone ? <ActingUserWarning name={recurrence.actingUser.name} /> : null}
      {pickingMachine && projectId ? (
        <div className={FOOTER_CLASS}>
          <RunOnMachinePicker
            projectId={projectId}
            busy={saving}
            script={script}
            onRun={(target) => act(() => runNow({ target, skipPrecheck: pickingMachine.skipPrecheck, authorizedScript: script }))}
            onCancel={() => setPickingMachine(null)}
          />
        </div>
      ) : confirmingRemove ? (
        <div className={FOOTER_CLASS}>
          <p className="mr-auto text-xs text-muted-foreground">Remove repeat? {removeRepeatDescription(recurrence?.thread ? "stored" : "none")}</p>
          <Button variant="ghost" size="sm" disabled={saving} onClick={() => setConfirmingRemove(false)}>
            Cancel
          </Button>
          <Button variant="destructive" size="sm" disabled={saving} onClick={() => act(remove)}>
            Remove repeat
          </Button>
        </div>
      ) : (
        <div className={FOOTER_CLASS}>
          {recurrence ? (
            <>
              {/* Closing on success would drop an unsaved draft. A disabled button gets no hover, so its wrapper says why. */}
              <span title={busyReason ?? (canRun ? undefined : "Reopen the task to run it")}>
                <Button variant="ghost" size="sm" disabled={saving || !unchanged || !canRun} onClick={() => run()}>
                  Run now
                </Button>
                {script ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" className="px-1" aria-label="Run options" disabled={saving || !unchanged || !canRun}>
                        <ChevronDown />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onSelect={() => run(true)}>Skip precheck and run now</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </span>
              {/* Pausing sends only `paused`, so it waits until the draft is saved. */}
              <span title={busyReason}>
                <Button variant="ghost" size="sm" disabled={saving || !unchanged} onClick={() => act(() => setPaused(!recurrence.paused))}>
                  {recurrence.paused ? "Resume" : "Pause"}
                </Button>
              </span>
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
              saving || (checkChanged && check.invalid) || (unchanged && !actingUserGone) || invalid !== null || threadProblem !== null || (needsOwnProfile && profilesLoading)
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
