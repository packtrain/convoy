"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import { LEVEL_LABELS, LoadDetails } from "./load-details";
import { useLoad } from "./use-load";

type Props = {
  environmentId: Id<"environments">;
  /** The project that gives a member access to a team environment. */
  projectId?: Id<"projects">;
};

/** A settings row's "Busy · 3 running" button and its popover, which reads again each time it opens. On a phone it takes its own line. */
function LoadButton({ environmentId, projectId, name, level }: Props & { name: string; level?: EnvironmentLoadLevel }) {
  const [reads, setReads] = useState(0);
  const load = useLoad(environmentId, projectId, reads);
  const running = load && load !== "failed" ? `${load.running} running` : null;
  const state = level && level !== "calm" ? LEVEL_LABELS[level] : null;
  return (
    <Popover onOpenChange={(open) => { if (open) setReads((count) => count + 1); }}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="shrink-0 cursor-pointer text-muted-foreground max-sm:order-last max-sm:basis-full max-sm:justify-start max-sm:px-0" aria-label={`Load of ${name}: ${[state, running].filter(Boolean).join(", ") || "details"}`}>
          {load === undefined ? <Skeleton className="h-4 w-16" /> : [state, running].filter(Boolean).join(" · ") || "Load"}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-16px)] overflow-y-auto p-3" aria-label={`Load of ${name}`}>
        <LoadDetails load={load} />
      </PopoverContent>
    </Popover>
  );
}

/** The same numbers inside a card that is already open. */
function LoadSection({ environmentId, projectId }: Props) {
  return <LoadDetails load={useLoad(environmentId, projectId)} />;
}

/** An online environment's load: a button with a popover, or a section of an open card. Spec: docs/specs/cli-environment-load.md#load-popover */
export const EnvironmentLoad = { Button: LoadButton, Section: LoadSection };
