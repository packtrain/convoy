/** Pins a user may have, across organizations (docs/specs/project-pins.md). */
export const MAX_PINNED_PROJECTS = 50;

/** `ids` with `id` moved in front of `beforeId`, or last for null. Unchanged when either is not in it. */
export function movePinnedProject<T extends string>(ids: T[], id: T, beforeId: T | null): T[] {
  const rest = ids.filter((candidate) => candidate !== id);
  const index = beforeId === null ? rest.length : rest.indexOf(beforeId);
  if (rest.length === ids.length || index === -1) return ids;
  return [...rest.slice(0, index), id, ...rest.slice(index)];
}
