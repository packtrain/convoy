import { isRecord } from "@/lib/type-guards";
import { readLocalString, writeLocalJson, writeLocalString } from "@/lib/browser/local-storage";

export interface ScannedRef {
  name: string;
  isCurrent: boolean;
  remoteOnly: boolean;
  /** Local commits not on `origin/<name>`; absent from CLIs before 0.235.0. */
  ahead?: number;
  /** The base a new worktree without one starts from. */
  isDefault?: boolean;
  /** A local branch origin also has; a Space lists only these and remote-only ones. */
  onOrigin?: true;
}

export function parseScannedRefs(resultJson: string | undefined): ScannedRef[] {
  if (!resultJson) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(resultJson);
    if (!isRecord(parsed) || !Array.isArray(parsed.refs)) {
      return [];
    }
    return parsed.refs.filter(
      (ref): ref is ScannedRef => isRecord(ref) && typeof ref.name === "string" && typeof ref.isCurrent === "boolean"
    );
  } catch {
    return [];
  }
}

// Last completed scan per profile+path, persisted so a fresh page load
// renders the branch list instantly while a background rescan refreshes it.
const refsInMemory = new Map<string, ScannedRef[]>();

const REFS_CACHE_PREFIX = "convoy.base-ref-refs";

function refsCacheKey(profileId: string, pathId: string): string {
  return `${REFS_CACHE_PREFIX}:${profileId}:${pathId}`;
}

export function loadPersistedRefs(profileId: string, pathId: string): ScannedRef[] | null {
  const key = refsCacheKey(profileId, pathId);
  const current = refsInMemory.get(key);
  if (current) {
    return current;
  }
  const raw = readLocalString(key);
  return raw ? parseScannedRefs(raw) : null;
}

export function persistRefs(profileId: string, pathId: string, refs: ScannedRef[]): void {
  const key = refsCacheKey(profileId, pathId);
  refsInMemory.set(key, refs);
  writeLocalJson(key, { refs });
}

// The last "Start from origin" choice, applied to each new worktree (OS-2992).
const START_FROM_ORIGIN_KEY = "convoy.base-ref-start-from-origin";

export function loadStartFromOrigin(): boolean {
  return readLocalString(START_FROM_ORIGIN_KEY) === "true";
}

export function persistStartFromOrigin(value: boolean): void {
  writeLocalString(START_FROM_ORIGIN_KEY, String(value));
}
