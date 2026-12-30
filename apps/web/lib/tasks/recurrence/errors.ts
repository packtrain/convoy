/** Shown and returned when a Recurrence's Acting user is gone (docs/specs/recurring-tasks.md#acting-user). Shared by Convex and the UI. */
export function actingUserGoneMessage(name: string): string {
  return `${name} is no longer in this workspace`;
}

/** The Recurrence's CLI profile or path is gone, or belongs to someone other than the Acting user. */
export const CLI_PROFILE_GONE_MESSAGE = "The CLI profile is gone. Pick one in Repeat";

/** The task's delegated agent was deleted while the Recurrence starts threads as it. */
export const AGENT_GONE_MESSAGE = "The agent is gone. Pick another in Repeat";

/** The Recurrence's Workflow was deleted. */
export const WORKFLOW_GONE_MESSAGE = "The workflow is gone. Pick another in Repeat";
