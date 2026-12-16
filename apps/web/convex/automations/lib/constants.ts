/** docs/specs/automations.md#scope */
export const MAX_AUTOMATIONS_PER_PROJECT = 200;
export const MAX_AUTOMATION_NAME_LENGTH = 100;
/** Runs kept per Automation; the oldest goes past this. */
export const MAX_AUTOMATION_RUNS = 100;
/** Keeps 200 full rows inside one transaction's read limit, since list and Trigger matching read the composer. */
export const MAX_AUTOMATION_PROMPT_LENGTH = 8_000;
