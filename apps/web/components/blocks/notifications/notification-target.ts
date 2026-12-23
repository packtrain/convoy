import type { Doc } from "@/convex/_generated/dataModel";
import { assertNever } from "@/lib/type-guards";
import { appRoute } from "@/lib/navigation";

type TargetItem = Pick<Doc<"notifications">, "subject" | "snapshot"> & { orgSlug?: string; projectAlias?: string };

/** Where a notification row or toast opens, one case per subject kind; null for a row the recipient can no longer view. */
export function notificationTarget(item: TargetItem) {
  const { orgSlug, projectAlias, subject } = item;
  if (orgSlug === undefined || projectAlias === undefined) return null;
  switch (subject.kind) {
    case "task":
      return item.snapshot.taskRef !== undefined ? appRoute.projectTaskPage(orgSlug, projectAlias, item.snapshot.taskRef) : null;
    case "thread":
      return appRoute.projectThreadDetail(orgSlug, projectAlias, item.snapshot.inlineForkOf ?? subject.id);
    case "automation":
      return appRoute.projectAutomationDetail(orgSlug, projectAlias, subject.id);
    case "artifact":
      return appRoute.projectArtifact(orgSlug, projectAlias, subject.id, item.snapshot.artifactCommentId);
    // GitHub events go to Automations only and never notify.
    case "pull_request":
    case "issue":
      return null;
    default:
      return assertNever(subject);
  }
}
