"use client";

import { FileText } from "lucide-react";
import { Pill, PillAction, PillContent, PillIcon, PillText } from "@/components/ui/pill";
import type { CliMessageArtifact } from "@/convex/lib/contracts/validators";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";

/** An artifact a message references (OS-3036): removable in the composer, a link to the artifact once sent. */
export function ThreadArtifactPill({ artifact, onRemove }: { artifact: CliMessageArtifact; onRemove?: () => void }) {
  const params = useRouteParams<{ organizationSlug?: string; projectAlias?: string }>();
  const body = (
    <>
      <PillIcon>
        <FileText className="size-3.5 text-muted-foreground" />
      </PillIcon>
      <PillText title={artifact.name}>{artifact.name}</PillText>
    </>
  );
  if (onRemove) {
    return (
      <Pill className="max-w-[280px]">
        <PillContent>{body}</PillContent>
        <PillAction onClick={onRemove} aria-label={`Remove artifact ${artifact.name}`} />
      </Pill>
    );
  }
  const { organizationSlug, projectAlias } = params ?? {};
  return (
    <Pill className="max-w-[280px] pr-2 hover:bg-muted">
      {organizationSlug && projectAlias ? (
        <PillContent asChild>
          <AppLink href={appRoute.projectArtifact(organizationSlug, projectAlias, artifact.artifactId)} aria-label={`Open artifact ${artifact.name}`}>
            {body}
          </AppLink>
        </PillContent>
      ) : (
        <PillContent>{body}</PillContent>
      )}
    </Pill>
  );
}
