"use client";

import { useRef, type ReactNode, type SyntheticEvent } from "react";
import { ModelSelectorDropdownGroup, ModelSelectorDropdownItem } from "@/components/ai-elements/model-selector-dropdown";
import { CircleAlert, Clock, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { EnvironmentDot, type RunningLabel } from "@/components/blocks/cli/environment-load";
import { rowLabels, setupStatus, type EnvironmentSetup, type OfferedEnvironment } from "./use-environment-setup";

// The row's first action; on the highlighted row it keeps its shape against the highlight.
const CHIP = "bg-secondary text-secondary-foreground in-data-[selected=true]:bg-background";

/** A small action inside a menu row; it must not select the row. */
function RowAction({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  const run = (event: SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  };
  return (
    <button
      type="button"
      aria-label={label}
      className="inline-flex h-6 cursor-pointer items-center rounded-sm px-2 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      onMouseDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
      onClick={run}
      // cmdk takes Enter for the highlighted row; the action keeps it, as the profile options button does.
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter" || event.key === " ") run(event);
      }}
    >
      {children}
    </button>
  );
}

type RowProps = { environment: OfferedEnvironment; running: string | null; onSetUp: () => void; onDiscard: () => void };

function TeamRow({ environment, running, onSetUp }: RowProps) {
  const status = setupStatus(environment);
  const labels = rowLabels(environment);
  const Icon = status?.failed ? CircleAlert : environment.isOnline ? Loader2 : Clock;
  return (
    <ModelSelectorDropdownItem
      value={`${environment._id} ${environment.name} ${labels.badge} not set up`}
      onSelect={onSetUp}
      aria-haspopup={status ? "dialog" : undefined}
      showCheckIcon={false}
    >
      <EnvironmentDot isOnline={environment.isOnline} level={environment.loadLevel} />
      <span className="truncate">{environment.name}</span>
      {status && <Icon aria-hidden className={cn("size-3.5 shrink-0", status.failed ? "text-destructive" : "text-muted-foreground", !status.failed && environment.isOnline && "animate-spin")} />}
      <span className="sr-only">{status?.failed ? "Workspace setup failed" : status ? "Setup pending" : "Set up workspace"}</span>
      <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground in-data-[selected=true]:bg-background">{labels.badge}</span>
      {running && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{running}</span>}
    </ModelSelectorDropdownItem>
  );
}

function EnvironmentRow(props: RowProps) {
  const { environment, running, onSetUp, onDiscard } = props;
  const pointer = useRef(false);
  if (environment.scope === "team") return <TeamRow {...props} />;
  const status = setupStatus(environment);
  const labels = rowLabels(environment);
  const discard = onDiscard;
  const pending = status !== null && !status.failed;
  // A click on a pending row's name must not cancel it; the Cancel button is the pointer's way.
  return (
    <ModelSelectorDropdownItem
      value={`${environment._id} ${environment.name} ${labels.badge} not set up`}
      onPointerDown={() => { pointer.current = true; }}
      onPointerLeave={() => { pointer.current = false; }}
      // Enter runs the row's action: Set up, the Retry popup, or Cancel.
      onSelect={() => {
        const byPointer = pointer.current;
        pointer.current = false;
        if (!pending) onSetUp();
        else if (!byPointer) discard();
      }}
      // Never checked, so no check-icon slot: the action sits at the right edge.
      showCheckIcon={false}
      className={cn(pending && "cursor-default")}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <EnvironmentDot isOnline={environment.isOnline} level={environment.loadLevel} />
        <span className="truncate">{environment.name}</span>
        <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] capitalize text-muted-foreground in-data-[selected=true]:bg-background">{labels.badge}</span>
        {running && <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">{running}</span>}
      </span>
      <span className="ml-2 flex shrink-0 items-center gap-1.5">
        {status && <StatusIcon status={status} online={environment.isOnline} />}
        {!status && <span className={cn("inline-flex h-6 items-center rounded-sm px-2 text-xs", CHIP)}>{labels.action}</span>}
        {pending && <RowAction label={`Cancel setup on ${environment.name}`} onClick={discard}>Cancel</RowAction>}
      </span>
    </ModelSelectorDropdownItem>
  );
}

function StatusIcon({ status, online }: { status: { text: string; failed: boolean }; online: boolean }) {
  const Icon = status.failed ? CircleAlert : online ? Loader2 : Clock;
  return (
    <span title={status.text} className={cn("flex", status.failed ? "text-destructive" : "text-muted-foreground")}>
      <Icon className={cn("size-3.5", !status.failed && online && "animate-spin")} aria-hidden />
      <span className="sr-only">{status.text}</span>
    </span>
  );
}

/** The dropdown's group of environments not set up in this project, below the profile groups. It has no heading. */
export function NotSetUpGroup({ setup, running, onSetUp }: { setup: EnvironmentSetup; running: RunningLabel; onSetUp: (environment: OfferedEnvironment) => void }) {
  if (setup.environments.length === 0) return null;
  return (
    <ModelSelectorDropdownGroup>
      {setup.environments.map((environment) => (
        <EnvironmentRow key={environment._id} environment={environment} running={running(environment._id)} onSetUp={() => onSetUp(environment)} onDiscard={() => setup.discard(environment)} />
      ))}
    </ModelSelectorDropdownGroup>
  );
}
