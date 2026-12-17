import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";
import { automationActionValidator, automationRunAsValidator, automationTriggerValidator } from "../../lib/contracts/automations";

/** An Automation as the settings list, its page, and the CLI read it. */
export const automationReturnValidator = v.object({
  _id: v.id("automations"),
  projectId: v.id("projects"),
  name: v.string(),
  paused: v.boolean(),
  pauseReason: v.optional(v.literal("run_limit")),
  runAs: automationRunAsValidator,
  trigger: automationTriggerValidator,
  actions: v.array(automationActionValidator),
  actingUser: v.object({ _id: v.id("users"), name: v.string(), avatarUrl: v.optional(v.string()) }),
  /** The caller may pause, resume, rename, and delete it: they are its Acting user or a project admin. */
  canManage: v.boolean(),
  createdAt: v.number(),
});
export type AutomationReturn = Infer<typeof automationReturnValidator>;

export function toAutomation(row: Doc<"automations">, extra: { actingUser: { name: string; avatarUrl?: string }; canManage: boolean }): AutomationReturn {
  return {
    _id: row._id,
    projectId: row.projectId,
    name: row.name,
    paused: row.paused,
    ...(row.pauseReason ? { pauseReason: row.pauseReason } : {}),
    runAs: row.runAs,
    trigger: row.trigger,
    actions: row.actions,
    actingUser: { _id: row.actingUserId, ...extra.actingUser },
    canManage: extra.canManage,
    createdAt: row._creationTime,
  };
}
