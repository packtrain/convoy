"use client";

import { useCallback } from "react";
import { NotFoundState } from "@/components/blocks/not-found-state";
import { TaskArtifactPanel } from "@/components/blocks/artifacts/task-artifact-panel";
import { TaskArtifactPanelSkeleton } from "@/components/blocks/artifacts/task-artifact-panel-skeleton";
import { ArtifactDetails } from "@/components/blocks/artifacts/artifact-details";
import { Button } from "@/components/ui/button";
import { AppLink, appRoute, useNavigationLocation, useRouteParams, withProjectTaskArtifact } from "@/lib/navigation";
import {
  useArtifactOwningTask,
  useTaskArtifact,
  useUpdateTaskArtifact,
} from "@/lib/artifacts/hooks/use-task-artifacts";

export default function ArtifactFullPage() {
  const { organizationSlug, projectAlias, artifactId } = useRouteParams<{
    organizationSlug: string;
    projectAlias: string;
    artifactId: string;
  }>();
  // Auth is gated by the organization layout; invalid/inaccessible IDs resolve to null.
  const artifact = useTaskArtifact(artifactId);
  const updateArtifact = useUpdateTaskArtifact();
  // Owning task context: archived-task read-only parity with the sidebar
  // panel, plus the back-to-task link and thread-handoff wiring.
  const { task, isReadOnly } = useArtifactOwningTask(artifact);
  const noop = useCallback(() => undefined, []);
  // `?comment=` from a notification opens the comments rail on it.
  const focusCommentId = new URLSearchParams(useNavigationLocation().search).get("comment") ?? undefined;

  if (artifact === undefined) {
    return (
      <div className="flex h-svh min-h-0 flex-col bg-background">
        <TaskArtifactPanelSkeleton details />
      </div>
    );
  }

  if (artifact === null) {
    return (
      <div className="flex h-svh flex-col">
        <NotFoundState
          title="Artifact not found"
          action={
            <Button variant="secondary" asChild>
              <AppLink href={appRoute.projectArtifacts(organizationSlug, projectAlias)}>Back to artifacts</AppLink>
            </Button>
          }
        />
      </div>
    );
  }

  // Back to the artifact opened over the task sidebar on the project list view, or to the project's artifacts.
  const backTarget = !artifact.taskId
    ? appRoute.projectArtifacts(organizationSlug, projectAlias)
    : task
      ? withProjectTaskArtifact(
          appRoute.project(organizationSlug, projectAlias).pathname,
          {},
          task.refId,
          artifact._id,
          task.isArchived ? true : undefined
        )
      : undefined;

  return (
    <TaskArtifactPanel
      selectedArtifactId={artifact._id}
      fullPage
      backTarget={backTarget}
      onClose={noop}
      onInvalidSelection={noop}
      onUpdateArtifact={updateArtifact}
      disabled={isReadOnly !== false}
      projectId={artifact.projectId}
      taskId={task?._id}
      taskRefId={task?.refId}
      focusCommentId={focusCommentId}
      details={({ openHistory }) => (
        <ArtifactDetails
          artifact={artifact}
          task={task}
          organizationSlug={organizationSlug}
          projectAlias={projectAlias}
          onOpenHistory={openHistory}
        />
      )}
    />
  );
}
