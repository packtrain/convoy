"use client";

import { usePrecheckFields } from "@/components/blocks/thread/precheck-fields";

import { useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { eventChoice, readsOutsiders } from "@convoy/integrations";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { AlertTriangle, Hash, type LucideIcon } from "lucide-react";
import { SheetSelect } from "@/components/blocks/mobile/mobile-sheet-menu";
import { SettingsCatalogDeleteDialog } from "@/components/blocks/settings-catalog/settings-catalog-delete-dialog";
import { NotFoundState } from "@/components/blocks/not-found-state";
import {
  StoredThreadComposer,
  applyAgentSeed,
  canHoldWorktree,
  isOwnTarget,
  threadDraftKey,
  toStoredComposer,
  toThreadDraft,
  type ThreadDraft,
} from "@/components/blocks/thread/stored-thread-composer";
import {
  SettingsActions,
  SettingsFormGrid,
  SettingsPageContainer,
  SettingsPageHeader,
  SettingsTwoColumnSection,
} from "@/components/custom/settings-layout";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { InfoPopover } from "@/components/custom/info-popover";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Checkbox } from "@/components/ui/checkbox";
import { InputGroupTextarea } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ACTION_CATALOG,
  TRIGGER_CATALOG,
  actionFits,
  fieldsOf,
  isDefaultPrompt,
  type AutomationActionKind,
  type SentAction,
  type AutomationCondition,
  type AutomationAbout,
  type AutomationEventSource,
  type AutomationTriggerKind,
  type GeneratePrGuideAction,
  type ProjectRunComposer,
  type StartThreadAction,
} from "@/convex/lib/contracts/automations";
import { eventVariables, unknownVariables, variableLabel, variableNames } from "@/convex/lib/contracts/eventVariables";
import type { AutomationReturn } from "@/convex/automations/lib/validators";
import type { AutomationToolList } from "@/convex/integrations/lib/validators";
import type { EventBlock, EventField } from "@/convex/lib/contracts/integrations";
import { AutomationTools, EventUsage, OutsideTextWarning } from "@/components/blocks/integrations";
import { GUIDE_PROMPT_MAX } from "@/convex/lib/contracts/github";
import { DEFAULT_GUIDE_INSTRUCTIONS } from "@/lib/github/guide-prompt";
import { AutomationTaskFields, type CreateTaskDraft } from "./automation-task-fields";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { useDevSetting } from "@/lib/dev-mode/use-dev-mode";
import { showConvexErrorToast } from "@/lib/errors";
import { editsText, visibleName } from "@/lib/integrations/naming";
import { AppLink, appRoute, useNavigation, useUnsavedChangesGuard } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { createEmptyThreadComposerDocument } from "@/lib/slash-commands/composer";
import { cn } from "@/lib/utils";
import { AUTOMATION_TEMPLATES, type AutomationTemplate, ACTION_UI, automationProblem, pausedText, problemNextStep, ruleInWords } from "./automation-catalog";
import { AutomationConditions, isKnownCondition } from "./automation-conditions";
import { AutomationRuns, AutomationRunsSkeleton } from "./automation-runs";
import { EventSettings, eventSourceKey, missingSetting, useConnectionEvents } from "./event-settings";
import { FieldError } from "./field-error";
import { TriggerPicker } from "./trigger-picker";
import { useConditionOptions, useRepositoryNames, useTaskConditionOptions } from "./use-condition-options";

type Props = { mode: "create"; template?: string } | { mode: "detail"; automationId: string };

type Tab = "edit" | "runs";

const FORM_CLASS = "flex flex-col gap-6";

const PAGE_CLASS = "flex min-h-0 w-full flex-1 flex-col items-center px-6 pb-24 pt-10 md:pb-6 md:pt-12";

/** An Automation's page, for New and Edit (docs/specs/automations.md#ui). */
export function AutomationSettingsPage(props: Props) {
  const { organizationId, organizationSlug, projectAlias } = useCurrentOrgProject();
  const { search, hash } = useNavigation().location;
  // The hash is from when the runs were below the form.
  const tab: Tab = props.mode === "detail" && (new URLSearchParams(search).get("tab") === "runs" || hash === "#automation-runs") ? "runs" : "edit";
  const project = useQuery(api.projects.core.getByAlias, projectAlias ? { organizationId, alias: projectAlias } : "skip");
  const automation = useQuery(api.automations.core.get, props.mode === "detail" ? { automationId: props.automationId } : "skip");
  // With the automation, so the form opens on what both were at one moment (docs/specs/connectors.md#allow-for-an-automation).
  const toolList = useQuery(api.integrations.automationTools.get, props.mode === "detail" ? { automationId: props.automationId } : "skip");
  const listHref = appRoute.projectSettings(organizationSlug, projectAlias ?? "", "automations");

  if (project === undefined || (props.mode === "detail" && (automation === undefined || toolList === undefined))) {
    return (
      <main className={PAGE_CLASS}>
        <AutomationPageSkeleton tab={props.mode === "detail" ? tab : null} />
      </main>
    );
  }
  if (!project || (props.mode === "detail" && (!automation || automation.projectId !== project._id))) {
    return (
      <main className={PAGE_CLASS}>
        <NotFoundState
          title="Automation not found"
          action={
            <Button variant="outline" asChild>
              <AppLink href={listHref}>Back to automations</AppLink>
            </Button>
          }
        />
      </main>
    );
  }
  const template = props.mode === "create" ? AUTOMATION_TEMPLATES.find((item) => item.id === props.template) : undefined;
  return (
    <main className={PAGE_CLASS}>
      <AutomationForm
        key={automation?._id ?? template?.id ?? "new"}
        template={template}
        projectId={project._id}
        automation={automation ?? null}
        tab={tab}
        toolList={toolList ?? null}
        listHref={listHref}
        organizationSlug={organizationSlug}
        projectAlias={projectAlias ?? ""}
        integrationsHref={appRoute.projectSettings(organizationSlug, projectAlias ?? "", "integrations")}
        pullRequestSettingsHref={appRoute.projectSettings(organizationSlug, projectAlias ?? "", "pull-requests")}
        watchTowerHref={appRoute.projectWatchTower(organizationSlug, projectAlias ?? "")}
        backgroundThreadsHref={appRoute.projectThreadsView(organizationSlug, projectAlias ?? "", "background")}
      />
    </main>
  );
}

const DEFAULT_TRIGGER: AutomationTriggerKind = "pull_request.opened";

const ABOUT_NOUN: Record<AutomationAbout, string> = { pull_request: "pull request", issue: "issue", task: "task", commit: "commit", connection_event: "event" };
const NAME_PLACEHOLDER: Record<AutomationAbout, string> = { pull_request: "Review pull requests", issue: "Triage new issues", task: "Develop ready tasks", commit: "Fix failing checks", connection_event: "Follow up on new events" };

/** A new thread: its Trigger's default prompt and a worktree per run. */
function newDraft(trigger: AutomationTriggerKind, prompt?: string): ThreadDraft {
  return { ...toThreadDraft(null), text: prompt ?? TRIGGER_CATALOG[trigger].prompt, workspace: "worktree" };
}

