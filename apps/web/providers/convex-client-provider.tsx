"use client";

import { ConvexReactClient } from "convex/react";
import type { ReactNode } from "react";
import { BackendVersionGate } from "@/components/blocks/backend-version-gate";
import { AuthProvider } from "@/lib/auth/hooks";

const convex = new ConvexReactClient(process.env.NEXT_PUBLIC_CONVEX_URL!);

/** The Convex client, authenticated by the build's auth adapter (docs/specs/auth-adapters.md). No page renders until the backend version check passes. */
export function ConvexClientProvider({ children }: { children: ReactNode }) {
  return (
    <AuthProvider client={convex}>
      <BackendVersionGate>{children}</BackendVersionGate>
    </AuthProvider>
  );
}
