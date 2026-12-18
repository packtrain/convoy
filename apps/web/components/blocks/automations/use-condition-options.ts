"use client";

import { useEffect, useMemo, useState } from "react";
import { useConvex } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ConditionOptions, ConnectedRepository, TaskConditionOptions } from "@/convex/automations/lib/validators";
import { showConvexErrorToast } from "@/lib/errors";

// Read once, not subscribed: every sync rewrites the repository and pull request rows these come from.

type ProjectQuery<T> = FunctionReference<"query", "public", { projectId: Id<"projects"> }, T>;
type Read<T> = { key: string; value: T } | { key: string; failed: true };

/** `undefined` while loading, `null` after a failed read, which a toast reports. Keyed by query and project, so a switch never shows the last one's values. */
function useReadOnce<T>(query: ProjectQuery<T>, projectId: Id<"projects"> | null, failure: string): T | null | undefined {
  const convex = useConvex();
  // Each `api` lookup is a new reference; the function's name is what stays the same.
  const name = getFunctionName(query);
  const key = `${name}:${projectId}`;
  const [read, setRead] = useState<Read<T> | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    void (async () => {
      try {
        // Inside the try: the client can throw a cached error before it returns a promise.
        const value = await convex.query(query, { projectId });
        if (live) setRead({ key: `${name}:${projectId}`, value });
      } catch (error) {
        if (!live) return;
        setRead({ key: `${name}:${projectId}`, failed: true });
        showConvexErrorToast(error, failure);
      }
    })();
    return () => {
      live = false;
    };
    // `query` is the function `name` stands for; `failure` is a constant at each call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convex, name, projectId]);
  if (!read || read.key !== key) return undefined;
  return "failed" in read ? null : read.value;
}

const NO_OPTIONS: ConditionOptions = { targetBranches: [], labels: [], authors: [] };

/**
 * The project's Connected repositories, as an id-to-`owner/name` map. `undefined` while loading and `null` after a
 * failed read, so neither names a stored repository "disconnected".
 */
export function useRepositoryNames(projectId: Id<"projects"> | null): ReadonlyMap<string, string> | null | undefined {
  const repositories: ConnectedRepository[] | null | undefined = useReadOnce(api.automations.core.repositories, projectId, "Could not load the connected repositories");
  return useMemo(() => repositories && new Map(repositories.map((repository) => [repository.id as string, repository.name])), [repositories]);
}

/**
 * Branches, labels, and authors the pickers offer, from the repositories' pull requests, or their issues for an issue
 * Trigger; typed values still work while loading or after a failure.
 */
export function useConditionOptions(projectId: Id<"projects"> | null, fromIssues = false): ConditionOptions {
  const query = fromIssues ? api.automations.core.issueConditionOptions : api.automations.core.conditionOptions;
  return useReadOnce(query, projectId, "Could not load the condition values") ?? NO_OPTIONS;
}

/** Lists and labels the task pickers offer: `undefined` while loading, `null` after a failed read. `projectId` null skips it. */
export function useTaskConditionOptions(projectId: Id<"projects"> | null): TaskConditionOptions | null | undefined {
  return useReadOnce(api.automations.core.taskConditionOptions, projectId, "Could not load the Lists and labels");
}
