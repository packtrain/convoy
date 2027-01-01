import { MAX_CONDITION_VALUE_LENGTH, MAX_CONDITION_VALUES } from "./lib/constants";

/** User-facing errors of the automations domain (docs/specs/automations.md). Tests assert on these strings. */
export const errors = {
  AUTOMATION_AUTHORIZE_PRECHECK: "Authorize the Bash precheck again for this target. In the CLI, pass --check-script and --check-path for every checkout.",
  AUTOMATION_INVALID_PRECHECK: "Provide a nonempty Bash script up to 16 KiB and a skip reason up to 500 characters. Timeout must be a whole number from 1 to 600 seconds.",
  AUTOMATION_NOT_FOUND: "Automation not found",
  AUTOMATION_NAME_REQUIRED: "Automation name cannot be empty",
  AUTOMATION_ACTIONS: "An automation has one action, or Create a task followed by Start a thread",
  AUTOMATION_LIST_NOT_FOUND: "Pick one of the workspace's Lists for the new task",
  AUTOMATION_LABEL_NOT_FOUND: "Pick one of the workspace's labels for the new task",
  AUTOMATION_OUTSIDE_AUTHORS_UNSUPPORTED: "Outside authors apply to issue triggers only",
  AUTOMATION_EVENT_REQUIRED: "Choose the event of a connection that starts the automation",
  AUTOMATION_CONDITION_REPEATED: "Each field takes one condition",
  AUTOMATION_TOO_LARGE: "This automation is too large to save. Shorten its prompt or its conditions",
  RUNS_PER_HOUR_INVALID: "Runs per hour must be a whole number from 1 to 10,000",
  AUTOMATION_NOT_MANAGER: "Only the member it runs as, or a workspace admin, can change this automation",
  AUTOMATION_PROFILE_NOT_OWNED: "Pick your own CLI profile in this workspace",
  AUTOMATION_PATH_NOT_FOUND: "That working path is not on the CLI profile",
  AUTOMATION_WORKTREE_PATH: "A new worktree needs a repository path",
  AUTOMATION_GUIDE_WORKTREE: "A Guide runs in a new worktree, since its agent checks out the pull request. Pick New worktree on a repository path",
  AUTOMATION_AGENT_NOT_FOUND: "Workspace agent not found",
  AUTOMATION_PROMPT_REQUIRED: "Write a prompt for the thread",
  AUTOMATION_GUIDE_PROMPT_REQUIRED: "Write a Guide prompt, or leave it out to use the workspace's",
  AUTOMATION_PROJECT_RUN_ADMIN: "Only a workspace admin can run an automation as the workspace, or change one that does",
  AUTOMATION_PROJECT_RUN_GUIDE_ONLY: "Run as Workspace runs only the Generate a PR Guide action for now",
  AUTOMATION_PROJECT_RUN_PROFILE: "A workspace run uses the automation space: leave out the CLI profile and path",
  AUTOMATION_PROJECT_RUN_NO_ENVIRONMENT:
    "Run as Workspace needs a team environment connected to this workspace. A workspace admin connects one in Settings → Environments.",
  automationPromptTooLong: (max: number) => `The prompt must be at most ${max.toLocaleString("en-US")} characters`,
  automationNameTooLong: (max: number) => `Automation name must be at most ${max} characters`,
  automationLimitReached: (max: number) => `A workspace can have up to ${max} automations`,
  automationConditionUnknown: (field: string, trigger: string) => `${trigger} has no condition "${field}"`,
  automationConditionOperator: (label: string, operator: string) => `${label} does not take "${operator}"`,
  automationTaskTextTooLong: (text: "title" | "description", max: number) => `The task's ${text} must be at most ${max.toLocaleString("en-US")} characters`,
  automationTaskTypeUnknown: (key: string) => `There is no task type "${key}"`,
  automationConditionValueUnknown: (label: string, value: string) => `${label} has no value "${value}"`,
  automationConditionValues: (label: string, text: boolean) =>
    text
      ? `${label} needs one text of at most ${MAX_CONDITION_VALUE_LENGTH} characters`
      : `${label} needs 1 to ${MAX_CONDITION_VALUES} values of at most ${MAX_CONDITION_VALUE_LENGTH} characters each`,
  automationConditionNumber: (label: string) => `${label} needs a number of at most 15 digits`,
  automationConditionBoolean: (label: string) => `${label} is either true or false`,
  /** The fit rule's refusal names both halves. */
  automationActionDoesNotFit: (action: string, needs: string, trigger: string) => `${action} needs ${needs}, and ${trigger} has none`,
} as const;
