import { CircleCheck, CircleDot, CircleX, GitMerge, GitPullRequest, GitPullRequestClosed, Plug, SquarePlus, Tag, Workflow, type LucideIcon } from "lucide-react";
import type { AutomationTriggerKind } from "@/convex/lib/contracts/automations";
import type { MessageEvent } from "@/convex/lib/contracts/validators";
import { ServiceIcon } from "../connectors/use-connector-tool";

const ICONS: Record<AutomationTriggerKind, LucideIcon> = {
  "pull_request.opened": GitPullRequest,
  "pull_request.merged": GitMerge,
  "pull_request.closed": GitPullRequestClosed,
  "task.created": SquarePlus,
  "task.status_changed": Workflow,
  "issue.opened": CircleDot,
  "issue.closed": CircleCheck,
  "issue.labeled": Tag,
  "commit.checks_failed": CircleX,
  "connection.event": Plug,
};
// A message can outlive its trigger's kind.
const icons: Partial<Record<string, LucideIcon>> = ICONS;

/** A trigger's icon: the service's own, or the one of Convoy's or GitHub's trigger. Here and not with the automations' settings, because every thread loads it. */
export function TriggerIcon({ trigger: { kind, source } }: { trigger: NonNullable<MessageEvent["trigger"]> }) {
  if (source) return <ServiceIcon provider={source.provider} name={source.service} className="size-4" />;
  const Icon = icons[kind];
  return Icon ? <Icon className="size-4 shrink-0 text-muted-foreground" /> : null;
}
