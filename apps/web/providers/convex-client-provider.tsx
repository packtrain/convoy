"use client";

import { ConvexReactClient } from "convex/react";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";
import { BackendVersionGate } from "@/components/blocks/backend-version-gate";
import { api } from "@/convex/_generated/api";
import { AuthProvider } from "@/lib/auth/hooks";

const backgroundMutations = new Set(
  [api.tasks.sync, api.artifacts.artifactSync].flatMap((sync) => [
    getFunctionName(sync.open),
    getFunctionName(sync.heartbeat),
    getFunctionName(sync.disconnect),
  ])
);

function guardPendingRequest<Result>(request: Promise<Result>) {
  if (typeof window === "undefined") return request;
  const warn = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    event.returnValue = true;
  };
  window.addEventListener("beforeunload", warn);
  return request.finally(() => window.removeEventListener("beforeunload", warn));
}

class AppConvexClient extends ConvexReactClient {
  override mutation: ConvexReactClient["mutation"] = (reference, ...args) => {
    const request = super.mutation(reference, ...args);
    return backgroundMutations.has(getFunctionName(reference)) ? request : guardPendingRequest(request);
  };

  override action: ConvexReactClient["action"] = (reference, ...args) =>
    guardPendingRequest(super.action(reference, ...args));
}

const convex = new AppConvexClient(process.env.NEXT_PUBLIC_CONVEX_URL!, { unsavedChangesWarning: false });

/** The Convex client, authenticated by the build's auth adapter (docs/specs/auth-adapters.md). No page renders until the backend version check passes. */
export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <AuthProvider client={convex}>
      <BackendVersionGate>{children}</BackendVersionGate>
    </AuthProvider>
  );
}