/** A Guide stores no prompt and always runs in a new worktree (docs/specs/automations.md#generate-a-pr-guide). */
function asGuide(draft: ThreadDraft): ThreadDraft {
  return { ...draft, text: "", document: createEmptyThreadComposerDocument(), workspace: "worktree" };
}

function AutomationForm({
  template,
  projectId,
  automation,
  tab,
  toolList,
  listHref,
  organizationSlug,
  projectAlias,
  integrationsHref,
  pullRequestSettingsHref,
  watchTowerHref,
  backgroundThreadsHref,
}: {
  projectId: Id<"projects">;
  template?: AutomationTemplate;
  automation: AutomationReturn | null;
  tab: Tab;
  toolList: AutomationToolList | null;
  listHref: ReturnType<typeof appRoute.projectSettings>;
  organizationSlug: string;
  projectAlias: string;
  integrationsHref: ReturnType<typeof appRoute.projectSettings>;
  pullRequestSettingsHref: ReturnType<typeof appRoute.projectSettings>;
  watchTowerHref: ReturnType<typeof appRoute.projectWatchTower>;
  backgroundThreadsHref: ReturnType<typeof appRoute.projectThreadsView>;
}) {
  const navigation = useNavigation();
  const runsTab = useRef<HTMLButtonElement>(null);
  const changeTab = (next: string) => {
    if (automation) navigation.replace(appRoute.projectAutomationDetail(organizationSlug, projectAlias, automation._id, next === "runs" ? "runs" : undefined));
  };
  const { canUseThreads, canEditProject } = useProjectPermissions(projectId);
  // Changes compare against the row as the form opened, so another tab's save never reads as a local edit.
  const [initial] = useState(() => {
    const thread = automation?.actions.find((action) => action.kind === "start_thread");
    const guide = automation?.actions.find((action) => action.kind === "generate_pr_guide");
    const task = automation?.actions.find((action) => action.kind === "create_task");
    const trigger = automation?.trigger.kind ?? template?.trigger ?? DEFAULT_TRIGGER;
    return {
      name: automation?.name ?? template?.name ?? "",
      triggerKind: trigger,
      source: automation?.trigger.source,
      conditions: automation?.trigger.conditions ?? ([] as AutomationCondition[]),
      outsideAuthors: automation?.trigger.outsideAuthors === true,
      actionKind: automation?.actions[0]?.kind ?? template?.action ?? ("start_thread" as AutomationActionKind),
      // A Guide's selectors carry over to a thread, which gets the Trigger's prompt.
      draft: thread
        ? toThreadDraft(thread.composer)
        : guide && "profileId" in guide.composer
          ? { ...toThreadDraft(guide.composer), text: TRIGGER_CATALOG[trigger].prompt }
          : newDraft(trigger, template?.prompt),
      runAs: automation?.runAs ?? ("member" as const),
      // A project run stores only its runtime (docs/specs/automations.md#run-as-project).
      // The stored runtime with the model, effort and mode the CLI may have set; the form changes only the runtime.
      projectComposer: guide && !("profileId" in guide.composer) ? guide.composer : ({ cliType: DEFAULT_PROJECT_CLI_TYPE } as ProjectRunComposer),
      agentId: thread?.projectAgentId as string | undefined,
      background: thread?.background ?? true,
      checkScript: thread?.checkScript,
      skipReason: thread?.skipReason,
      checkTimeoutSeconds: thread?.checkTimeoutSeconds,
      // Null runs the Guide on the project's Guide prompt.
      guidePrompt: guide?.guidePrompt ?? null,
      task: { listKey: task?.listKey ?? "", taskTypeKey: task?.taskTypeKey, labelId: task?.labelId, title: task?.title, description: task?.description } as CreateTaskDraft,
      // Create a task starts no thread until the checkbox asks for one.
      startThread: task ? thread !== undefined : false,
      // Only a saved thread has a worktree preference the rescan guard protects.
      hadThread: (thread ?? guide) !== undefined,
    };
  });
  // What the page shows, for Convoy to compare when an admin allows something. Their own click on Allow moves it on.
  const [review, setReview] = useState(toolList?.review);
  const [name, setName] = useState(initial.name);
  const [triggerKind, setTriggerKind] = useState<AutomationTriggerKind>(initial.triggerKind);
  // Set exactly while the Trigger is a connection's event.
  const [source, setSource] = useState<AutomationEventSource | undefined>(initial.source);
  const [conditions, setConditions] = useState<AutomationCondition[]>(initial.conditions);
  const [outsideAuthors, setOutsideAuthors] = useState(initial.outsideAuthors);
  const about = TRIGGER_CATALOG[triggerKind].about;
  const [actionKind, setActionKind] = useState<AutomationActionKind>(initial.actionKind);
  const [task, setTask] = useState(initial.task);
  const [startThread, setStartThread] = useState(initial.startThread);
  const startsThread = actionKind === "start_thread" || (actionKind === "create_task" && startThread);
  const guides = actionKind === "generate_pr_guide";
  // Null until an admin changes the list here.
  const [chosenTools, setChosenTools] = useState<AutomationToolList["tools"] | null>(null);
  const tools = chosenTools ?? toolList?.tools ?? [];
  // Without the preview nobody can connect a service, so only what is there shows.
  const hasPreview = useDevSetting("connectionsPreview");
  const showsTools = hasPreview || !!toolList?.tools.length;
  const [runAs, setRunAs] = useState(initial.runAs);
  const [projectComposer, setProjectComposer] = useState<ProjectRunComposer>(initial.projectComposer);
  // A new runtime drops the model and effort, which belong to the old one, as the CLI does; the saved runtime gets its own back.
  const setProjectCliType = (cliType: string) =>
    setProjectComposer((current) =>
      current.cliType === cliType ? current : cliType === initial.projectComposer.cliType ? initial.projectComposer : { cliType: cliType as ProjectRunComposer["cliType"] }
    );
  const projectCliType = projectComposer.cliType;
  // Only Generate a PR Guide runs as Project, so another Action falls back to Me.
  const projectRun = guides && runAs === "project";
  const runAsChanged = (projectRun ? "project" : "member") !== initial.runAs || (projectRun && projectCliType !== initial.projectComposer.cliType);
  const projectWorkspace = useQuery(api.automations.core.projectWorkspace, projectRun ? { projectId } : "skip");
  const retryProjectWorkspace = useMutation(api.automations.core.retryProjectWorkspace);
  // Generate a PR Guide stores the composer's selectors and no prompt.
  const usesComposer = startsThread || guides;
  // Each read serves one kind of Trigger: a task Trigger names no repository, and a pull request one no List.
  const onRepository = about === "task" || about === "connection_event" ? null : projectId;
  const conditionOptions = useConditionOptions(onRepository, about === "issue");
  const repositoryNames = useRepositoryNames(onRepository);
  // Create a task picks a List and a label from the same read.
  const taskOptions = useTaskConditionOptions(about === "task" || actionKind === "create_task" ? projectId : null);
  const [draft, setDraft] = useState<ThreadDraft>(initial.draft);
  const [agentId, setAgentId] = useState<string | undefined>(initial.agentId);
  const [background, setBackground] = useState(initial.background);
  const [customGuidePrompt, setCustomGuidePrompt] = useState<string | null>(initial.guidePrompt);
  // Custom starts from the project's Guide prompt; null there is the built-in one.
  const projectGuidePrompt = useQuery(api.integrations.github.guides.getPrompt, guides ? { projectId } : "skip");
  // Bumped when an agent seeds the prompt: the editor owns the text otherwise.
  const [composerKey, setComposerKey] = useState(0);
  const [saving, setSaving] = useState(false);
  // True until the next page is there. A second save would say what this page showed before the first.
  const [leaving, startLeaving] = useTransition();
  // Errors wait for the first Save, as GitHub's and Linear's forms do (UXR OS-2801).
  const [attempted, setAttempted] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const { profiles, isLoading: profilesLoading } = useCliProfiles(projectId, { withModelCatalogs: true });
  const projectAgents = useQuery(api.agents.projectAgents.listByProject, { projectId });
  const hasRepository = useQuery(api.automations.core.hasConnectedRepository, onRepository ? { projectId } : "skip");
  // A new Automation runs as its creator, and saving a rule edit makes the saver its Acting user.
  const viewer = useQuery(api.users.core.current, {});
  const create = useMutation(api.automations.core.create);
  const update = useMutation(api.automations.core.update);
  const remove = useMutation(api.automations.core.remove);

  // A path that cannot hold a worktree hides the choice, so it saves as Work locally.
  const draftToStore = isOwnTarget(draft, profiles) && !canHoldWorktree(draft, profiles) ? { ...draft, workspace: undefined } : draft;
  const checkouts = useQuery(
    api.automations.core.checkouts,
    onRepository && usesComposer && !projectRun && draftToStore.profileId && draftToStore.pathId
      ? { projectId, profileId: draftToStore.profileId as Id<"cliProfiles">, pathId: draftToStore.pathId, ...(guides ? { workspace: "worktree" as const } : draftToStore.workspace ? { workspace: draftToStore.workspace } : {}) }
      : "skip"
  );
  const isNew = automation === null;
  const directory = profiles.find((profile) => profile._id === draftToStore.profileId)?.paths.find((entry) => entry.id === draftToStore.pathId)?.path;
  const reviewedPaths = onRepository ? checkouts?.flatMap((row) => row.path ? [`${row.repository}=${row.path}`] : []) : directory ? [directory] : undefined;
  const check = usePrecheckFields(initial, JSON.stringify([draftToStore.profileId, draftToStore.pathId, draftToStore.workspace, about]), reviewedPaths, !canUseThreads, about === "connection_event");
  // The user's edits, before the fallback above: a path a rescan turned into a folder is no edit.
  // Swapping an unedited default prompt is the server's on a Trigger change too, so the swap alone is no edit.
  const initialDraft = isDefaultPrompt(toStoredComposer(initial.draft).prompt, initial.triggerKind) ? { ...initial.draft, text: TRIGGER_CATALOG[triggerKind].prompt } : initial.draft;
  const storedKey = (value: ThreadDraft) => threadDraftKey(guides ? asGuide(value) : value);
  const threadChanged =
    (startsThread && check.changed) ||
    storedKey(draft) !== storedKey(initialDraft) ||
    (guides ? customGuidePrompt !== initial.guidePrompt : agentId !== initial.agentId || background !== initial.background);
  const taskChanged = JSON.stringify(task) !== JSON.stringify(initial.task) || startThread !== initial.startThread;
  const actionChanged =
    isNew || actionKind !== initial.actionKind || runAsChanged || (actionKind === "create_task" && taskChanged) || (usesComposer && (projectRun ? customGuidePrompt !== initial.guidePrompt : threadChanged));
  const keptOutsideAuthors = about === "issue" && outsideAuthors;
  const triggerChanged =
    !isNew && (triggerKind !== initial.triggerKind || eventSourceKey(source) !== eventSourceKey(initial.source) || JSON.stringify(conditions) !== JSON.stringify(initial.conditions) || keptOutsideAuthors !== initial.outsideAuthors);
  // The Trigger and thread need `CLI_THREAD`; a rename needs managing it (docs/specs/automations.md#permissions).
  // A project run is a project admin's to change (docs/specs/automations.md#run-as-project).
  const canEditRule = canUseThreads && (initial.runAs !== "project" || canEditProject);
  const events = useConnectionEvents(projectId, canEditRule && (hasPreview || initial.source !== undefined));
  const eventConnection = events.connections?.find((row) => row.connectionId === source?.connectionId);
  const event = eventConnection?.events?.find(({ slug }) => slug === source?.event);
  // Until its catalog is read, the event has every shared name and none of its own, so nothing warns too early.
  const eventFields = useMemo(() => {
    const from = source && { provider: source.provider, event: source.event, service: source.service, fields: event?.fields ?? [], shared: event?.shared };
    return { variables: eventVariables(triggerKind, from), source: from };
  }, [triggerKind, source, event]);
  /** “Issue opened” has no Branch, so … */
  const unknownWarning = (texts: string[], so: (many: boolean) => string) => {
    const names = unknownVariables(variableNames(texts), eventFields.variables, eventFields.source);
    if (names.length === 0) return null;
    const trigger = `“${visibleName(source?.name ?? TRIGGER_CATALOG[triggerKind].label)}”${source ? ` in ${visibleName(source.service)}` : ""}`;
    return `${trigger} has no ${new Intl.ListFormat("en", { type: "disjunction" }).format(names.map((name) => visibleName(variableLabel(name))))}, so ${so(names.length > 1)}.`;
  };
  const promptWarning = startsThread ? unknownWarning([draft.text], (many) => `the agent reads ${many ? "them" : "it"} as empty`) : null;
  // What is saved for this event stays valid when the catalog changes. Another one is checked again, with each condition.
  const eventChanged = eventSourceKey(source) !== eventSourceKey(initial.source);
  const missing = isNew || eventChanged ? missingSetting(event, source) : null;
  const lostCondition = event && eventChanged ? conditions.find((condition) => !isKnownCondition(fieldsOf(triggerKind, event.fields), condition)) : undefined;
  const conditionProblem = lostCondition
    ? `This event has no “${visibleName(lostCondition.label ?? lostCondition.field)}” anymore. Remove the condition`
    : conditions.some((condition) => !condition.values.some((value) => value.trim())) ? "Pick a value for each condition, or remove it" : null;
  const nameChanged = isNew || name.trim() !== initial.name;
  const nameProblem = name.trim() ? null : "Name the automation";
  // Saving the thread makes the saver the Acting user, so it needs their own profile and path.
  const profileProblem =
    usesComposer && !projectRun && (actionChanged || triggerChanged) && !profilesLoading && !isOwnTarget(draft, profiles) ? "Pick your CLI profile and path in the composer" : null;
  const promptProblem = !actionChanged
    ? null
    : startsThread && !draft.text.trim()
      ? "Write a prompt for the thread"
      : guides && customGuidePrompt?.trim() === ""
        ? "Write a Guide prompt, or use the workspace's"
        : null;
  // A stored worktree path a rescan turned into a folder: an edit must not quietly switch to Work locally.
  const worktreeProblem =
    startsThread && actionChanged && initial.hadThread && initial.draft.workspace === "worktree" && draft.workspace === "worktree" && draftToStore.workspace !== "worktree"
      ? "This path can no longer hold a worktree. Pick a repository path in the composer"
      : null;
  // Its agent checks out the pull request, which must not happen in the member's own checkout.
  const guideWorktreeProblem =
    guides && !projectRun && (actionChanged || triggerChanged) && isOwnTarget(draft, profiles) && !canHoldWorktree(draft, profiles)
      ? "A Guide runs in a new worktree. Pick a repository path in the composer"
      : null;
  const listProblem = actionKind === "create_task" && !task.listKey ? "Pick a List for the new task" : null;
  const canRename = isNew ? canEditRule : automation.canManage;
  const readOnly = !canEditRule && !canRename;
  // An automation that starts no thread, or runs as Project, has no list.
  const toolsChanged = startsThread && !projectRun && chosenTools !== null;
  // What an admin's save allows, so it says what they saw, and approving what was saved before isn't offered next to it.
  const ruleEdited = actionChanged || triggerChanged || toolsChanged;
  const unchanged = !isNew && !nameChanged && !ruleEdited;
  // A save also asks Composio again for an event that it refused.
  const canRetry = !!automation?.eventError && automation.canManage;
  // Each problem blocks Save only where the viewer may fix it, so a rename-only member is never stopped by one they can't see.
  const composerProblems = [profileProblem, guideWorktreeProblem, worktreeProblem, promptProblem].filter((problem): problem is string => problem !== null);
  const ruleProblems = canEditRule ? [...composerProblems, missing && `${missing.label} is required`, conditionProblem, listProblem] : [];
  const problems = [canRename ? nameProblem : null, ...ruleProblems];
  const shown = (problem: string | null) => (attempted && canEditRule ? problem : null);
  const shownName = attempted && canRename ? nameProblem : null;
  // Another member's Automation runs on their profile, which reads as no pick in this viewer's composer; not when the banner says it is gone.
  const targetGone = automation?.lastRun?.reason === "unavailable" && (automation.lastRun.missing === "cli_profile" || automation.lastRun.missing === "path");
  const othersProfile =
    automation !== null && viewer != null && automation.actingUser._id !== viewer._id && canEditRule && !actionChanged && !triggerChanged && !targetGone ? automation.actingUser.name : null;
  // New counts as edited once anything differs from the initial draft.
  const edited = isNew
    ? name.trim() !== initial.name || triggerKind !== initial.triggerKind || source !== undefined || conditions.length > 0 || keptOutsideAuthors || actionKind !== initial.actionKind || taskChanged || threadChanged || toolsChanged
    : !unchanged;
  // A Save in flight navigates on its own.
  const leaveGuard = useUnsavedChangesGuard(!readOnly && !saving && !leaving && edited);
  const viewerUser = viewer ? { name: viewer.name, avatarUrl: viewer.avatarUrl } : null;
  const runAsUser = !automation || actionChanged || triggerChanged ? (viewerUser ?? automation?.actingUser ?? null) : automation.actingUser;

  const changeAgent = (next: string | undefined) => {
    const { draft: seededDraft, seeded } = applyAgentSeed(draft, projectAgents ?? [], { from: agentId, to: next });
    setDraft(seededDraft);
    setAgentId(next);
    if (seeded) setComposerKey((key) => key + 1);
  };

  const changeTrigger = (next: AutomationTriggerKind, nextSource?: AutomationEventSource, nextFields?: EventField[]) => {
    // A condition the new Trigger has no such field for is dropped (docs/specs/automations.md#ui). Convoy's "repository" isn't another service's.
    const before = fieldsOf(triggerKind, event?.fields);
    const after = fieldsOf(next, nextFields);
    setConditions((current) =>
      current.flatMap((condition) => {
        const field = isKnownCondition(after, condition) && after.find(({ path }) => path === condition.field);
        const isSame = field && (source === undefined) === (nextSource === undefined) && before.some(({ path, kind }) => path === field.path && kind === field.kind);
        return isSame ? [nextSource ? { ...condition, label: field.label } : condition] : [];
      })
    );
    // An unedited default prompt follows the Trigger (docs/specs/automations.md#default-prompts).
    if (isDefaultPrompt(toStoredComposer(draft).prompt, triggerKind)) {
      setDraft({ ...draft, text: TRIGGER_CATALOG[next].prompt });
      setComposerKey((key) => key + 1);
    }
    // An Action that no longer fits falls back to Start a thread.
    if (!actionFits(actionKind, next)) setActionKind("start_thread");
    setTriggerKind(next);
    setSource(nextSource);
  };

  const threadAction = (): StartThreadAction => {
    // No workflow is picked here, so the stored composer has none.
    return { kind: "start_thread", composer: toStoredComposer(draftToStore), ...(agentId ? { projectAgentId: agentId as Id<"projectAgents"> } : {}), background, ...check.action };
  };
  // Create a task, then Start a thread on it when the checkbox asks (docs/specs/automations.md#create-a-task).
  const actions = (): SentAction[] => {
    if (actionKind === "start_thread") return [threadAction()];
    if (guides) {
      const guide: GeneratePrGuideAction = {
        kind: "generate_pr_guide",
        composer: projectRun ? projectComposer : toStoredComposer(asGuide(draftToStore)),
        ...(customGuidePrompt !== null ? { guidePrompt: customGuidePrompt } : {}),
      };
      return [guide];
    }
    const created: SentAction = {
      kind: "create_task",
      listKey: task.listKey,
      ...(task.taskTypeKey ? { taskTypeKey: task.taskTypeKey } : {}),
      ...(task.labelId ? { labelId: task.labelId as Id<"projectLabels"> } : {}),
      // Left out, they would stay as they were.
      title: task.title ?? null,
      description: task.description ?? null,
    };
    return startThread ? [created, threadAction()] : [created];
  };
  const actionKinds: AutomationActionKind[] = actionKind === "create_task" && startThread ? ["create_task", "start_thread"] : [actionKind];
  const trigger = { kind: triggerKind, conditions, ...(keptOutsideAuthors ? { outsideAuthors: true } : {}), ...(source ? { source } : {}) };

  const save = async () => {
    if (problems.some(Boolean)) {
      setAttempted(true);
      // Focus the first problem's field, or the message when it has none, so a keyboard user lands on it.
      requestAnimationFrame(() => {
        const error = document.querySelector<HTMLElement>("[data-automation-error]");
        if (!error) return;
        const field = error.dataset.field ? document.getElementById(error.dataset.field) : null;
        error.scrollIntoView({ block: "center", behavior: "smooth" });
        (field ?? error).focus({ preventScroll: true });
      });
      return;
    }
    setSaving(true);
    try {
      const approval = {
        ...(startsThread && check.authorized ? { authorizePrecheck: reviewedPaths } : {}),
        ...(toolsChanged ? { tools: tools.map(({ connectionId, operation, name, destructive }) => ({ connectionId, operation, name, destructive })) } : {}),
      };
      if (automation) {
        await update({
          ...approval,
          automationId: automation._id,
          ...(ruleEdited ? { review } : {}),
          ...(nameChanged ? { name } : {}),
          ...(triggerChanged ? { trigger } : {}),
          ...(actionChanged ? { actions: actions() } : {}),
          ...((projectRun ? "project" : "member") !== initial.runAs ? { runAs: projectRun ? ("project" as const) : ("member" as const) } : {}),
        });
      } else {
        await create({ projectId, name, trigger, actions: actions(), ...approval, ...(projectRun ? { runAs: "project" as const } : {}) });
      }
      startLeaving(() => navigation.push(listHref));
    } catch (error) {
      showConvexErrorToast(error, "Could not save the automation");
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!automation) return;
    try {
      await remove({ automationId: automation._id });
      navigation.push(listHref);
    } catch (error) {
      showConvexErrorToast(error, "Could not delete the automation");
    }
  };

  const confirmTools = useMutation(api.automations.core.confirmTools);
  const [confirming, setConfirming] = useState(false);
  const confirmList = async () => {
    if (!automation || review === undefined) return;
    setConfirming(true);
    try {
      const next = await confirmTools({ automationId: automation._id, review });
      // A Convoy from before OS-3476 says nothing.
      if (next) setReview(next);
    } catch (error) {
      showConvexErrorToast(error, "Could not approve the edit");
    } finally {
      setConfirming(false);
    }
  };
  const setPaused = useMutation(api.automations.core.setPaused);
  const resume = async () => {
    if (!automation) return;
    try {
      await setPaused({ automationId: automation._id, paused: false });
    } catch (error) {
      showConvexErrorToast(error, "Could not resume the automation");
    }
  };
  // The live row, not the form's snapshot: a resume elsewhere clears the warning.
  // The Integrations section has its own warning, with the button for it.
  const problem = automation ? automationProblem({ ...automation, toolsPaused: undefined, startBlock: undefined, eventError: undefined }) : null;
  const nextStep = automation ? problemNextStep(automation) : null;
  // An automation on a connection's event doesn't start at all until an admin allows it (docs/specs/connectors.md#who-may-use-an-event).
  const service = visibleName(automation?.trigger.source?.service ?? "");
  const lost = automation?.trigger.source?.settings.find(({ name }) => eventChoice(automation.trigger.source!.provider, name)?.resource);
  const blocks: Record<EventBlock, string> = {
    gone: `This automation doesn’t start, because the ${service} connection it used is gone. Pick another trigger.`,
    resource: `This automation doesn’t start, because the ${service} connection can’t use ${visibleName(String(lost?.shown ?? lost?.value))} anymore. Pick another ${visibleName(lost?.label ?? "").toLowerCase()}.`,
    // One click allows the edits too.
    waiting: `${toolList?.paused ? `${editsText(toolList.paused)}. ` : ""}This automation doesn’t start on ${service} events until ${canEditProject ? "you allow" : "a workspace admin allows"} it.`,
  };
  const block = automation?.startBlock;
  const notStarting = block ? blocks[block] : toolList?.paused ? pausedText(toolList.paused, canEditProject, false) : null;
  // An edit since the page opened isn't in the form, so Convoy would refuse to approve it.
  const approve = (label: string) => {
    if (!canEditProject) return null;
    if (toolList?.review !== review)
      return (
        <Button size="sm" variant="outline" onClick={leaveGuard.reload}>
          Reload
        </Button>
      );
    return ruleEdited ? null : (
      <Button size="sm" variant="outline" disabled={confirming} onClick={() => void confirmList()}>
        {label}
      </Button>
    );
  };
  const listsHref = appRoute.projectSettings(organizationSlug, projectAlias, "lists");
  const lastRunFailed = (automation?.lastRun?.reason === "failed" || automation?.lastRun?.reason === "precheck_failed") && problem !== null && automation.pauseReason !== "run_limit" && !automation.goneList;

  // The fit rule: only the Actions the Trigger gives what they need (docs/specs/automations.md#the-fit-rule).
  const actionItems = (Object.keys(ACTION_CATALOG) as AutomationActionKind[])
    .filter((kind) => actionFits(kind, triggerKind))
    .map((kind) => ({ value: kind, label: ACTION_CATALOG[kind].label, icon: ACTION_UI[kind].icon }));

  const form = (
    <>
      <SettingsTwoColumnSection title="Details">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-name">Name</Label>
            <Input
              id="automation-name"
              value={name}
              placeholder={NAME_PLACEHOLDER[about]}
              disabled={!canRename}
              aria-invalid={shownName ? true : undefined}
              aria-describedby={shownName ? "automation-name-error" : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <FieldError id="automation-name-error" field="automation-name" problem={shownName} />
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="When" description="The event that sets the automation off.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-trigger">Trigger</Label>
            <TriggerPicker
              id="automation-trigger"
              kind={triggerKind}
              source={source}
              events={events}
              connection={source?.connectionId === initial.source?.connectionId ? toolList?.connection : null}
              onChange={(next) => changeTrigger(next)}
              onEvent={({ connectionId, provider, service }, { slug, name: eventName, version, fields }) => {
                if (source?.connectionId === connectionId && source.event === slug) return;
                changeTrigger("connection.event", { connectionId, provider, service, event: slug, name: eventName, version, settings: [] }, fields);
              }}
              disabled={!canEditRule}
            />
            {/* What it reads is there to see before anyone allows it. */}
            {source && readsOutsiders(source.provider) ? <OutsideTextWarning where={source.service} startsThread={startsThread} /> : null}
            {automation && source && !triggerChanged ? <EventUsage automationId={automation._id} /> : null}
            {triggerKind === "issue.labeled" ? (
              <p className="text-xs text-muted-foreground">
                A label an issue already has when it opens sets nothing off. For those, add an Issue opened automation with a Labels condition.
              </p>
            ) : null}
            {hasRepository === false ? (
              <p className="text-xs text-muted-foreground">
                No repository is connected yet.{" "}
                <AppLink href={integrationsHref} className="underline underline-offset-4">
                  Connect one in Integrations
                </AppLink>
                .
              </p>
            ) : null}
          </div>
          {source ? (
            <EventSettings
              projectId={projectId}
              source={source}
              event={canEditRule ? event : undefined}
              onChange={(settings) => setSource({ ...source, settings })}
              missing={attempted && missing ? missing.name : null}
              disabled={!canEditRule}
            />
          ) : null}
          {source || TRIGGER_CATALOG[triggerKind].fields.length > 0 ? (
            <div className="col-span-full space-y-2">
              <div className="flex items-center gap-1">
                <Label>Conditions</Label>
                <InfoPopover label="About conditions">All that are set must pass. {about === "commit" ? "None means every branch." : `None means every ${ABOUT_NOUN[about]}.`}</InfoPopover>
              </div>
              <AutomationConditions
                triggerKind={triggerKind}
                conditions={conditions}
                onChange={setConditions}
                options={conditionOptions}
                taskOptions={taskOptions}
                repositoryNames={repositoryNames}
                event={
                  source && {
                    fields: canEditRule ? event?.fields : undefined,
                    target: { projectId, connectionId: source.connectionId as Id<"connectorConnections">, settings: Object.fromEntries(source.settings.map(({ name: setting, value }) => [setting, value])) },
                  }
                }
                disabled={!canEditRule}
              />
              <FieldError problem={shown(conditionProblem)} />
            </div>
          ) : null}
          {about === "issue" ? (
            <CheckboxRow label="Also run for issues from people outside the repository" checked={outsideAuthors} onCheckedChange={setOutsideAuthors} disabled={!canEditRule}>
              Anyone can open an issue in a public repository. A thread started from one reads what a stranger wrote, and a task created from one can set off other automations.
            </CheckboxRow>
          ) : null}
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="Do" description={`What Convoy does with the ${ABOUT_NOUN[about]}. Only the actions that fit this trigger are listed.`}>
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-action">Action</Label>
            <CatalogSelect
              id="automation-action"
              items={actionItems}
              value={actionKind}
              onChange={setActionKind}
              disabled={!canEditRule}
            />
          </div>
          {guides ? (
            <div className="space-y-2 sm:col-span-4">
              <Label htmlFor="automation-guide-prompt">Guide prompt</Label>
              <SheetSelect
                value={customGuidePrompt === null ? "project" : "custom"}
                // The mobile drawer reports a tap on the checked row too, so a draft is kept.
                onValueChange={(next) => setCustomGuidePrompt(next === "custom" ? (customGuidePrompt ?? projectGuidePrompt ?? DEFAULT_GUIDE_INSTRUCTIONS) : null)}
                disabled={!canEditRule}
                title="Guide prompt"
                triggerId="automation-guide-prompt"
                triggerClassName="w-full"
                items={[
                  { value: "project", label: "The workspace's Guide prompt" },
                  { value: "custom", label: "Custom", disabled: projectGuidePrompt === undefined },
                ]}
              />
              {customGuidePrompt !== null ? (
                <p className="text-xs text-muted-foreground">
                  Replaces the workspace&apos;s Guide prompt for this automation. Convoy still adds the pull request, its settled review threads, and how to submit the Guide.
                </p>
              ) : null}
            </div>
          ) : null}
          {actionKind === "create_task" ? (
            <AutomationTaskFields
              about={about}
              value={task}
              onChange={setTask}
              variables={eventFields}
              warning={unknownWarning([task.title ?? "", task.description ?? ""], (many) => `${many ? "they stay" : "it stays"} empty in the task`)}
              options={taskOptions}
              startThread={startThread}
              onStartThreadChange={setStartThread}
              problem={shown(listProblem)}
              disabled={!canEditRule}
            />
          ) : null}
          {projectRun ? (
            // The parent's columns, so the Runtime select is as wide as the Action select above it.
            <div className="col-span-full grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-6 [&>*]:col-span-full">
              <Label htmlFor="automation-project-runtime">Runtime</Label>
              <div className="sm:col-span-4!">
                <SheetSelect
                  value={projectCliType}
                  onValueChange={setProjectCliType}
                  disabled={!canEditRule}
                  title="Runtime"
                  triggerId="automation-project-runtime"
                  triggerClassName="w-full"
                  // A runtime the CLI stored outside the two offered still reads as itself.
                  items={[
                    ...PROJECT_RUN_RUNTIMES.map((runtime) => ({ value: runtime.value as string, label: runtime.label as string })),
                    ...(PROJECT_RUN_RUNTIMES.some((runtime) => runtime.value === projectCliType) ? [] : [{ value: projectCliType, label: projectCliType }]),
                  ]}
                />
              </div>
              {customGuidePrompt !== null ? (
                <Textarea
                  aria-label="Custom Guide prompt"
                  value={customGuidePrompt}
                  onChange={(event) => setCustomGuidePrompt(event.target.value)}
                  maxLength={GUIDE_PROMPT_MAX}
                  rows={10}
                  disabled={!canEditRule}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  Each Guide runs in a new worktree in the automation space, with a prompt Convoy writes from the workspace&apos;s Guide prompt.{" "}
                  <AppLink href={pullRequestSettingsHref} className="underline underline-offset-4 hover:text-foreground">
                    Change it in Pull requests settings
                  </AppLink>
                  .
                </p>
              )}
              {composerProblems.map((problem) => (
                <FieldError key={problem} problem={shown(problem)} />
              ))}
            </div>
          ) : usesComposer ? (
            <div className="col-span-full space-y-2">
              <Label>Thread</Label>
              <div className={canEditRule ? undefined : "opacity-60"} inert={!canEditRule}>
                <StoredThreadComposer
                  // The editor takes the prompt again only when this changes.
                  seedKey={`${composerKey}:${guides}`}
                  projectId={projectId}
                  profiles={profiles}
                  value={draft}
                  onChange={setDraft}
                  // A Guide run takes no agent, whose prompt it would not use.
                  projectAgents={guides ? [] : (projectAgents ?? [])}
                  projectAgentId={guides ? undefined : agentId}
                  onProjectAgentChange={changeAgent}
                  placeholder="Prompt for every thread. Type / for a saved prompt or {{ for an event field."
                  variables={guides ? null : eventFields}
                  worktreeOnly={guides}
                  promptReplacement={
                    guides && customGuidePrompt !== null ? (
                      <InputGroupTextarea
                        aria-label="Custom Guide prompt"
                        value={customGuidePrompt}
                        onChange={(event) => setCustomGuidePrompt(event.target.value)}
                        maxLength={GUIDE_PROMPT_MAX}
                        rows={10}
                        className="max-h-96 px-3 py-3"
                      />
                    ) : guides ? (
                      <p className="px-3 py-3 text-sm text-muted-foreground">
                        Each Guide runs in a new worktree, with a prompt Convoy writes from the workspace&apos;s Guide prompt.{" "}
                        <AppLink href={pullRequestSettingsHref} className="underline underline-offset-4 hover:text-foreground">
                          Change it in Pull requests settings
                        </AppLink>
                        .
                      </p>
                    ) : undefined
                  }
                />
              </div>
              {promptWarning ? <p className="text-xs text-warning">{promptWarning}</p> : null}
              {composerProblems.map((problem) => (
                <FieldError key={problem} problem={shown(problem)} />
              ))}
              {othersProfile ? (
                <p className="text-xs text-muted-foreground">
                  Runs on {othersProfile}&apos;s CLI profile. Pick yours in the composer to run it as you.
                </p>
              ) : null}
            </div>
          ) : null}
          {/* A task names no repository: its thread runs in the composer's path. */}
          {checkouts && checkouts.length > 0 ? (
            <div className="col-span-full space-y-2">
              <Label>Runs in</Label>
              <ul className="divide-y rounded-md border text-sm">
                {checkouts.map((row) => (
                  // The warning takes its own line, so a narrow screen never cuts the repository to fit it.
                  <li key={row.repository} className={row.checkout ? "flex items-center justify-between gap-4 px-3 py-2" : "space-y-0.5 px-3 py-2"}>
                    <span className="block truncate font-medium">{row.repository}</span>
                    {row.checkout ? (
                      <span className="truncate text-muted-foreground">{row.checkout}</span>
                    ) : (
                      // A run checks every checkout before any Action, so it creates no task either.
                      <span className="block text-xs text-warning">
                        {actionKind === "create_task"
                          ? "No checkout on this profile. Runs skip, and create no task, until it has one."
                          : "No checkout on this profile. Runs skip until it has one."}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {startsThread ? check.fields : null}
          {startsThread ? (
            <CheckboxRow label="Background thread" checked={background} onCheckedChange={setBackground} disabled={!canEditRule}>
              Keeps the thread out of the workspace&apos;s thread list. It still shows in{" "}
              <AppLink href={watchTowerHref} className="underline underline-offset-4 hover:text-foreground">
                Watch Tower
              </AppLink>{" "}
              and in{" "}
              <AppLink href={backgroundThreadsHref} className="underline underline-offset-4 hover:text-foreground">
                Background threads
              </AppLink>
              .
            </CheckboxRow>
          ) : null}
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      {startsThread && !projectRun && showsTools ? (
        <SettingsTwoColumnSection title="Integrations" description="What its threads can change without asking.">
          <SettingsFormGrid>
            <div className="col-span-full space-y-3">
              {toolList?.paused && chosenTools === null && !automation?.trigger.source ? <WarningBox action={approve("Approve")}>{pausedText(toolList.paused, canEditProject)}</WarningBox> : null}
              <AutomationTools
                projectId={projectId}
                tools={tools}
                onChange={canEditProject && canEditRule ? setChosenTools : undefined}
                outsideText={keptOutsideAuthors}
                integrationsHref={integrationsHref}
                toolsHref={(connection) => appRoute.projectConnections(organizationSlug, projectAlias, { connection, tab: "agent" })}
              />
            </div>
          </SettingsFormGrid>
        </SettingsTwoColumnSection>
      ) : null}

      <SettingsTwoColumnSection title="Run as" description="Who the automation acts as when it starts a thread, creates a task or writes a Guide.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-run-as">Run as</Label>
            <SheetSelect
              value={projectRun ? "project" : "member"}
              onValueChange={(value) => setRunAs(value === "project" ? "project" : "member")}
              disabled={!canEditRule}
              title="Run as"
              triggerId="automation-run-as"
              triggerClassName="w-full"
              items={[
                {
                  value: "member",
                  label: runAsUser ? (
                    <span className="flex items-center gap-2">
                      <Avatar className="size-5">
                        <AvatarImage src={runAsUser.avatarUrl} alt="" />
                        <AvatarFallback className="text-[10px]">{runAsUser.name.slice(0, 2).toUpperCase()}</AvatarFallback>
                      </Avatar>
                      {runAsUser.name}
                    </span>
                  ) : (
                    "Me"
                  ),
                },
                {
                  value: "project",
                  label: (
                    <span className="flex items-center gap-2">
                      <span className="flex size-5 items-center justify-center rounded-full bg-muted" aria-hidden="true"><Hash className="size-3" /></span>
                      {!guides ? "Workspace, for Generate a PR Guide" : !canEditProject ? "Workspace, for workspace admins" : "Workspace"}
                    </span>
                  ),
                  disabled: !guides || !canEditProject,
                },
              ]}
            />
            {projectRun ? (
              <ProjectWorkspaceStatus
                workspace={projectWorkspace}
                saved={initial.runAs === "project"}
                onRetry={canEditProject ? () => void retryProjectWorkspace({ projectId }).catch((error) => showConvexErrorToast(error, "Could not set up the automation space")) : undefined}
              />
            ) : null}
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsActions
        start={
          automation?.canManage ? (
            <Button variant="destructive" onClick={() => setConfirmingDelete(true)}>
              Delete
            </Button>
          ) : null
        }
      >
        <Button variant="outline" asChild>
          <AppLink href={listHref}>Cancel</AppLink>
        </Button>
        <Button disabled={readOnly || saving || confirming || leaving || (unchanged && !canRetry) || (startsThread && check.invalid) || (usesComposer && (actionChanged || triggerChanged) && profilesLoading)} onClick={() => void save()}>
          {automation ? "Save" : "Create automation"}
        </Button>
      </SettingsActions>
    </>
  );

  return (
    <SettingsPageContainer className={FORM_CLASS} inert={leaving}>
      <SettingsPageHeader
        title={automation ? automation.name : "New automation"}
        description={`${ruleInWords(triggerKind, actionKinds, conditions, repositoryNames ?? undefined, source)}.`}
        breadcrumb={{ parent: { href: listHref, label: "Automations" }, page: !automation ? "New" : tab === "runs" ? "Runs" : "Edit" }}
      />

      {problem ? (
        <div role="alert" className="flex items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="flex-1">
            {automation?.pauseReason === "run_limit" ? (
              `${problem}. Events that arrived while it was paused are gone.`
            ) : lastRunFailed ? (
              <>
                The last run failed.
                {tab === "runs" ? null : (
                  <>
                    {" "}
                    <button
                      type="button"
                      className="underline underline-offset-4"
                      onClick={() => {
                        changeTab("runs");
                        // The button goes away, so the keyboard goes where it leads.
                        runsTab.current?.focus();
                      }}
                    >
                      See its runs
                    </button>
                  </>
                )}
              </>
            ) : (
              <>
                {`${problem}. ${nextStep ?? ""}`.trim()}
                {automation?.goneList === "create_task" ? (
                  <>
                    {" "}
                    <AppLink href={listsHref} className="underline underline-offset-4">
                      Open Lists
                    </AppLink>
                  </>
                ) : null}
              </>
            )}
          </span>
          {automation?.pauseReason === "run_limit" && automation.canManage ? (
            <Button size="sm" variant="outline" onClick={() => void resume()}>
              Resume
            </Button>
          ) : null}
        </div>
      ) : null}

      {automation?.trigger.source && notStarting ? (
        <WarningBox action={block === "gone" || block === "resource" ? null : approve(block ? "Allow" : "Approve")}>{notStarting}</WarningBox>
      ) : automation?.eventError ? (
        <WarningBox>{automation.eventError}</WarningBox>
      ) : null}

      {automation ? (
        <Tabs value={tab} onValueChange={changeTab}>
          <TabsList variant="underline">
            <TabsTrigger value="edit">Edit</TabsTrigger>
            <TabsTrigger ref={runsTab} value="runs">
              Runs
            </TabsTrigger>
          </TabsList>
          {/* Stays mounted, so what is typed waits while the runs are open. */}
          <TabsContent value="edit" forceMount hidden={tab !== "edit"} className={cn(FORM_CLASS, "mt-4")}>
            {form}
          </TabsContent>
          <TabsContent value="runs" className="mt-4">
            <AutomationRuns automationId={automation._id} organizationSlug={organizationSlug} projectAlias={projectAlias} />
          </TabsContent>
        </Tabs>
      ) : (
        form
      )}
      {leaveGuard.blockedHref ? (
        <ConfirmDialog
          open
          size="md"
          title="Unsaved changes"
          description="This automation has changes that are not saved yet. Save them first, or leave and lose them."
          cancel={{ label: "Stay" }}
          // `leave` clears the block itself, so the dialog must not also "stay".
          confirm={{ label: "Leave without saving", variant: "destructive", autoCloseOnClick: false, onClick: leaveGuard.leave }}
          onClose={leaveGuard.stay}
        />
      ) : null}
      {automation ? (
        <SettingsCatalogDeleteDialog
          title="Delete automation?"
          description={`Delete ${automation.name}? Threads it started stay.`}
          open={confirmingDelete}
          onOpenChange={setConfirmingDelete}
          onConfirm={confirmDelete}
        />
      ) : null}
    </SettingsPageContainer>
  );
}

function WarningBox({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="alert" className="flex items-center gap-3 rounded-md border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
      <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {action}
    </div>
  );
}

/** A checkbox row, as the form saves explicitly (docs/guidelines/frontend-development.md#checkboxes-and-switches). */
function CheckboxRow({
  label,
  checked,
  onCheckedChange,
  disabled,
  children,
}: {
  label: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <label className="col-span-full flex cursor-pointer items-start gap-3">
      <Checkbox aria-label={label} checked={checked} disabled={disabled} onCheckedChange={(next) => onCheckedChange(next === true)} />
      <span className="grid gap-1">
        <span className="text-sm font-medium leading-none">{label}</span>
        <span className="text-sm leading-6 text-muted-foreground">{children}</span>
      </span>
    </label>
  );
}

function IconLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** The Action picker: a plain select with icons. */
function CatalogSelect<T extends string>({
  id,
  items,
  value,
  onChange,
  disabled,
}: {
  id: string;
  items: { value: T; label: string; icon: LucideIcon }[];
  value: T;
  onChange: (value: T) => void;
  disabled: boolean;
}) {
  return (
    <SheetSelect
      value={value}
      onValueChange={(next) => onChange(next as T)}
      disabled={disabled}
      title="Action"
      triggerId={id}
      triggerClassName="w-full"
      items={items.map((item) => ({
        value: item.value,
        label: (
          <span className="flex items-center gap-2">
            <item.icon className="size-4 text-muted-foreground" />
            {item.label}
          </span>
        ),
      }))}
    />
  );
}

/** The page's shape: header, the tabs of an existing one, then the open tab: the runs, or the sections at their heights and the footer (AGENTS.md rule 18). */
function AutomationPageSkeleton({ tab }: { tab: Tab | null }) {
  const field = <Skeleton className="h-[3.75rem] w-full rounded-md sm:col-span-4" />;
  const section = (key: string, content: ReactNode) => (
    <section key={key} className="grid grid-cols-1 gap-x-8 gap-y-10 border-b border-border pb-8 md:grid-cols-3">
      <div className="space-y-2">
        <Skeleton className="h-5 w-20 rounded-sm" />
        <Skeleton className="h-4 w-44 rounded-sm" />
      </div>
      <div className="grid max-w-2xl grid-cols-1 gap-x-6 gap-y-8 sm:grid-cols-6 md:col-span-2">{content}</div>
    </section>
  );
  const form = (
    <>
      {section("details", field)}
      {section(
        "when",
        <>
          {field}
          <Skeleton className="col-span-full h-16 rounded-md" />
        </>
      )}
      {section(
        "do",
        <>
          {field}
          <Skeleton className="col-span-full h-44 rounded-lg" />
          <Skeleton className="col-span-full h-11 rounded-md" />
        </>
      )}
      {section("integrations", <Skeleton className="col-span-full h-8 w-36 rounded-md" />)}
      {section("run-as", field)}
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-20 rounded-md" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-20 rounded-md" />
          <Skeleton className="h-9 w-36 rounded-md" />
        </div>
      </div>
    </>
  );
  return (
    <SettingsPageContainer className={FORM_CLASS} aria-label="Loading automation">
      <div className="space-y-1">
        <Skeleton className="h-5 w-36 rounded-sm" />
        <Skeleton className="h-8 w-48 rounded-sm" />
        <Skeleton className="h-5 w-72 max-w-full rounded-sm" />
      </div>
      {tab ? (
        <div>
          <div className="flex h-[39px] items-center gap-6 border-b border-border px-3">
            <Skeleton className="h-4 w-7 rounded-sm" />
            <Skeleton className="h-4 w-9 rounded-sm" />
          </div>
          <div className={cn(FORM_CLASS, "mt-6")}>{tab === "runs" ? <AutomationRunsSkeleton /> : form}</div>
        </div>
      ) : (
        form
      )}
    </SettingsPageContainer>
  );
}

/** The runtimes a project run offers; each needs the team environment's default key for it. */
const PROJECT_RUN_RUNTIMES = [
  { value: "claude-code", label: "Claude Code" },
  { value: "codex", label: "Codex" },
] as const;
const DEFAULT_PROJECT_CLI_TYPE = "claude-code";

/** Where project runs run, and its setup state (docs/specs/automations.md#run-as-project). */
function ProjectWorkspaceStatus({
  workspace,
  saved,
  onRetry,
}: {
  workspace: FunctionReturnType<typeof api.automations.core.projectWorkspace> | undefined;
  saved: boolean;
  /** Only a project admin's: the mutation refuses everyone else. */
  onRetry?: () => void;
}) {
  if (workspace === undefined) return null;
  if (workspace === null) {
    // Saved and still none: an admin removed it, or its environment went; Retry sets it up again.
    return saved ? (
      <div className="space-y-1 text-xs">
        <p className="text-warning">The automation space is gone. Runs skip until it is set up again.</p>
        {onRetry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Retry
          </Button>
        ) : null}
      </div>
    ) : (
      <p className="text-xs text-muted-foreground">Saving sets up the automation space on the workspace&apos;s team environment.</p>
    );
  }
  const where = `Runs in the automation space on ${workspace.environmentName}`;
  switch (workspace.state) {
    case "ready":
      return <p className="text-xs text-muted-foreground">{where}.</p>;
    case "setting_up":
      return <p className="text-xs text-muted-foreground">{where}. Setting up…</p>;
    case "waiting":
      return <p className="text-xs text-muted-foreground">{where}. Waiting for {workspace.environmentName}.</p>;
    case "failed":
      return (
        <div className="space-y-1 text-xs">
          <p className="text-destructive">
            {where}. Setup failed{workspace.error ? `: ${workspace.error}` : "."}
          </p>
          {onRetry ? (
            <Button variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
          ) : null}
        </div>
      );
  }
}
