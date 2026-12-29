"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useAppConvexAuth } from "@/lib/auth/hooks";

import { SettingsCatalogDeleteDialog } from "@/components/blocks/settings-catalog/settings-catalog-delete-dialog";
import {
  AgentForm,
  EMPTY_AGENT_FORM_VALUES,
  type AgentFormValues,
} from "@/components/blocks/agents/agent-form";
import {
  AgentAutomationFields,
  automationToDraft,
  draftToAutomation,
  type AgentAutomationDraft,
} from "@/components/blocks/agents/agent-automation-fields";
import { useAgentFormSubmission } from "@/components/blocks/agents/agent-form-submission";
import { AgentFilesSections } from "@/components/blocks/agents/agent-file-section";
import { AgentReadonlyDetail } from "@/components/blocks/organization/settings/agents/agent-readonly-detail";
import {
  SettingsPageContainer,
  SettingsPageHeader,
  SettingsTwoColumnSection,
} from "@/components/custom/settings-layout";
import { NotFoundState } from "@/components/blocks/not-found-state";
import { Button } from "@/components/ui/button";
import { SettingsCatalogEditorSkeleton } from "@/components/blocks/settings-catalog/settings-catalog-skeletons";
import {
  agentFormValuesToCreateFields,
  agentFormValuesToUpdateFields,
  useAgentFormInitialValues,
} from "@/components/blocks/agents/agent-form-values";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { appRoute, useNavigation, useUnsavedChangesGuard } from "@/lib/navigation";

type ProjectAgentEditorPageProps =
  | { mode: "create" }
  | { mode: "detail"; projectAgentId: string };

