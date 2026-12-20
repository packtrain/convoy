import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { PROJECT_RUN_GRANTS, type ProjectGrant } from "./contracts/automations";

// A project-run Automation's grants (docs/specs/automations.md#run-as-project). At most a few rows per Automation.

export async function listAutomationGrants(ctx: QueryCtx | MutationCtx, automationId: Id<"automations">): Promise<Doc<"projectGrants">[]> {
  return ctx.db
    .query("projectGrants")
    .withIndex("by_automationId", (q) => q.eq("automationId", automationId))
    .take(20);
}

const sameGrant = (a: ProjectGrant, b: ProjectGrant) => a.integration === b.integration && a.resource === b.resource && a.action === b.action;

/**
 * What the Automation should hold: its Actions' grants while it runs as Project and is not paused by hand. The run limit's
 * pause stops new events only, so threads already started keep their grants.
 */
export function desiredGrants(automation: Pick<Doc<"automations">, "runAs" | "paused" | "pauseReason" | "actions">): ProjectGrant[] {
  if (automation.runAs !== "project" || (automation.paused && automation.pauseReason !== "run_limit")) return [];
  return automation.actions.flatMap((action) => PROJECT_RUN_GRANTS[action.kind] ?? []);
}

/** The Automation holds every grant its Actions need, and needs at least one. */
export function holdsDesiredGrants(automation: Pick<Doc<"automations">, "runAs" | "paused" | "pauseReason" | "actions">, rows: readonly Doc<"projectGrants">[]): boolean {
  const wanted = desiredGrants(automation);
  return wanted.length > 0 && wanted.every((grant) => holdsGrant(rows, grant));
}

/** Writes and deletes the Automation's rows to match `desiredGrants`; a deleted Automation (`null`) keeps none. */
export async function syncAutomationGrants(
  ctx: MutationCtx,
  automationId: Id<"automations">,
  automation: Pick<Doc<"automations">, "projectId" | "runAs" | "paused" | "pauseReason" | "actions"> | null
): Promise<void> {
  const want = automation ? desiredGrants(automation) : [];
  const rows = await listAutomationGrants(ctx, automationId);
  for (const row of rows) if (!want.some((grant) => sameGrant(grant, row))) await ctx.db.delete("projectGrants", row._id);
  for (const grant of want) {
    if (automation && !rows.some((row) => sameGrant(grant, row))) await ctx.db.insert("projectGrants", { projectId: automation.projectId, automationId, ...grant });
  }
}

export function holdsGrant(rows: readonly Doc<"projectGrants">[], grant: ProjectGrant): boolean {
  return rows.some((row) => sameGrant(row, grant));
}
