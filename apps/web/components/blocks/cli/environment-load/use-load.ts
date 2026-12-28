import { useEffect, useState } from "react";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import { loadLabel } from "./load-details";

export type Load = FunctionReturnType<typeof api.cli.environmentLoad.get>;

/** One environment's load, read once per `read`, never subscribed; the last answer stays while the next is on its way. */
export function useLoad(environmentId: Id<"environments">, projectId: Id<"projects"> | undefined, read = 0): Load | "failed" | undefined {
  const convex = useConvex();
  const [load, setLoad] = useState<Load | "failed">();
  useEffect(() => {
    let current = true;
    convex.query(api.cli.environmentLoad.get, { environmentId, projectId }).then(
      (value) => { if (current) setLoad(value); },
      () => { if (current) setLoad("failed"); },
    );
    return () => { current = false; };
  }, [convex, environmentId, projectId, read]);
  return load;
}

export type RunningLabel = (environmentId: Id<"environments"> | undefined, environment: { isOnline?: boolean; loadLevel?: EnvironmentLoadLevel } | undefined) => string | null;

/** An online environment's `loadLabel`, its count read once each time the menu opens. */
export function useRunningThreads(projectId: Id<"projects"> | undefined, open: boolean): RunningLabel {
  const convex = useConvex();
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    if (!open || !projectId) return;
    let current = true;
    convex.query(api.cli.environmentLoad.listByProject, { projectId }).then(
      (environments) => { if (current) setCounts(new Map(environments.map(({ _id, running }) => [_id, running]))); },
      () => { if (current) setCounts(new Map()); },
    );
    return () => { current = false; };
  }, [convex, projectId, open]);
  return (environmentId, environment) => (environmentId && environment?.isOnline ? loadLabel(environment.loadLevel, counts.get(environmentId)) : null);
}
