import { GitPullRequest, MessageSquarePlus, type LucideIcon } from "lucide-react";
import type { AutomationActionKind, AutomationTriggerKind } from "@/convex/lib/contracts/automations";

// The catalogs' looks; what each Trigger is about and what each Action needs live in the contract.

export const TRIGGER_UI: Record<AutomationTriggerKind, { icon: LucideIcon; group: string; when: string }> = {
  "pull_request.opened": { icon: GitPullRequest, group: "Pull requests", when: "a pull request opens" },
};

export const ACTION_UI: Record<AutomationActionKind, { icon: LucideIcon; does: string }> = {
  start_thread: { icon: MessageSquarePlus, does: "start a thread" },
};

/** "When a pull request opens, start a thread" (docs/specs/automations.md#ui). */
export function ruleInWords(trigger: AutomationTriggerKind, actions: readonly AutomationActionKind[]): string {
  return `When ${TRIGGER_UI[trigger].when}, ${actions.map((action) => ACTION_UI[action].does).join(" and ")}`;
}