export function ProjectAgentEditorPage({
  organizationSlug,
  projectAlias,
  ...props
}: ProjectAgentEditorPageProps & {
  organizationSlug: string;
  projectAlias: string;
}) {
  const navigation = useNavigation();
  const { isAuthenticated } = useAppConvexAuth();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [automationDraft, setAutomationDraft] =
    useState<AgentAutomationDraft | null>(null);

  const org = useQuery(
    api.organizations.core.getBySlug,
    isAuthenticated ? { slug: organizationSlug } : "skip"
  );
  const project = useQuery(
    api.projects.core.getByAlias,
    org ? { organizationId: org._id, alias: projectAlias } : "skip"
  );
  const projectId = project?._id ?? null;
  const organizationId = org?._id ?? null;
  const { canManageProjectAgents } = useProjectPermissions(projectId);

  const projectAgentId =
    props.mode === "detail"
      ? (props.projectAgentId as Id<"projectAgents">)
      : null;
  const agent = useQuery(
    api.agents.projectAgents.get,
    projectAgentId ? { projectAgentId } : "skip"
  );
  const createProjectAgent = useMutation(api.agents.projectAgents.create);
  const updateProjectAgent = useMutation(api.agents.projectAgents.update);
  const deleteProjectAgent = useMutation(
    api.agents.projectAgents.deleteProjectAgent
  );
  const { isSubmitting, submitAgentForm } = useAgentFormSubmission(
    "Could not save workspace agent"
  );

  const canManage = canManageProjectAgents;
  const backTarget = appRoute.projectSettings(
    organizationSlug,
    projectAlias,
    "agents"
  );
  const pageTitle = props.mode === "create" ? "New agent" : "Edit agent";
  const initialValues = useAgentFormInitialValues(props.mode === "create" ? null : agent, EMPTY_AGENT_FORM_VALUES);
  const resolvedAutomationDraft =
    automationDraft ?? automationToDraft(agent?.automation);

  // An unsaved memory or file draft holds the form's Save and Cancel like a link (docs/specs/agent-files.md#settings-ui).
  const [filesDirty, setFilesDirty] = useState(false);
  const leaveGuard = useUnsavedChangesGuard(canManage && filesDirty);

  function goBack() {
    leaveGuard.push(backTarget);
  }

  async function handleCreate(values: AgentFormValues) {
    if (!projectId) {
      return;
    }

    await submitAgentForm(async () => {
      const automation = draftToAutomation(resolvedAutomationDraft);
      await createProjectAgent({
        projectId,
        ...agentFormValuesToCreateFields(values),
        ...(automation ? { automation } : {}),
      });
      goBack();
    });
  }

  async function handleUpdate(values: AgentFormValues) {
    if (!projectAgentId) {
      return;
    }

    await submitAgentForm(async () => {
      await updateProjectAgent({
        projectAgentId,
        ...agentFormValuesToUpdateFields(values),
        automation: draftToAutomation(resolvedAutomationDraft),
      });
      goBack();
    });
  }

  async function handleDelete() {
    if (!projectAgentId) {
      return;
    }

    setIsDeleting(true);
    try {
      await deleteProjectAgent({ projectAgentId });
      // The drafts went with the agent, so nothing is left to guard.
      navigation.push(backTarget);
    } catch (error) {
      showConvexErrorToast(error, "Could not delete workspace agent");
    } finally {
      setIsDeleting(false);
    }
  }

  const isLoading =
    project === undefined ||
    (props.mode === "detail" && agent === undefined);

  if (isLoading) {
    return (
      <SettingsCatalogEditorSkeleton label="Loading agent" />
    );
  }

  if (props.mode === "create" && !canManage) {
    return (
      <SettingsPageContainer className="space-y-4 rounded-lg border border-border p-6">
        <h1 className="text-xl font-semibold">Agents</h1>
        <p className="text-sm text-muted-foreground">
          You do not have permission to create workspace agents.
        </p>
        <Button type="button" variant="outline" onClick={goBack}>
          Back
        </Button>
      </SettingsPageContainer>
    );
  }

  if (props.mode === "detail" && agent === null) {
    return (
      <NotFoundState
        title="Agent not found"
        action={
          <Button type="button" variant="outline" onClick={goBack}>
            Back
          </Button>
        }
      />
    );
  }

  if (props.mode === "detail" && agent && !canManage) {
    return (
      <div
        data-testid="project-agent-editor-page"
        data-mode="detail"
        data-agent-id={props.projectAgentId}
      >
        <AgentReadonlyDetail agent={agent} listHref={backTarget} />
        {projectAgentId ? (
          <div className="mx-auto mt-8 flex w-full max-w-4xl flex-col gap-8 border-t border-border pt-8">
            <AgentFilesSections owner={{ projectAgentId }} canManage={false} />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-testid="project-agent-editor-page"
      data-mode={props.mode}
      data-agent-id={props.mode === "detail" ? props.projectAgentId : undefined}
    >
      <SettingsPageContainer className="flex flex-1 flex-col gap-6">
        <SettingsPageHeader
          title={pageTitle}
          breadcrumb={{ parent: { href: backTarget, label: "Agents" }, page: props.mode === "create" ? "New" : "Edit" }}
        />
        <AgentForm
          mode={props.mode === "create" ? "create" : "edit"}
          layout="settings-page"
          initialValues={initialValues}
          canManage={canManage}
          isSubmitting={isSubmitting}
          onSubmit={props.mode === "create" ? handleCreate : handleUpdate}
          onCancel={goBack}
          onDelete={
            props.mode === "detail" ? () => setDeleteOpen(true) : undefined
          }
          extraSettingsPageSection={
            organizationId && projectId ? (
              <SettingsTwoColumnSection
                title="Automation"
                description="Optionally start a thread when a task is assigned to this agent."
              >
                <AgentAutomationFields
                  key={projectAgentId ?? "new"}
                  organizationId={organizationId}
                  projectId={projectId}
                  value={resolvedAutomationDraft}
                  onChange={(patch) =>
                    setAutomationDraft((previous) => ({
                      ...(previous ?? automationToDraft(agent?.automation)),
                      ...patch,
                    }))
                  }
                  disabled={!canManage || isSubmitting}
                />
              </SettingsTwoColumnSection>
            ) : null
          }
          // Lists the prompt with memory and files; those two save on their own, as agents write MEMORY.md live (docs/specs/agent-files.md#settings-ui).
          filesSection={
            projectAgentId
              ? (prompt) => (
                  <AgentFilesSections owner={{ projectAgentId }} canManage={canManage} prompt={prompt} onDirtyChange={setFilesDirty} leaveGuard={leaveGuard} />
                )
              : undefined
          }
        />
      </SettingsPageContainer>
      {props.mode === "detail" && agent ? (
        <SettingsCatalogDeleteDialog
          title="Delete workspace agent?"
          description={`Delete ${agent.name}? Existing task assignments will keep their stored reference.`}
          open={deleteOpen}
          onOpenChange={setDeleteOpen}
          onConfirm={handleDelete}
          isDeleting={isDeleting}
        />
      ) : null}
    </div>
  );
}
