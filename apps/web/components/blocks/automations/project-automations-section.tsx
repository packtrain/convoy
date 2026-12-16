"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { MoreHorizontal, Plus, Zap } from "lucide-react";
import { SettingsCatalogDeleteDialog } from "@/components/blocks/settings-catalog/settings-catalog-delete-dialog";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { EmptyState } from "@/components/custom/empty-state";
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
import { TRIGGER_UI, ruleInWords } from "./automation-catalog";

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
  const newHref = appRoute.projectAutomationNew(organizationSlug, projectAlias);

  if (automations === undefined) return <AutomationListSkeleton />;

  const newButton = (variant: "outline" | "secondary") =>
    canUseThreads ? (
      <Button variant={variant} size="settings" asChild className="self-start">
        <AppLink href={newHref}>
          <Plus className="size-4" />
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
    <section className="flex flex-1 flex-col space-y-5">
      {automations.length === 0 ? (
        <EmptyState
          fill
          icon={Zap}
          title="No automations yet"
          description="An automation starts a thread when a pull request opens in one of the project's repositories."
          action={newButton("secondary")}
        />
      ) : (
        <>
          {newButton("outline")}
          <SettingsCatalogListFrame>
            {automations.map((automation) => (
              <AutomationRow
                key={automation._id}
                automation={automation}
                href={appRoute.projectAutomationDetail(organizationSlug, projectAlias, automation._id)}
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
  onTogglePaused,
  onDelete,
}: {
  automation: AutomationReturn;
  href: ReturnType<typeof appRoute.projectAutomationDetail>;
  onTogglePaused: () => void;
  onDelete: () => void;
}) {
  const navigation = useNavigation();
  const Icon = TRIGGER_UI[automation.trigger.kind].icon;
  return (
    <div className="flex w-full items-stretch transition-colors hover:bg-muted/50">
      <AppLink
        href={href}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{automation.name}</span>
            {automation.paused ? <Badge variant="outline">Paused</Badge> : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {ruleInWords(automation.trigger.kind, automation.actions.map((action) => action.kind))} · as {automation.actingUser.name}
          </span>
        </span>
      </AppLink>
      <div className="flex shrink-0 items-center gap-2 pr-4">
        <Switch
          aria-label={automation.paused ? `Resume ${automation.name}` : `Pause ${automation.name}`}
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
    <div className="space-y-5" aria-label="Loading automations">
      <Skeleton className="h-9 w-40 rounded-md" />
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
