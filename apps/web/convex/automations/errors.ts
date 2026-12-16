/** User-facing errors of the automations domain (docs/specs/automations.md). Tests assert on these strings. */
export const errors = {
  AUTOMATION_NOT_FOUND: "Automation not found",
  AUTOMATION_NAME_REQUIRED: "Automation name cannot be empty",
  AUTOMATION_ONE_ACTION: "An automation has one action",
  AUTOMATION_CONDITIONS_UNSUPPORTED: "Conditions are not supported yet",
  AUTOMATION_NOT_MANAGER: "Only the member it runs as, or a project admin, can change this automation",
  AUTOMATION_PROFILE_NOT_OWNED: "Pick your own CLI profile in this project",
  AUTOMATION_PATH_NOT_FOUND: "That working path is not on the CLI profile",
  AUTOMATION_WORKTREE_PATH: "A new worktree needs a repository path",
  AUTOMATION_AGENT_NOT_FOUND: "Project agent not found",
  AUTOMATION_PROMPT_REQUIRED: "Write a prompt for the thread",
  automationPromptTooLong: (max: number) => `The prompt must be at most ${max.toLocaleString("en-US")} characters`,
  automationNameTooLong: (max: number) => `Automation name must be at most ${max} characters`,
  automationLimitReached: (max: number) => `A project can have up to ${max} automations`,
  /** The fit rule's refusal names both halves. */
  automationActionDoesNotFit: (action: string, needs: string, trigger: string) => `${action} needs ${needs}, and ${trigger} has none`,
} as const;
