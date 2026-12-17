import {
  BookOpen,
  CircleCheck,
  CircleDot,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquarePlus,
  SquarePlus,
  Tag,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import type { AutomationActionKind, AutomationTriggerKind } from "@/convex/lib/contracts/automations";

// The catalogs' looks; what each Trigger is about and what each Action needs live in the contract.

export const TRIGGER_UI: Record<AutomationTriggerKind, { icon: LucideIcon; group: string; when: string }> = {
  "pull_request.opened": { icon: GitPullRequest, group: "Pull requests", when: "a pull request opens" },
};

export const ACTION_UI: Record<AutomationActionKind, { icon: LucideIcon; does: string }> = {
  start_thread: { icon: MessageSquarePlus, does: "start a thread" },
};

/** Catalog entries a later slice builds, listed disabled with a Soon tag (docs/specs/automations.md#ui). */
export const PLANNED_TRIGGERS: readonly { label: string; icon: LucideIcon; group: string }[] = [
  { label: "Pull request merged", icon: GitMerge, group: "Pull requests" },
  { label: "Pull request closed", icon: GitPullRequestClosed, group: "Pull requests" },
  { label: "Issue opened", icon: CircleDot, group: "GitHub Issues" },
  { label: "Issue closed", icon: CircleCheck, group: "GitHub Issues" },
  { label: "Label added to an issue", icon: Tag, group: "GitHub Issues" },
  { label: "Task created", icon: SquarePlus, group: "Tasks" },
  { label: "Task status changed", icon: Workflow, group: "Tasks" },
  { label: "Checks failed on a branch", icon: CircleX, group: "Checks" },
];

export const PLANNED_ACTIONS: readonly { label: string; icon: LucideIcon }[] = [
  { label: "Create a task", icon: SquarePlus },
  { label: "Generate a PR Guide", icon: BookOpen },
];

/** "When a pull request opens, start a thread" (docs/specs/automations.md#ui). */
export function ruleInWords(trigger: AutomationTriggerKind, actions: readonly AutomationActionKind[]): string {
  return `When ${TRIGGER_UI[trigger].when}, ${actions.map((action) => ACTION_UI[action].does).join(" and ")}`;
}
