"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import type { EnvironmentLoadLevel } from "@/convex/lib/contracts/validators";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { loadLabel, LoadDetails } from "./load-details";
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
  const label = loadLabel(level, load && load !== "failed" ? load.running : undefined);
  return (
    <Popover onOpenChange={(open) => { if (open) setReads((count) => count + 1); }}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="shrink-0 cursor-pointer text-muted-foreground max-sm:order-last max-sm:-mx-2 max-sm:h-auto max-sm:min-h-8 max-sm:shrink max-sm:basis-full max-sm:justify-start max-sm:px-2 max-sm:text-left max-sm:whitespace-normal" aria-label={`Load of ${name}: ${label?.replace(" · ", ", ") ?? "details"}`}>
          {load === undefined ? <Skeleton className="h-4 w-16" /> : <span className={cn("min-w-0", level === "busy" && "text-warning", level === "overloaded" && "text-destructive")}>{label ?? "Load"}</span>}
          <ChevronDown aria-hidden className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="max-h-(--radix-popover-content-available-height) w-96 max-w-[calc(100vw-16px)] overflow-y-auto p-3" aria-label={`Load of ${name}`}>
        <LoadDetails load={load} />
      </PopoverContent>
    </Popover>
  );
}

/** The same numbers inside a card that is already open. */
function LoadSection({ environmentId, projectId }: Props) {
  return <LoadDetails load={useLoad(environmentId, projectId)} />;
}

/** A profile card's Load section while its machine is up, even when the profile's worker is down. */
function loadSection(
  { environmentId, environment }: { environmentId?: Id<"environments">; environment?: { isOnline?: boolean } },
  projectId: Id<"projects"> | undefined,
) {
  return environmentId && environment?.isOnline ? <LoadSection environmentId={environmentId} projectId={projectId} /> : undefined;
}

/** An online environment's load: a button with a popover, or a section of an open card. Spec: docs/specs/cli-environment-load.md#load-popover */
export const EnvironmentLoad = { Button: LoadButton, section: loadSection };
