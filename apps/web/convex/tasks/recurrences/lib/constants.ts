/** Closed Occurrences a Recurrence keeps; older ones are archived when a new one is created (docs/specs/recurring-tasks.md#archiving-older-occurrences). */
export const KEEP_CLOSED_OCCURRENCES = 10;

/** A slot reached later than this is skipped as `late` (docs/specs/recurring-tasks.md#when-an-occurrence-is-created). */
export const LATE_AFTER_MS = 15 * 60_000;

/** Due Recurrences one tick schedules; a full page schedules the tick again (docs/specs/recurring-tasks.md#mechanism). */
export const TICK_PAGE_SIZE = 200;

/** A slot pauses the Recurrence when the project's last visit and its last save are both older (docs/specs/recurring-tasks.md#inactive-project). */
export const INACTIVE_AFTER_MS = 60 * 24 * 60 * 60_000;
