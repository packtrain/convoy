"use client";

import { createContext, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

/** Reads a transcript row made, kept for the view so a remounted row reads nothing (OS-3176). */
export type TranscriptReadCache = Map<string, unknown>;

const MAX_ENTRIES = 200;

const TranscriptReadCacheContext = createContext<TranscriptReadCache | null>(null);

export function TranscriptReadCacheProvider({ children }: { children: ReactNode }) {
  const [cache] = useState<TranscriptReadCache>(() => new Map());
  return <TranscriptReadCacheContext.Provider value={cache}>{children}</TranscriptReadCacheContext.Provider>;
}

/** `null` outside a thread view: the caller reads as it always did. */
export function useTranscriptReadCache(): TranscriptReadCache | null {
  return useContext(TranscriptReadCacheContext);
}

/** Store a result; the oldest entry goes once the cache is full. */
export function rememberRead(cache: TranscriptReadCache, key: string, value: unknown): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

type ReadEntry<T> = { promise: Promise<T>; settled: boolean; value?: T };

/**
 * One read per key for the view: a row that unmounts mid-read still stores the
 * result, and a remount awaits it. A failed read is dropped so a retry reads again.
 */
export function cachedRead<T>(cache: TranscriptReadCache, key: string, read: () => Promise<T>): Promise<T> {
  const hit = cache.get(key) as ReadEntry<T> | undefined;
  if (hit) return hit.promise;
  const entry: ReadEntry<T> = { promise: read(), settled: false };
  entry.promise.then(
    (value) => {
      entry.value = value;
      entry.settled = true;
    },
    () => cache.delete(key)
  );
  rememberRead(cache, key, entry);
  return entry.promise;
}

/** The value a finished `cachedRead` stored, else undefined. */
export function settledRead<T>(cache: TranscriptReadCache | null, key: string | null): T | undefined {
  const entry = cache && key ? (cache.get(key) as ReadEntry<T> | undefined) : undefined;
  return entry?.settled ? entry.value : undefined;
}

/**
 * A one-shot read for a row, shared through the view's cache when there is
 * one. `null` key: nothing to read yet. Failures leave the value undefined.
 */
export function useCachedRead<T>(cache: TranscriptReadCache | null, key: string | null, read: () => Promise<T>): T | undefined {
  const [result, setResult] = useState<{ key: string; value: T } | null>(null);
  const value = key === null ? undefined : result?.key === key ? result.value : settledRead<T>(cache, key);
  useEffect(() => {
    if (key === null || value !== undefined) return;
    let live = true;
    (cache ? cachedRead(cache, key, read) : read()).then(
      (next) => {
        if (live) setResult({ key, value: next });
      },
      (error: unknown) => console.warn("Transcript read failed", error)
    );
    return () => {
      live = false;
    };
    // `read` is an inline closure; the key names what it reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cache, key, value]);
  return value;
}
