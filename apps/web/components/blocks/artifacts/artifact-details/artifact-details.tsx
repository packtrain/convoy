"use client";

import type { ReactNode } from "react";
import { useQuery } from "convex/react";
import { Lock, Users } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { Attribution } from "@/convex/lib/contracts/attribution";
import type { TaskArtifactContentType, ArtifactVisibility } from "@/convex/artifacts/lib/validators";
import { AuthorAvatar } from "@/components/blocks/attribution";
import { toTimelineThreadRow } from "@/components/blocks/integrations";
import { TimelineThreadRowCard } from "@/components/blocks/tasks/task-timeline";
import { TaskRefWithType } from "@/components/blocks/tasks/task-ref-with-type";
import { Skeleton } from "@/components/ui/skeleton";
import { TaskThreadComposer } from "@/components/blocks/tasks/task-thread-composer/task-thread-composer";
import { formatCompactRelativeTime } from "@/lib/format-relative-time";
import { AppLink, appRoute } from "@/lib/navigation";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import type { TaskTypeSummary } from "@/lib/tasks/types";

type Person = { name: string; avatarUrl: string | null };

export interface ArtifactDetailsArtifact {
  _id: Id<"artifacts">;
  projectId: Id<"projects">;
  name: string;
  taskId?: Id<"tasks">;
  contentType: TaskArtifactContentType;
  visibility?: ArtifactVisibility;
  updatedAt: number;
  createdByUser: Person;
  updatedByUser: Person & { attribution?: Attribution };
}

const updatedAgo = (at: number) => {
  const compact = formatCompactRelativeTime(at);
  return compact === "now" ? "just now" : `${compact} ago`;
};

const CONTENT_TYPE_LABELS = { markdown: "Markdown", html: "HTML" } as const satisfies Record<TaskArtifactContentType, string>;

/** The artifact full page's details: properties, a composer that starts a thread about it, and those threads (docs/specs/project-artifacts.md#artifact-sidebar). */
export function ArtifactDetails({
  artifact,
  task,
  organizationSlug,
  projectAlias,
  onOpenHistory,
}: {
  artifact: ArtifactDetailsArtifact;
  /** A task artifact's task, as the page loaded it. */
  task?: { refId: string; name: string; taskType: TaskTypeSummary } | null;
  organizationSlug: string;
  projectAlias: string;
  onOpenHistory: () => void;
}) {
  // Viewers have no thread access, so they get no entry point (docs/specs/read-only-viewer-ux.md).
  const { canUseThreads } = useProjectPermissions(artifact.projectId);
  const threads = useQuery(api.cli.threads.lists.listByAttachedArtifact, canUseThreads ? { artifactId: artifact._id } : "skip");
  const updater = artifact.updatedByUser;

  return (
    <div className="space-y-6">
      <section className="space-y-1">
        <h3 className="mb-2 text-sm font-medium">Properties</h3>
        <PropertyRow label="Type">{CONTENT_TYPE_LABELS[artifact.contentType]}</PropertyRow>
        <PropertyRow label="Owner">
          <AuthorAvatar author={{ memberName: artifact.createdByUser.name, memberAvatarUrl: artifact.createdByUser.avatarUrl }} compact className="size-5" />
          <span className="truncate">{artifact.createdByUser.name}</span>
        </PropertyRow>
        {!artifact.taskId && artifact.visibility ? (
          <PropertyRow label="Visibility">
            {artifact.visibility === "team" ? <Users className="size-3.5 text-muted-foreground" /> : <Lock className="size-3.5 text-muted-foreground" />}
            {artifact.visibility === "team" ? "Team" : "Private"}
          </PropertyRow>
        ) : null}
        {task ? (
          <PropertyRow label="Task">
            <AppLink href={appRoute.task(organizationSlug, task.refId)} className="flex min-w-0 items-center gap-2 hover:underline">
              <TaskRefWithType refId={task.refId} taskType={task.taskType} refInteractive={false} className="shrink-0 gap-1.5" refClassName="font-mono text-xs text-muted-foreground" />
              <span className="truncate">{task.name}</span>
            </AppLink>
          </PropertyRow>
        ) : null}
        <PropertyRow label="Updated">
          <button type="button" title="Open version history" onClick={onOpenHistory} className="flex min-w-0 cursor-pointer items-center gap-2 hover:underline">
            <AuthorAvatar author={{ attribution: updater.attribution, memberName: updater.name, memberAvatarUrl: updater.avatarUrl }} compact className="size-5" />
            <span className="truncate">
              {updatedAgo(artifact.updatedAt)} by {updater.name}
            </span>
          </button>
        </PropertyRow>
      </section>
      {canUseThreads ? (
        <section>
          <h3 className="mb-2 text-sm font-medium">Threads</h3>
          <TaskThreadComposer
            artifact={{ artifactId: artifact._id, name: artifact.name }}
            projectId={artifact.projectId}
            organizationSlug={organizationSlug}
            projectAlias={projectAlias}
            composerContainerClassName="p-0"
          />
          {/* The task activity log's thread cards. */}
          <div className="mt-2">
            {threads === undefined ? (
              <Skeleton className="my-1 h-9 rounded-md" aria-label="Loading" />
            ) : threads.length === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">No threads about this artifact yet.</p>
            ) : (
              threads.map((thread) => (
                <TimelineThreadRowCard key={thread._id} thread={toTimelineThreadRow(thread)} organizationSlug={organizationSlug} projectAlias={projectAlias} />
              ))
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function PropertyRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-4">
      <span className="w-24 shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-2 text-sm">{children}</span>
    </div>
  );
}
