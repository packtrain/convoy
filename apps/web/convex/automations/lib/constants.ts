/** docs/specs/automations.md#scope */
export const MAX_AUTOMATIONS_PER_PROJECT = 200;
export const MAX_AUTOMATION_NAME_LENGTH = 100;
/** Runs kept per Automation; the oldest goes past this. */
export const MAX_AUTOMATION_RUNS = 100;
/** The prompt's characters; the row's bytes are bounded by MAX_AUTOMATION_BYTES. */
export const MAX_AUTOMATION_PROMPT_LENGTH = 8_000;
/** A created task's title as the rule stores it, and as the run writes it. */
export const MAX_TASK_TITLE_LENGTH = 500;
/** One field of an event in a created task's description. */
export const MAX_TASK_VALUE_LENGTH = 8_000;
/** A stored row's bytes: 200 rows are 6.25 MiB, read twice by archive (list, then patch) inside one transaction's 16 MiB. */
export const MAX_AUTOMATION_BYTES = 32 * 1024;
/** Room a save leaves for what runs add later: the run count, the last run, the hour, and the pause reason. */
export const AUTOMATION_RUNTIME_RESERVE = 512;
/** Picks per condition, and the length of each value. The row's bytes are bounded by MAX_AUTOMATION_BYTES. */
export const MAX_CONDITION_VALUES = 20;
export const MAX_CONDITION_VALUE_LENGTH = 100;
/** The round limit: an Automation runs at most this many times in a row on its own work, and a thread names at most this many (docs/specs/automations.md#the-round-limit). */
export const MAX_AUTOMATION_ROUNDS = 3;
export const MAX_ROUND_AUTOMATIONS = 20;
/** Active Lists the row warning reads: unarchive does not check the active List cap, so a project can pass it. */
export const ACTIVE_LISTS_READ = 200;
