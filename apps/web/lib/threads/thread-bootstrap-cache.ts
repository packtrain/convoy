import type { ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";

export type ThreadBootstrapResult = FunctionReturnType<
  typeof api.cli.messageChunks.getThreadBootstrap
>;

type CacheEntry = {
  promise: Promise<ThreadBootstrapResult>;
  createdAt: number;
};

/** Short window so a preloaded cold-open promise is consumed once by `useCliMessages`. */
const PRELOAD_TTL_MS = 10_000;
const inflightByKey = new Map<string, CacheEntry>();

function cacheKey(threadId: string, limit: number): string {
  return `${threadId}:${limit}`;
}

/**
 * Starts `cli.messageChunks.getThreadBootstrap` from `ThreadRoutePreloader` so
 * `useCliMessages` receives the already-in-flight promise when it mounts (OS-3193).
 */
export function preloadThreadBootstrap(
  convex: Pick<ConvexReactClient, "query">,
  threadId: string,
  limit = 50
): void {
  const key = cacheKey(threadId, limit);
  const existing = inflightByKey.get(key);
  if (existing && Date.now() - existing.createdAt < PRELOAD_TTL_MS) {
    return;
  }
  const promise = convex.query(api.cli.messageChunks.getThreadBootstrap, {
    threadId,
    limit,
  });
  inflightByKey.set(key, { promise, createdAt: Date.now() });
  // Drop rejected entries so the consumer's retry can fire fresh.
  promise.catch(() => {
    if (inflightByKey.get(key)?.promise === promise) {
      inflightByKey.delete(key);
    }
  });
}

/** Consumes a preloaded bootstrap promise if fresh, otherwise runs the query once. */
export function consumeThreadBootstrap(
  convex: Pick<ConvexReactClient, "query">,
  threadId: string,
  limit = 50
): Promise<ThreadBootstrapResult> {
  const key = cacheKey(threadId, limit);
  const existing = inflightByKey.get(key);
  if (existing) {
    inflightByKey.delete(key);
    if (Date.now() - existing.createdAt < PRELOAD_TTL_MS) {
      return existing.promise;
    }
  }
  return convex.query(api.cli.messageChunks.getThreadBootstrap, {
    threadId,
    limit,
  });
}

export function clearThreadBootstrapCache(): void {
  inflightByKey.clear();
}
