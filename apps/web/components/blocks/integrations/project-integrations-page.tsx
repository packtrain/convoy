"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { ChevronRight, Github } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { SettingsPageHeader } from "@/components/custom/settings-layout";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { GithubCallbackPage } from "./github/github-callback-page";
import { GithubConnection } from "./github/github-connection";
import { githubSummary, useIntegrationStatus } from "./github/use-integration-status";

type SettingsProps = { organizationSlug: string; projectAlias: string; provider?: "github" };

/**
 * Project settings → Integrations: the index, or one integration's page
 * (docs/specs/github-integration.md). `callback` is GitHub's OAuth and install redirect.
 */
type ProjectIntegrationsPageProps = SettingsProps | { callback: "github" };

export function ProjectIntegrationsPage(props: ProjectIntegrationsPageProps) {
  return "callback" in props ? <GithubCallbackPage /> : <ProjectIntegrations {...props} />;
}

function ProjectIntegrations({ organizationSlug, projectAlias, provider }: SettingsProps) {
  const { organizationId } = useCurrentOrgProject();
  const { isAuthenticated } = useAppConvexAuth();
  const project = useQuery(api.projects.core.getByAlias, isAuthenticated ? { organizationId, alias: projectAlias } : "skip");
  if (project === null) return null;
  return provider ? (
    <GithubIntegration projectId={project?._id} organizationSlug={organizationSlug} projectAlias={projectAlias} showIssues={project?.showIssues === true} />
  ) : (
    <IntegrationsIndex projectId={project?._id} organizationSlug={organizationSlug} projectAlias={projectAlias} />
  );
}

type PageProps = { projectId: Id<"projects"> | undefined; organizationSlug: string; projectAlias: string };

function IntegrationsIndex({ projectId, organizationSlug, projectAlias }: PageProps) {
  const status = useIntegrationStatus(projectId);
  return (
    <SettingsCatalogListFrame>
      <AppLink
        href={appRoute.projectGithubIntegration(organizationSlug, projectAlias)}
        className="flex items-center gap-4 rounded-lg p-4 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted">
          <Github className="size-5" aria-hidden="true" />
        </div>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium">GitHub</span>
          <span className="mt-1 block text-xs text-muted-foreground">Pull requests and code</span>
        </span>
        {status ? <Badge variant="outline">{githubSummary(status)}</Badge> : null}
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </AppLink>
    </SettingsCatalogListFrame>
  );
}

function GithubIntegration({ projectId, organizationSlug, projectAlias, showIssues }: PageProps & { showIssues: boolean }) {
  return (
    <div className="flex flex-1 flex-col gap-8">
      <SettingsPageHeader
        title="GitHub"
        description="Browse pull requests and code from your connected repositories, right here in Convoy."
        backLink={{
          href: appRoute.projectSettings(organizationSlug, projectAlias, "integrations"),
          label: "Back to integrations",
        }}
      />
      <IssuesSwitch projectId={projectId} checked={showIssues} />
      <GithubConnection projectId={projectId} organizationSlug={organizationSlug} projectAlias={projectAlias} />
    </div>
  );
}

/** Turns the Issues page and sidebar link on for the project (docs/specs/github-issues.md#turning-issues-on). */
function IssuesSwitch({ projectId, checked }: { projectId: Id<"projects"> | undefined; checked: boolean }) {
  const canManage = useIntegrationStatus(projectId)?.canManage === true;
  const update = useMutation(api.projects.core.update);
  const [isSaving, setIsSaving] = useState(false);
  const handleChange = async (showIssues: boolean) => {
    if (!projectId) return;
    setIsSaving(true);
    try {
      await update({ id: projectId, showIssues });
    } catch (error) {
      showConvexErrorToast(error, "Failed to save");
    } finally {
      setIsSaving(false);
    }
  };
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-1">
        <Label>Show Issues</Label>
        <p className="text-sm text-muted-foreground">Adds an Issues page to the project sidebar for the connected repositories&apos; GitHub issues.</p>
      </div>
      <Switch
        aria-label="Show Issues"
        checked={checked}
        onCheckedChange={(value) => void handleChange(value)}
        disabled={!canManage || isSaving}
        className="shrink-0 cursor-pointer"
      />
    </div>
  );
}
