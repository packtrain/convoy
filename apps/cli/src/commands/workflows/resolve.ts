import { api } from "../../convex/_generated/api.js";
import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import type { WorkflowSummary } from "./formatters.js";

/** A workflow of the task's project by ID or by name, ignoring case. A name two workflows share is rejected. */
export async function resolveWorkflowIdForTask(client: ConvoyClient, taskId: Id<"tasks">, value: string): Promise<Id<"workflows">> {
  const task = await client.query(api.tasks.core.getById, { id: taskId });
  if (!task) throw new Error("Task not found.");
  const workflows: WorkflowSummary[] = await client.query(api.workflows.core.listByProject, { projectId: task.projectId });
  const byId = workflows.find((workflow) => workflow._id === value);
  if (byId) return byId._id;
  const named = workflows.filter((workflow) => workflow.name.toLowerCase() === value.toLowerCase());
  if (named.length === 1) return named[0]._id;
  throw new Error(
    named.length > 1 ? `Several workflows are named "${value}". Pass its ID (see \`workflows list\`).` : `Workflow "${value}" not found (see \`workflows list\`).`
  );
}
