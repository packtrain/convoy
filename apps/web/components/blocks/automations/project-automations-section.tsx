"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, MoreHorizontal, Plus, Zap } from "lucide-react";
import { SettingsCatalogDeleteDialog } from "@/components/blocks/settings-catalog/settings-catalog-delete-dialog";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { ServiceIcon, useAutomationRequests } from "@/components/blocks/integrations";
import { InteractionRequestStack } from "@/components/blocks/thread/interaction-request-stack";
import { EmptySection, EmptyShortcut, EmptyState } from "@/components/custom/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { AutomationReturn } from "@/convex/automations/lib/validators";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, useNavigation } from "@/lib/navigation";
import { formatRelativeTime } from "@/lib/format-relative-time";
import { AUTOMATION_TEMPLATES, TRIGGER_UI, automationProblem, ruleInWords } from "./automation-catalog";
import { AutomationRunLimit, RunLimitSkeleton } from "./automation-run-limit";
import { useRepositoryNames } from "./use-condition-options";

interface ProjectAutomationsSectionProps {
  projectId: Id<"projects"> | null;
  organizationSlug: string;
  projectAlias: string;
}

/** Project settings → Automations: the list (docs/specs/automations.md#ui). */
export function ProjectAutomationsSection({ projectId, organizationSlug, projectAlias }: ProjectAutomationsSectionProps) {
  const automations = useQuery(api.automations.core.list, projectId ? { projectId } : "skip");
  const { canUseThreads } = useProjectPermissions(projectId);
  const setPaused = useMutation(api.automations.core.setPaused);
  const remove = useMutation(api.automations.core.remove);
  const [deleting, setDeleting] = useState<AutomationReturn | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const runLimit = useQuery(api.automations.core.runLimit, projectId ? { projectId } : "skip");
  const repositoryNames = useRepositoryNames(projectId);
  const requests = useAutomationRequests(projectId ? { projectId } : "skip");
  const navigation = useNavigation();
  const newHref = appRoute.projectAutomationNew(organizationSlug, projectAlias);

  if (automations === undefined) return <AutomationListSkeleton />;

  const empty = automations.length === 0;
  const newButton = canUseThreads ? (
    <Button variant={empty ? "default" : "outline"} size={empty ? "sm" : "settings"} asChild>
      <AppLink href={newHref}>
        <Plus />
        New automation
      </AppLink>
    </Button>
  ) : null;

  const togglePaused = async (automation: AutomationReturn) => {
    try {
      await setPaused({ automationId: automation._id, paused: !automation.paused });
    } catch (error) {
      showConvexErrorToast(error, "Could not change the automation");
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    setIsDeleting(true);
    try {
      await remove({ automationId: deleting._id });
      setDeleting(null);
    } catch (error) {
      showConvexErrorToast(error, "Could not delete the automation");
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <section className="space-y-6">
      {requests.length > 0 && <InteractionRequestStack items={requests} noun="requests" />}
      {empty ? null : projectId && runLimit ? (
        <AutomationRunLimit key={projectId} projectId={projectId} runsPerHour={runLimit.runsPerHour} canChange={runLimit.canChange} />
      ) : (
        <RunLimitSkeleton />
      )}
      {empty ? (
        <EmptyState
          variant="panel"
          titleAs="h2"
          icon={Zap}
          title="No automations yet"
          description="Create an automation to start a thread, create a task, or write a PR Guide."
          action={newButton}
        >
          {canUseThreads && (
            <EmptySection label="Or start with a template">
              {AUTOMATION_TEMPLATES.map(({ id, name, icon: Icon, color }) => (
                <EmptyShortcut
                  key={id}
                  className="basis-52 cursor-pointer text-sm"
                  icon={
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-background">
                      <Icon className={`size-5 ${color}`} />
                    </span>
                  }
                  onClick={() => navigation.push(appRoute.projectAutomationNew(organizationSlug, projectAlias, id))}
                >
                  {name}
                </EmptyShortcut>
              ))}
            </EmptySection>
          )}
        </EmptyState>
      ) : (
        <>
          {newButton}
          <SettingsCatalogListFrame>
            {automations.map((automation) => (
              <AutomationRow
                key={automation._id}
                automation={automation}
                href={appRoute.projectAutomationDetail(organizationSlug, projectAlias, automation._id)}
                repositoryNames={repositoryNames}
                onTogglePaused={() => void togglePaused(automation)}
                onDelete={() => setDeleting(automation)}
              />
            ))}
          </SettingsCatalogListFrame>
        </>
      )}
      <SettingsCatalogDeleteDialog
        title="Delete automation?"
        description={`Delete ${deleting?.name ?? "this automation"}? Threads it started stay.`}
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        onConfirm={confirmDelete}
        isDeleting={isDeleting}
      />
    </section>
  );
}

function AutomationRow({
  automation,
  href,
  repositoryNames,
  onTogglePaused,
  onDelete,
}: {
  automation: AutomationReturn;
  href: ReturnType<typeof appRoute.projectAutomationDetail>;
  repositoryNames: ReadonlyMap<string, string> | null | undefined;
  onTogglePaused: () => void;
  onDelete: () => void;
}) {
  const navigation = useNavigation();
  const { kind, source } = automation.trigger;
  const Icon = TRIGGER_UI[kind].icon;
  // A problem takes the last result's place (docs/specs/automations.md#ui).
  const problem = automationProblem(automation);
  const { lastRun } = automation;
  const lastResult = lastRun ? `${lastRun.outcome === "pending" ? "precheck pending" : lastRun.reason === "failed" || lastRun.reason === "precheck_failed" ? "failed" : lastRun.outcome} ${formatRelativeTime(lastRun.at).toLowerCase()}` : null;
  return (
    <div className="flex w-full items-stretch transition-colors hover:bg-muted/50">
      <AppLink
        href={href}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        {/* Below sm a warning takes the Trigger icon's place and its text is for screen readers only. */}
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <span data-automation-tile-trigger className={problem ? "max-sm:hidden" : undefined} aria-hidden="true">
            {source ? <ServiceIcon provider={source.provider} name={source.service} className="size-4" /> : <Icon className="size-4" />}
          </span>
          {problem ? <AlertTriangle data-automation-tile-warning className="size-4 text-warning sm:hidden" aria-hidden="true" /> : null}
        </span>
        <span className="min-w-0 flex-1">
          {/* On sm and up the name and the warning both truncate, so the switch stays on the row. */}
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{automation.name}</span>
            {automation.paused ? <Badge variant="outline" className="shrink-0">Paused</Badge> : null}
            {problem ? (
              <span data-automation-problem title={problem} className="flex min-w-0 items-center gap-1 text-xs text-warning max-sm:sr-only">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{problem}</span>
              </span>
            ) : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {ruleInWords(kind, automation.actions.map((action) => action.kind), automation.trigger.conditions, repositoryNames ?? undefined, source)} · as{" "}
            {automation.runAs === "project" ? "Workspace" : automation.actingUser.name}
            {problem ? null : lastResult ? ` · ${lastResult}` : null}
          </span>
        </span>
      </AppLink>
      <div className="flex shrink-0 items-center gap-2 pr-4">
        <Switch
          // On means it runs; the switch's state says which.
          aria-label={`Run ${automation.name}`}
          checked={!automation.paused}
          disabled={!automation.canManage}
          onCheckedChange={onTogglePaused}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="icon-sm" aria-label={`${automation.name} actions`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => navigation.push(href)}>Edit</DropdownMenuItem>
            {automation.canManage ? (
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                Delete
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

/** The list's shape: the New button and two-line rows at their real height (AGENTS.md rule 18). */
function AutomationListSkeleton() {
  return (
    <div className="space-y-6" aria-label="Loading automations">
      <RunLimitSkeleton />
      <Skeleton className="h-8 w-40 rounded-md" />
      <SettingsCatalogListFrame>
        {Array.from({ length: 3 }).map((_, index) => (
          <div key={index} className="flex items-center gap-3 p-4">
            <Skeleton className="size-8 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-4 w-40 rounded-sm" />
              <Skeleton className="h-3 w-72 max-w-full rounded-sm" />
            </div>
            <Skeleton className="h-5 w-9 rounded-full" />
            <Skeleton className="size-7 rounded-md" />
          </div>
        ))}
      </SettingsCatalogListFrame>
    </div>
  );
}
