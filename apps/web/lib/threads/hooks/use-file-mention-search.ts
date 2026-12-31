"use client";

import { useEffect, useState } from "react";
import { useConvex } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { isRecord } from "@/lib/type-guards";

const SEARCH_DEBOUNCE_MS = 150;

/** Where file searches execute: the composer's selected profile + path entry. */
export interface FileMentionContext {
  profileId: string;
  pathId: string;
  isProfileOnline: boolean;
}

function parseFiles(resultJson: string | undefined): string[] {
  if (!resultJson) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(resultJson);
    if (!isRecord(parsed) || !Array.isArray(parsed.files)) {
      return [];
    }
    return parsed.files.filter((file): file is string => typeof file === "string");
  } catch {
    return [];
  }
}

/**
 * Live repo-file search for composer @-mentions (OS-1144): debounce the query, enqueue
 * a `searchFiles` op on the worktree op channel, watch the row for the CLI's result.
 * Previous results stay rendered while a newer query is in flight. Inert without an
 * active @ trigger, an online agent, or a Convex provider (composer unit tests) — hence
 * the raw-client API, which doesn't throw without one.
 */
export function useFileMentionSearch(
  context: FileMentionContext | null,
  query: string | null
): { files: string[]; isLoading: boolean } {
  const convex = useConvex();
  // The results carry the directory and query they answered: isLoading stays true from the first
  // keystroke until the *current* query settles, with no "no results" flash across the gaps, and
  // another directory's files never show.
  const [settled, setSettled] = useState<{ pathKey: string; query: string; files: string[] } | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState<string | null>(null);

  const profileId = context?.isProfileOnline ? context.profileId : null;
  const pathId = context?.isProfileOnline ? context.pathId : null;
  const enabled =
    convex !== undefined && profileId !== null && pathId !== null && query !== null;

  // Render-phase adjustment (not an effect): closing the menu, or leaving its Files filter,
  // clears the search at once, so reopening it can't offer the last query's files.
  if (!enabled && (debouncedQuery !== null || settled !== null)) {
    setDebouncedQuery(null);
    setSettled(null);
  }

  const pathKey = `${profileId}:${pathId}`;
  const current = enabled && settled?.pathKey === pathKey ? settled : null;

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const timeout = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timeout);
  }, [enabled, query]);

  // One search per debounced query, from its request to its result. A newer one stops it, so an older result is
  // never consumed (the row gets TTL-pruned server-side).
  useEffect(() => {
    if (!convex || debouncedQuery === null || !profileId || !pathId) {
      return;
    }
    let isStopped = false;
    let unsubscribe = () => {};
    const stop = () => {
      // Once: a second unsubscribe throws.
      if (isStopped) return;
      isStopped = true;
      unsubscribe();
    };
    const settle = (files: string[]) => {
      if (isStopped) return;
      stop();
      setSettled({ pathKey: `${profileId}:${pathId}`, query: debouncedQuery, files });
    };
    convex
      .mutation(api.cli.worktreeOps.enqueue, {
        profileId: profileId as Id<"cliProfiles">,
        kind: "searchFiles",
        pathId,
        query: debouncedQuery,
      })
      .then((opId) => {
        if (isStopped) return;
        const watch = convex.watchQuery(api.cli.worktreeOps.get, { opId });
        // A failed read, or a row already pruned, ends the search too, so the menu stops waiting on it.
        const consume = () => {
          try {
            const op = watch.localQueryResult();
            if (op === undefined || op?.status === "pending") return;
            settle(op?.status === "done" ? parseFiles(op.resultJson) : []);
          } catch {
            settle([]);
          }
        };
        unsubscribe = watch.onUpdate(consume);
        // Consume a result that already settled before this watcher attached.
        consume();
      })
      .catch(() => settle([]));
    return stop;
  }, [convex, debouncedQuery, pathId, profileId]);

  return {
    files: current?.files ?? [],
    isLoading: enabled && current?.query !== query,
  };
}
