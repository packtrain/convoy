"use client";

import type { Id } from "@/convex/_generated/dataModel";
import { hasProjectPermission, ProjectPermission } from "@/lib/authz/permissions";
import { useCurrentProject } from "@/lib/routing/use-current-project";
import { useResourceLists } from "./use-resource-mentions";

/**
 * Keeps the sidebar project's agents, people, workflows, automations and Lists subscribed for as long as the app is open, so every
 * composer's `@` menu has them at once (docs/specs/cli-composer-file-mentions.md#reads). Mounted once, by the organization layout.
 */
export function ResourceMentionSubscriptions({ organizationId, organizationSlug }: { organizationId: Id<"organizations">; organizationSlug: string }) {
  const { project } = useCurrentProject(organizationId, organizationSlug);
  useResourceLists(project && hasProjectPermission(project.myRole, ProjectPermission.CLI_THREAD) ? project._id : undefined, "all");
  return null;
}
