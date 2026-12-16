"use client";

import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import type { LucideIcon } from "lucide-react";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ACTION_CATALOG,
  TRIGGER_CATALOG,
  type AutomationActionKind,
  type AutomationTriggerKind,
  type StartThreadAction,
} from "@/convex/lib/contracts/automations";
import type { AutomationReturn } from "@/convex/automations/lib/validators";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, useNavigation } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { useCliProfiles } from "@/lib/threads/hooks/use-cli-profiles";
import { ACTION_UI, TRIGGER_UI, ruleInWords } from "./automation-catalog";

type Props = { mode: "create" } | { mode: "detail"; automationId: string };

const PAGE_CLASS = "flex min-h-0 w-full flex-1 flex-col items-center px-6 pb-24 pt-10 md:pb-6 md:pt-12";

/** An Automation's page, for New and Edit (docs/specs/automations.md#ui). */
export function AutomationSettingsPage(props: Props) {
  const { organizationId, organizationSlug, projectAlias } = useCurrentOrgProject();
  const project = useQuery(api.projects.core.getByAlias, projectAlias ? { organizationId, alias: projectAlias } : "skip");
  const automation = useQuery(api.automations.core.get, props.mode === "detail" ? { automationId: props.automationId } : "skip");
  const listHref = appRoute.projectSettings(organizationSlug, projectAlias ?? "", "automations");

  if (project === undefined || (props.mode === "detail" && automation === undefined)) {
    return (
      <main className={PAGE_CLASS}>
        <AutomationPageSkeleton />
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
  return (
    <main className={PAGE_CLASS}>
      <AutomationForm
        key={automation?._id ?? "new"}
        projectId={project._id}
        automation={automation ?? null}
        listHref={listHref}
        integrationsHref={appRoute.projectSettings(organizationSlug, projectAlias ?? "", "integrations")}
      />
    </main>
  );
}

const DEFAULT_TRIGGER: AutomationTriggerKind = "pull_request.opened";

function newDraft(): ThreadDraft {
  return { ...toThreadDraft(null), text: TRIGGER_CATALOG[DEFAULT_TRIGGER].prompt, workspace: "worktree" };
}

function AutomationForm({
  projectId,
  automation,
  listHref,
  integrationsHref,
}: {
  projectId: Id<"projects">;
  automation: AutomationReturn | null;
  listHref: ReturnType<typeof appRoute.projectSettings>;
  integrationsHref: ReturnType<typeof appRoute.projectSettings>;
}) {
  const navigation = useNavigation();
  const { canUseThreads } = useProjectPermissions(projectId);
  // Changes compare against the row as the form opened, so another tab's save never reads as a local edit.
  const [initial] = useState(() => {
    const stored = automation?.actions[0];
    return {
      name: automation?.name ?? "",
      triggerKind: automation?.trigger.kind ?? DEFAULT_TRIGGER,
      actionKind: stored?.kind ?? ("start_thread" as AutomationActionKind),
      draft: stored ? toThreadDraft(stored.composer) : newDraft(),
      agentId: stored?.projectAgentId as string | undefined,
      background: stored?.background ?? true,
    };
  });
  const [name, setName] = useState(initial.name);
  const [triggerKind, setTriggerKind] = useState<AutomationTriggerKind>(initial.triggerKind);
  const [actionKind, setActionKind] = useState<AutomationActionKind>(initial.actionKind);
  const [draft, setDraft] = useState<ThreadDraft>(initial.draft);
  const [agentId, setAgentId] = useState<string | undefined>(initial.agentId);
  const [background, setBackground] = useState(initial.background);
  // Bumped when an agent seeds the prompt: the editor reads its content only on mount.
  const [composerKey, setComposerKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const { profiles, isLoading: profilesLoading } = useCliProfiles(projectId, { withModelCatalogs: true });
  const projectAgents = useQuery(api.agents.projectAgents.listByProject, { projectId });
  const hasRepository = useQuery(api.automations.core.hasConnectedRepository, { projectId });
  const create = useMutation(api.automations.core.create);
  const update = useMutation(api.automations.core.update);
  const remove = useMutation(api.automations.core.remove);

  // A path that cannot hold a worktree hides the choice, so it saves as Work locally.
  const draftToStore = isOwnTarget(draft, profiles) && !canHoldWorktree(draft, profiles) ? { ...draft, workspace: undefined } : draft;
  const checkouts = useQuery(
    api.automations.core.checkouts,
    draftToStore.profileId && draftToStore.pathId
      ? { projectId, profileId: draftToStore.profileId as Id<"cliProfiles">, pathId: draftToStore.pathId, ...(draftToStore.workspace ? { workspace: draftToStore.workspace } : {}) }
      : "skip"
  );
  const isNew = automation === null;
  // The user's edits, before the fallback above: a path a rescan turned into a folder is no edit.
  const actionChanged = isNew || threadDraftKey(draft) !== threadDraftKey(initial.draft) || agentId !== initial.agentId || background !== initial.background;
  const triggerChanged = !isNew && triggerKind !== initial.triggerKind;
  const nameChanged = isNew || name.trim() !== initial.name;
  // Saving the thread makes the saver the Acting user, so it needs their own profile and path.
  const profileProblem = (actionChanged || triggerChanged) && !profilesLoading && !isOwnTarget(draft, profiles) ? "Pick your CLI profile and path in the composer" : null;
  const promptProblem = actionChanged && !draft.text.trim() ? "Write a prompt for the thread" : null;
  // A stored worktree path a rescan turned into a folder: an edit must not quietly switch to Work locally.
  const worktreeProblem =
    actionChanged && !isNew && initial.draft.workspace === "worktree" && draft.workspace === "worktree" && draftToStore.workspace !== "worktree"
      ? "This path can no longer hold a worktree. Pick a repository path in the composer"
      : null;
  // The Trigger and thread need `CLI_THREAD`; a rename needs managing it (docs/specs/automations.md#permissions).
  const canEditRule = canUseThreads;
  const canRename = isNew ? canEditRule : automation.canManage;
  const readOnly = !canEditRule && !canRename;
  const unchanged = !isNew && !nameChanged && !actionChanged && !triggerChanged;

  const changeAgent = (next: string | undefined) => {
    const { draft: seededDraft, seeded } = applyAgentSeed(draft, projectAgents ?? [], { from: agentId, to: next });
    setDraft(seededDraft);
    setAgentId(next);
    if (seeded) setComposerKey((key) => key + 1);
  };

  const action = (): StartThreadAction => {
    // No workflow is picked here, so the stored composer has none.
    return { kind: "start_thread", composer: toStoredComposer(draftToStore), ...(agentId ? { projectAgentId: agentId as Id<"projectAgents"> } : {}), background };
  };

  const save = async () => {
    setSaving(true);
    try {
      if (automation) {
        await update({
          automationId: automation._id,
          ...(nameChanged ? { name } : {}),
          ...(triggerChanged ? { trigger: { kind: triggerKind, conditions: [] } } : {}),
          ...(actionChanged ? { actions: [action()] } : {}),
        });
      } else {
        await create({ projectId, name, trigger: { kind: triggerKind, conditions: [] }, actions: [action()] });
      }
      navigation.push(listHref);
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

  const triggerItems = Object.entries(TRIGGER_CATALOG).map(([kind, entry]) => ({ value: kind as AutomationTriggerKind, label: entry.label, icon: TRIGGER_UI[kind as AutomationTriggerKind].icon }));
  const actionItems = Object.entries(ACTION_CATALOG).map(([kind, entry]) => ({ value: kind as AutomationActionKind, label: entry.label, icon: ACTION_UI[kind as AutomationActionKind].icon }));

  return (
    <SettingsPageContainer className="flex flex-col gap-6">
      <SettingsPageHeader
        title={automation ? automation.name : "New automation"}
        description={`${ruleInWords(triggerKind, [actionKind])}.`}
        backLink={{ href: listHref, label: "Back to automations" }}
      />

      <SettingsTwoColumnSection title="Details">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-name">Name</Label>
            <Input id="automation-name" value={name} placeholder="Review PRs" disabled={!canRename} onChange={(event) => setName(event.target.value)} />
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="When" description="The event that sets the automation off.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-trigger">Trigger</Label>
            <CatalogSelect id="automation-trigger" items={triggerItems} value={triggerKind} onChange={setTriggerKind} disabled={!canEditRule} />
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
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="Do" description="What Convoy does with the pull request.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-action">Action</Label>
            <CatalogSelect id="automation-action" items={actionItems} value={actionKind} onChange={setActionKind} disabled={!canEditRule} />
          </div>
          <div className="col-span-full space-y-2">
            <Label>Thread</Label>
            <div className={canEditRule ? undefined : "opacity-60"} inert={!canEditRule}>
              <StoredThreadComposer
                key={composerKey}
                projectId={projectId}
                profiles={profiles}
                value={draft}
                onChange={setDraft}
                projectAgents={projectAgents ?? []}
                projectAgentId={agentId}
                onProjectAgentChange={changeAgent}
                placeholder="Prompt for every thread. Type / to insert a saved prompt."
              />
            </div>
            <p className="text-xs text-muted-foreground">The pull request&apos;s details are added below the prompt, and the pull request is attached to the thread.</p>
            {(profileProblem ?? worktreeProblem ?? promptProblem) && canEditRule ? (
              <p className="text-xs text-destructive">{profileProblem ?? worktreeProblem ?? promptProblem}</p>
            ) : null}
          </div>
          {checkouts && checkouts.length > 0 ? (
            <div className="col-span-full space-y-2">
              <Label>Runs in</Label>
              <ul className="divide-y rounded-md border text-sm">
                {checkouts.map((row) => (
                  <li key={row.repository} className="flex items-center justify-between gap-4 px-3 py-2">
                    <span className="truncate font-medium">{row.repository}</span>
                    {row.checkout ? (
                      <span className="truncate text-muted-foreground">{row.checkout}</span>
                    ) : (
                      <span className="shrink-0 text-xs text-destructive">No checkout on this profile</span>
                    )}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">
                A pull request runs in the profile&apos;s checkout of its repository. One with no checkout is skipped.
              </p>
            </div>
          ) : null}
          <div className="col-span-full flex items-start justify-between gap-4">
            <div className="space-y-1">
              <Label htmlFor="automation-background">Background thread</Label>
              <p className="text-sm text-muted-foreground">Keeps the thread out of the project&apos;s thread list. It still shows in Watch Tower and in Background threads.</p>
            </div>
            <Switch id="automation-background" className="shrink-0" checked={background} disabled={!canEditRule} onCheckedChange={setBackground} />
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="Run as" description="Who the automation acts as when it starts a thread.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-run-as">Run as</Label>
            <Select value="member" disabled={!canEditRule}>
              <SelectTrigger id="automation-run-as" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="member">{automation ? `Member: ${automation.actingUser.name}` : "Me"}</SelectItem>
                <SelectItem value="project" disabled>
                  Project, available with team environments
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Saving the trigger or the thread makes you the member it runs as, on the CLI profile picked above.</p>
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
        <Button
          disabled={
            readOnly || saving || unchanged || !name.trim() || profileProblem !== null || promptProblem !== null || worktreeProblem !== null || ((actionChanged || triggerChanged) && profilesLoading)
          }
          onClick={() => void save()}
        >
          {automation ? "Save" : "Create automation"}
        </Button>
      </SettingsActions>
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

/** The Trigger and Action pickers. One entry each until later slices add more, so a plain select with icons. */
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
    <Select value={value} onValueChange={(next) => onChange(next as T)} disabled={disabled}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            <span className="flex items-center gap-2">
              <item.icon className="size-4 text-muted-foreground" />
              {item.label}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The page's shape: header, the four sections at their heights, and the footer (AGENTS.md rule 18). */
function AutomationPageSkeleton() {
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
  return (
    <SettingsPageContainer className="flex flex-col gap-6" aria-label="Loading automation">
      <div className="space-y-1">
        <Skeleton className="h-5 w-36 rounded-sm" />
        <Skeleton className="h-8 w-48 rounded-sm" />
        <Skeleton className="h-5 w-72 max-w-full rounded-sm" />
      </div>
      {section("details", field)}
      {section("when", field)}
      {section(
        "do",
        <>
          {field}
          <Skeleton className="col-span-full h-44 rounded-lg" />
          <Skeleton className="col-span-full h-11 rounded-md" />
        </>
      )}
      {section("run-as", field)}
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-9 w-20 rounded-md" />
        <div className="flex items-center gap-2">
          <Skeleton className="h-9 w-20 rounded-md" />
          <Skeleton className="h-9 w-36 rounded-md" />
        </div>
      </div>
    </SettingsPageContainer>
  );
}
