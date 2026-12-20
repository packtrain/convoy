"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { formatDistanceToNow } from "date-fns";
import { Check, HardDrive } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState } from "@/components/custom/empty-state";
import { AppLink, appRoute } from "@/lib/navigation";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { SpacesDialog } from "@/components/blocks/organization/settings/environments";
import { PROJECT_SETTINGS_SECTION_DESCRIPTIONS } from "@/components/blocks/project/settings/project-settings-config";

type AllowedEnvironment = FunctionReturnType<typeof api.cli.environments.listForProject>[number];

function presence({ enrolled, isOnline, lastSeenAt }: AllowedEnvironment) {
  if (isOnline) return { online: true, label: "Online" };
  if (!enrolled || lastSeenAt === undefined) return { online: false, label: "Waiting for the machine" };
  return { online: false, label: `Last seen ${formatDistanceToNow(lastSeenAt, { addSuffix: true })}` };
}

function EnvironmentRow({ environment, onConnect, onSpaces, connecting }: { environment: AllowedEnvironment; onConnect: () => void; onSpaces: () => void; connecting: boolean }) {
  const { online, label } = presence(environment);
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", online ? "bg-success" : "bg-muted-foreground/40")} aria-hidden />
          <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
        </span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {label}{!environment.connected ? " · Not connected" : !environment.enrolled ? " · Members see it once the machine enrolls" : ""}
        </span>
      </div>
      {environment.connected ? (
        <>
          {environment.enrolled && <Button variant="ghost" size="sm" className="shrink-0 cursor-pointer" onClick={onSpaces}>Workspaces</Button>}
          <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5" aria-hidden />Connected</span>
        </>
      ) : (
        <Button variant="secondary" size="sm" className="shrink-0 cursor-pointer" disabled={connecting} onClick={onConnect}>Connect</Button>
      )}
    </div>
  );
}

/** The loaded section's shape: rows of a name line over the detail line, and the Connect button. */
function ProjectEnvironmentsLoading() {
  return (
    <div className="space-y-2" aria-label="Loading environments">
      {[0, 1].map((value) => (
        <div key={value} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2.5">
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-72" />
          </div>
          <Skeleton className="h-8 w-20 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/**
 * Project settings → Environments: the team environments the organization allows here, and Connect. Connecting sets
 * nothing up; each member's workspace starts on first use. Spec: docs/specs/cli-team-environments.md
 */
export function ProjectEnvironmentsSection({ projectId, organizationSlug, canManageOrganizationEnvironments }: {
  projectId: Id<"projects"> | null;
  organizationSlug: string;
  /** Only org owners and admins can open Organization settings → Environments. */
  canManageOrganizationEnvironments: boolean;
}) {
  const environments = useQuery(api.cli.environments.listForProject, projectId ? { projectId } : "skip");
  const connect = useMutation(api.cli.environments.connectProject);
  const [connecting, setConnecting] = useState<Id<"environments"> | null>(null);
  // By id, so an open Workspaces follows a rename and closes when the environment goes.
  const [spacesId, setSpacesId] = useState<Id<"environments"> | null>(null);
  const spaces = environments?.find((environment) => environment._id === spacesId && environment.connected && environment.enrolled);

  if (!projectId || environments === undefined) return <ProjectEnvironmentsLoading />;
  if (environments.length === 0) {
    return (
      <EmptyState
        fill
        icon={HardDrive}
        title="No environments"
        description="An organization admin adds team environments and allows projects to use them."
        action={canManageOrganizationEnvironments ? (
          <Button variant="secondary" asChild>
            <AppLink href={appRoute.organizationSettings(organizationSlug, "environments")}>Organization environments</AppLink>
          </Button>
        ) : undefined}
      />
    );
  }
  return (
    <section className="space-y-2" data-testid="project-environments-section">
      {/* The mobile settings header has no description, and Connect needs it: who sees a connected environment. */}
      <p className="pb-2 text-sm text-muted-foreground md:hidden">{PROJECT_SETTINGS_SECTION_DESCRIPTIONS.environments}</p>
      {environments.map((environment) => (
        <EnvironmentRow
          key={environment._id}
          environment={environment}
          connecting={connecting === environment._id}
          onSpaces={() => setSpacesId(environment._id)}
          onConnect={() => {
            setConnecting(environment._id);
            connect({ environmentId: environment._id, projectId })
              .catch((error: unknown) => showConvexErrorToast(error, "Failed to connect"))
              .finally(() => setConnecting(null));
          }}
        />
      ))}
      {spaces && <SpacesDialog key={spaces._id} environment={spaces} projectId={projectId} onClose={() => setSpacesId(null)} />}
    </section>
  );
}
