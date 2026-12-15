"use client";

import { useEffect } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { getFunctionName, type FunctionReference } from "convex/server";

/** A doc table's presence functions, from `defineSyncApi` (convex/lib/collaboration/sync.ts). */
export type DocPresenceApi = {
  heartbeat: FunctionReference<"mutation", "public", { id: string; sessionId: string }, { sessionToken: string }>;
  disconnect: FunctionReference<"mutation", "public", { sessionToken: string }, null>;
  listPresence: FunctionReference<"query", "public", { id: string }, Array<{ userId: string; name: string; image?: string }>>;
};

/**
 * Keeps this tab listed in the doc while it is visible, and returns everyone listed.
 * Our own hook, not the component's: see docs/specs/collaborative-documents.md#avatars.
 */
export function useDocPresence(api: DocPresenceApi, docId: string, intervalMs: number) {
  const convex = useConvex();
  const heartbeat = useMutation(api.heartbeat);
  const disconnect = useMutation(api.disconnect);
  const disconnectPath = getFunctionName(api.disconnect);

  useEffect(() => {
    let mounted = true;
    // Each visible stretch is a period with its own session, so a reply from an older one can't revive a
    // session its hide ended, and a StrictMode re-run never shares one with the run it replaced.
    let period = 0;
    let sessionId = "";
    let token: string | null = null;
    let inFlight = -1;
    let timer: ReturnType<typeof setInterval> | undefined;
    // Disconnects not yet confirmed, for the unload beacon to repeat (disconnect is idempotent).
    const leaving = new Set<string>();

    const end = (sessionToken: string) => {
      leaving.add(sessionToken);
      void disconnect({ sessionToken })
        .then(() => leaving.delete(sessionToken))
        .catch(() => undefined);
    };
    const beat = async () => {
      if (inFlight === period || document.hidden) return;
      const mine = (inFlight = period);
      try {
        const { sessionToken } = await heartbeat({ id: docId, sessionId });
        // The tab hid or unmounted while this was out: nobody keeps this session alive.
        if (mine === period && mounted && !document.hidden) token = sessionToken;
        else end(sessionToken);
      } catch {
        // The next tick tries again.
      } finally {
        if (inFlight === mine) inFlight = -1;
      }
    };
    const start = () => {
      period++;
      sessionId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
      void beat();
      timer ??= setInterval(() => void beat(), intervalMs);
    };
    const stop = () => {
      period++;
      clearInterval(timer);
      timer = undefined;
      if (token) end(token);
      token = null;
    };
    const onVisibility = () => (document.hidden ? stop() : start());
    // A closing tab can't wait for a mutation; a beacon to the HTTP API still goes out.
    const onPageHide = () => {
      for (const sessionToken of new Set([...(token ? [token] : []), ...leaving])) {
        const body = JSON.stringify({ path: disconnectPath, args: { sessionToken } });
        navigator.sendBeacon(`${convex.url}/api/mutation`, new Blob([body], { type: "application/json" }));
      }
    };

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      stop();
    };
  }, [convex, disconnect, disconnectPath, docId, heartbeat, intervalMs]);

  return useQuery(api.listPresence, { id: docId });
}
