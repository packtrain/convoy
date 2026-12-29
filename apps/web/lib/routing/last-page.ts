"use client";

import { useCallback, useEffect } from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { readLocalJson, userStorageKey } from "@/lib/browser/local-storage";
import { useUserStorage, writeUserStorage } from "@/lib/browser/use-user-storage";
import { appRoute, emitNavigationLocationChange, href, targetFromHref, useNavigationLocation, type NavigationLocation, type RouteTarget } from "@/lib/navigation";
import { isRecord } from "@/lib/type-guards";

/*
 * The last page visited in each project, per user and browser
 * (docs/specs/project-pins.md#opening-a-pin).
 */

const LAST_PAGES = "last-pages";

interface ProjectRoute {
  _id: Id<"projects">;
  organizationSlug: string;
  alias: string;
}

/** Stores the page by project ID and without its `/o/slug/alias`, which can change. */
export function recordLastPage(userId: string, project: ProjectRoute, { pathname, search }: NavigationLocation) {
  const [, root, organizationSlug, alias, ...page] = pathname.split("/");
  if (root !== "o" || organizationSlug !== project.organizationSlug || alias?.toUpperCase() !== project.alias) return;
  // A change request expires, so it is no page to come back to.
  if (page[0] === "approvals") return;
  // A settings query can carry a half-finished sign-in.
  const query = page[0] === "settings" ? "" : search;
  const stored = readLocalJson(userStorageKey(userId, LAST_PAGES));
  writeUserStorage(userId, LAST_PAGES, { ...(isRecord(stored) ? stored : {}), [project._id]: page.map((segment) => `/${segment}`).join("") + query });
}

function restorePage(project: ProjectRoute, page: unknown): RouteTarget | null {
  if (typeof page !== "string" || !/^([/?]|$)/.test(page)) return null;
  const root = href(appRoute.project(project.organizationSlug, project.alias));
  const target = targetFromHref(root + page);
  return target.pathname === root || target.pathname.startsWith(`${root}/`) ? target : null;
}

/** Looks up a project's last page, as a link that `isReopened` recognizes. */
export function useLastPages(): (project: ProjectRoute) => RouteTarget | null {
  const pages = useUserStorage(LAST_PAGES);
  const { pathname } = useNavigationLocation();
  return useCallback(
    (project) => {
      const target = restorePage(project, isRecord(pages) ? pages[project._id] : undefined);
      return target && target.pathname !== pathname ? { ...target, hash: REOPENED_HASH } : target;
    },
    [pages, pathname]
  );
}

// A link carries the mark in its hash, so it survives a new tab or a "leave this page?" dialog.
// On arrival it moves to the history entry, so it ends with that visit and stays out of copied URLs.
const REOPENED_HASH = "#reopened";
const REOPENED_STATE = "convoyReopened";

function isReopened() {
  return window.location.hash === REOPENED_HASH || window.history.state?.[REOPENED_STATE] === true;
}

export function settleReopened() {
  if (window.location.hash !== REOPENED_HASH) return;
  window.history.replaceState({ ...window.history.state, [REOPENED_STATE]: true }, "", window.location.pathname + window.location.search);
  emitNavigationLocationChange();
}

let leaveProjectPage: (() => void) | null = null;

/** The project layout says how to leave its pages, so "not found" states need no router or project. */
export function registerLeaveProjectPage(leave: () => void) {
  leaveProjectPage = leave;
  return () => {
    leaveProjectPage = null;
  };
}

/** For a "not found" page: when a last page was reopened and is gone, goes to the project's tasks. */
export function useLeaveGonePage() {
  useEffect(() => {
    if (isReopened()) leaveProjectPage?.();
  }, []);
}
