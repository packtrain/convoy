"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useAppAuth } from "@/lib/auth/hooks";
import { readLocalJson, readLocalString, userStorageKey, writeLocalJson } from "./local-storage";

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** The signed-in user's stored value, to be narrowed by the caller. Undefined on the server. */
export function useUserStorage(name: string): unknown {
  const { userId } = useAppAuth();
  const key = userId ? userStorageKey(userId, name) : null;
  const raw = useSyncExternalStore(subscribe, () => (key ? readLocalString(key) : null), () => null);
  return useMemo(() => (key && raw !== null ? readLocalJson(key) : undefined), [key, raw]);
}

export function writeUserStorage(userId: string, name: string, value: unknown): void {
  writeLocalJson(userStorageKey(userId, name), value);
  listeners.forEach((listener) => listener());
}
