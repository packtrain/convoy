"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useMutation, useQuery } from "convex/react";
import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAppAuth, useAppConvexAuth } from "@/lib/auth/hooks";
import { readLocalString, userStorageKey, writeLocalJson } from "@/lib/browser/local-storage";
import { useUserStorage, writeUserStorage } from "@/lib/browser/use-user-storage";
import { showConvexErrorToast } from "@/lib/errors";
import { movePinnedProject } from "@/lib/projects/pinned-projects";
import type { NavProject } from "@/lib/routing/use-current-project";
import { isRecord, isString } from "@/lib/type-guards";

export type PinnedProject = FunctionReturnType<typeof api.projects.pinned.list>[number];

/** The last tiles the server confirmed, shown while the live ones load. */
const SNAPSHOT = "pinned-projects";
/** How many pins this browser showed last, readable before the user is known. Sign-out clears it. */
export const LAST_COUNT_KEY = userStorageKey("last", "pinned-count");
const neverChanges = () => () => undefined;

function isPinnedProject(value: unknown): value is PinnedProject {
  return (
    isRecord(value) &&
    [value._id, value.name, value.alias, value.organizationName, value.organizationSlug].every(isString) &&
    (value.color === undefined || isString(value.color)) &&
    (value.defaultListView === undefined || isRecord(value.defaultListView))
  );
}

function toPinnedProject(project: NavProject, organization: { name: string; slug: string }): PinnedProject {
  return {
    _id: project._id,
    name: project.name,
    alias: project.alias,
    color: project.color,
    defaultViewMode: project.defaultViewMode,
    defaultBoardGroupBy: project.defaultBoardGroupBy,
    defaultListGroupBy: project.defaultListGroupBy,
    defaultBoardRowGroupBy: project.defaultBoardRowGroupBy,
    defaultListView: project.defaultListView,
    organizationName: organization.name,
    organizationSlug: organization.slug,
  };
}

// While a change is saving, the live result can hold something the server will reject.
let pendingSaves = 0;
const saveListeners = new Set<() => void>();

function countSave(change: 1 | -1) {
  pendingSaves += change;
  saveListeners.forEach((listener) => listener());
}

function save(mutation: Promise<unknown>, failureMessage: string) {
  countSave(1);
  mutation.catch((error) => showConvexErrorToast(error, failureMessage)).finally(() => countSave(-1));
}

function useIsSaving() {
  return useSyncExternalStore(
    (listener) => {
      saveListeners.add(listener);
      return () => saveListeners.delete(listener);
    },
    () => pendingSaves > 0,
    () => false
  );
}

/**
 * The user's pins in order. `count` can be known before the pins themselves.
 * It is undefined on the server and while hydrating. Pins can't be moved until the order has loaded.
 */
export function usePinnedProjects(): { pins: PinnedProject[]; count: number | undefined; canMove: boolean } {
  const { userId } = useAppAuth();
  // A re-authenticating client reads as signed out, which would look like no pins.
  const { isAuthenticated } = useAppConvexAuth();
  const lastCount = useSyncExternalStore(neverChanges, () => Number(readLocalString(LAST_COUNT_KEY)) || 0, () => undefined);
  const snapshot = useUserStorage(SNAPSHOT);
  const cached = useMemo(() => (Array.isArray(snapshot) ? snapshot.filter(isPinnedProject) : []), [snapshot]);
  const ids = useQuery(api.users.preferences.get, isAuthenticated ? {} : "skip")?.pinnedProjectIds;
  const loaded = useQuery(api.projects.pinned.list, ids?.length ? {} : "skip");
  const tiles = loaded ?? cached;
  // The preferences hold the order, so moving and unpinning change only them.
  const pins = useMemo(() => (ids ? ids.flatMap((id) => tiles.find((project) => project._id === id) ?? []) : tiles), [ids, tiles]);

  const isConfirmed = !useIsSaving() && ids !== undefined && (loaded !== undefined || ids.length === 0);
  useEffect(() => {
    if (!userId || !isConfirmed) return;
    writeUserStorage(userId, SNAPSHOT, pins);
    writeLocalJson(LAST_COUNT_KEY, pins.length);
  }, [userId, isConfirmed, pins]);

  // Until the user is known, go by what this browser showed last.
  const knownCount = ids && !loaded ? ids.length : pins.length;
  return { pins, count: userId && lastCount !== undefined ? knownCount : lastCount, canMove: ids !== undefined };
}

function updatePinnedIds(localStore: OptimisticLocalStore, update: (ids: Id<"projects">[]) => Id<"projects">[]) {
  const preferences = localStore.getQuery(api.users.preferences.get, {});
  if (!preferences) return;
  localStore.setQuery(api.users.preferences.get, {}, { ...preferences, pinnedProjectIds: update(preferences.pinnedProjectIds) });
}

/** Moves a pin in front of another, or last for null. */
export function useMovePin() {
  const move = useMutation(api.projects.pinned.move).withOptimisticUpdate((localStore, { projectId, beforeProjectId }) =>
    updatePinnedIds(localStore, (ids) => movePinnedProject(ids, projectId, beforeProjectId))
  );
  return (projectId: Id<"projects">, beforeProjectId: Id<"projects"> | null) =>
    save(move({ projectId, beforeProjectId }), "Could not save the pin order");
}

/** Whether the project is pinned, undefined while loading, and a toggle for it. */
export function usePinToggle(project: NavProject, organization: { name: string; slug: string }) {
  const isPinned = useQuery(api.users.preferences.get, {})?.pinnedProjectIds.includes(project._id);
  const pin = useMutation(api.projects.pinned.pin).withOptimisticUpdate((localStore, { projectId }) => {
    const hadPins = Boolean(localStore.getQuery(api.users.preferences.get, {})?.pinnedProjectIds.length);
    const projects = localStore.getQuery(api.projects.pinned.list, {}) ?? (hadPins ? undefined : []);
    if (projects) localStore.setQuery(api.projects.pinned.list, {}, [...projects, toPinnedProject(project, organization)]);
    updatePinnedIds(localStore, (ids) => (ids.includes(projectId) ? ids : [...ids, projectId]));
  });
  const unpin = useMutation(api.projects.pinned.unpin).withOptimisticUpdate((localStore, { projectId }) =>
    updatePinnedIds(localStore, (ids) => ids.filter((id) => id !== projectId))
  );
  const toggle = () => {
    if (isPinned === undefined) return;
    save((isPinned ? unpin : pin)({ projectId: project._id }), isPinned ? "Could not unpin the workspace" : "Could not pin the workspace");
  };
  return { isPinned, toggle };
}
