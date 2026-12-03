/** Shown and returned when a Recurrence's Acting user is gone (docs/specs/recurring-tasks.md#acting-user). Shared by Convex and the UI. */
export function actingUserGoneMessage(name: string): string {
  return `${name} is no longer in this project`;
}
