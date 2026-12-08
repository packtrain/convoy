"use client";

import { useEffect } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { readLocalString, writeLocalString } from "@/lib/browser/local-storage";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";

/** The server writes at most once a day, so this browser asks at most once a day too. */
const STAMP_INTERVAL_MS = 24 * 60 * 60_000;

/** Stamps the project as visited, so its Recurring tasks keep running (docs/specs/recurring-tasks.md#inactive-project). */
export function MarkProjectOpened() {
  const route = useOptionalCurrentOrgProject();
  // Same args as the page's own lookup, so the subscription is shared.
  const project = useQuery(
    api.projects.core.getByAlias,
    route?.projectAlias ? { organizationId: route.organizationId, alias: route.projectAlias } : "skip"
  );
  const markOpened = useMutation(api.projects.core.markOpened);
  const projectId = project?._id;
  useEffect(() => {
    if (!projectId) return;
    const key = `convoy.project-opened:${projectId}`;
    if (Date.now() - Number(readLocalString(key) ?? 0) < STAMP_INTERVAL_MS) return;
    // Best effort: a failed stamp only matters after 60 days without another visit.
    markOpened({ id: projectId })
      .then(() => writeLocalString(key, String(Date.now())))
      .catch(() => {});
  }, [projectId, markOpened]);
  return null;
}
