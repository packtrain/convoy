"use client";

import { useId } from "react";
import { CircleAlert, Clock, Loader2 } from "lucide-react";
import { ModelSelectorDropdownItem } from "@/components/ai-elements/model-selector-dropdown";
import { EnvironmentDot } from "@/components/blocks/cli/environment-load";
import { setupStatus, type OfferedEnvironment } from "./use-environment-setup";

/** A machine not set up in this project, as a row of the working-directory menu. Picking it starts the setup, or opens its state. */
export function SetupRow({ environment, name, detail, load, onSelect }: {
  environment: OfferedEnvironment;
  name: string;
  /** Tells it from another machine of the same name. */
  detail?: string;
  load: string | null;
  onSelect: () => void;
}) {
  const loadId = useId();
  const status = setupStatus(environment);
  const Pending = environment.isOnline ? Loader2 : Clock;
  return (
    <ModelSelectorDropdownItem value={environment._id} onSelect={onSelect} aria-haspopup={status ? "dialog" : undefined} aria-describedby={load ? loadId : undefined} showCheckIcon={false}>
      <EnvironmentDot isOnline={environment.isOnline} level={environment.loadLevel} />
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate" title={name}>{name}</span>
        {detail && <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{detail}</span>}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 text-xs">
        {environment.isOnline && environment.loadLevel === "overloaded" && <span className="text-destructive">Overloaded</span>}
        {!status ? <span className="font-medium">Set up</span>
          : status.failed ? <span className="flex items-center gap-1.5 text-destructive"><CircleAlert aria-hidden className="size-3.5" />Setup failed</span>
          : <span className="flex items-center gap-1.5 text-muted-foreground"><Pending aria-hidden className={environment.isOnline ? "size-3.5 animate-spin" : "size-3.5"} />{environment.isOnline ? "Setting up…" : "Waiting"}</span>}
      </span>
      {load && <span hidden id={loadId}>{load}</span>}
    </ModelSelectorDropdownItem>
  );
}
