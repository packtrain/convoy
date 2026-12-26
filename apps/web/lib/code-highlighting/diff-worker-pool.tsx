"use client";

import { useEffect, useState, type ReactNode } from "react";
import { WorkerPoolContext } from "@pierre/diffs/react";
import { getOrCreateWorkerPoolSingleton, type WorkerPoolManager } from "@pierre/diffs/worker";
import { useCodeTheme } from "@/lib/threads/hooks/use-diff-theme";

/**
 * Highlights the diffs and files below it in a worker (OS-3192). The pool
 * starts once the page is idle; a diff opened before that highlights without it.
 * Spec: docs/specs/code-highlighting.md
 */
export function DiffWorkerPool({ children }: { children: ReactNode }) {
  const { diff: theme } = useCodeTheme();
  const [pool, setPool] = useState<WorkerPoolManager>();

  useEffect(() => {
    if (typeof Worker === "undefined") {
      return;
    }
    // The pool's theme overrides each diff's own, so it follows the preset.
    const start = () => {
      const next = getOrCreateWorkerPoolSingleton({
        poolOptions: {
          poolSize: 1,
          workerFactory: () => new Worker(new URL("@pierre/diffs/worker/worker.js", import.meta.url), { type: "module" }),
        },
        highlighterOptions: { theme },
      });
      // Resolves once the worker answers; until then, or if it never loads, diffs highlight without it.
      next.setRenderOptions({ theme }).then(() => setPool(next), () => undefined);
    };
    // Safari has no requestIdleCallback.
    if (typeof requestIdleCallback === "undefined") {
      const timer = setTimeout(start, 500);
      return () => clearTimeout(timer);
    }
    const idle = requestIdleCallback(start);
    return () => cancelIdleCallback(idle);
  }, [theme]);

  return <WorkerPoolContext.Provider value={pool}>{children}</WorkerPoolContext.Provider>;
}
