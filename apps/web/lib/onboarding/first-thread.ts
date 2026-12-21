/** First-run setup's first thread (docs/specs/onboarding.md#first-thread). */
export const SETUP_GOAL_MAX_LENGTH = 500;
export const SETUP_GOAL_EXAMPLE = "Build a mobile app for tracking daily habits and weekly streaks.";
/** The agent picker's runtimes, in selector order: the ones with a `default` mode. */
export const SETUP_CLI_TYPES = ["claude-code", "codex", "opencode", "cursor", "antigravity", "github-copilot"] as const;

export function buildSetupThreadPrompt({ projectId, projectName, goal }: { projectId: string; projectName: string; goal: string }): string {
  return [
    `Create three tasks in the Convoy project "${projectName}" for this goal:`,
    goal.trim(),
    "",
    "Make each task one concrete step toward the goal. Don't implement the tasks, and don't create, edit or delete any files.",
    "",
    "Use the `convoy` CLI on this machine, which is already signed in:",
    `1. Run \`convoy tasks list --project ${projectId}\`. If tasks for this goal exist from an earlier attempt, create only the missing ones.`,
    `2. Create each task with \`convoy tasks create --project ${projectId} --name "<task name>"\`. New tasks go to the project's Inbox.`,
    "",
    "If a `convoy` command fails, stop and tell me what it printed. Reply with the ref and name of each task you created.",
  ].join("\n");
}
