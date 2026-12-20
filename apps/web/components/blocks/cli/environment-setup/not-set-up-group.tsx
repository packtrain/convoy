"use client";

import { useRef, type ReactNode, type SyntheticEvent } from "react";
import { ModelSelectorDropdownGroup, ModelSelectorDropdownItem } from "@/components/ai-elements/model-selector-dropdown";
import { CircleAlert, Clock, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { rowLabels, setupStatus, type EnvironmentSetup, type OfferedEnvironment } from "./use-environment-setup";

// `setupStatus`'s text for a failure with no report, as the service stores a blank one.
const SETUP_FAILED = "Setup failed";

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

function EnvironmentRow({ environment, onSetUp, onDiscard }: { environment: OfferedEnvironment; onSetUp: () => void; onDiscard: () => void }) {
  const status = setupStatus(environment);
  const labels = rowLabels(environment);
  const discard = onDiscard;
  const pending = status !== null && !status.failed;
  // A click on a pending row's name must not cancel it; the Cancel button is the pointer's way.
  const pointer = useRef(false);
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
      {/* A user row is one line, its state an icon with the text on hover. A team row has no popup, so its state and
          error go on a second line, which leaves the name its room beside Retry. */}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className={cn("size-2 shrink-0 rounded-full", environment.isOnline ? "bg-success" : "bg-muted-foreground/40")} />
          <span className="sr-only">{environment.isOnline ? "online" : "offline"}</span>
          <span className="truncate">{environment.name}</span>
          <span className="shrink-0 rounded-sm bg-muted px-1 py-0 text-[10px] capitalize text-muted-foreground in-data-[selected=true]:bg-background">{labels.badge}</span>
        </span>
        {status && environment.scope === "team" && (
          <span title={status.text} className={cn("line-clamp-2 pl-3.5 text-xs break-words", status.failed ? "text-destructive" : "text-muted-foreground")}>
            {status.failed && status.text !== SETUP_FAILED ? `${SETUP_FAILED}: ${status.text}` : status.text}
          </span>
        )}
      </span>
      <span className="ml-2 flex shrink-0 items-center gap-1.5">
        {/* A team row's second line already says it, so its name keeps the icon's room too. */}
        {status && environment.scope !== "team" && <StatusIcon status={status} online={environment.isOnline} />}
        {/* The row is the action; this shows it. A failed row opens the popup with the error, Retry and Discard;
            a team environment has no popup, so its failed row carries both. */}
        {!status && <span className={cn("inline-flex h-6 items-center rounded-sm px-2 text-xs", CHIP)}>{labels.action}</span>}
        {status?.failed && environment.scope === "team" && (
          <>
            <span className={cn("inline-flex h-6 items-center rounded-sm px-2 text-xs", CHIP)}>Retry</span>
            <RowAction label={`Discard setup on ${environment.name}`} onClick={discard}>Discard</RowAction>
          </>
        )}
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
export function NotSetUpGroup({ setup, onSetUp }: { setup: EnvironmentSetup; onSetUp: (environment: OfferedEnvironment) => void }) {
  if (setup.environments.length === 0) return null;
  return (
    <ModelSelectorDropdownGroup>
      {setup.environments.map((environment) => (
        <EnvironmentRow key={environment._id} environment={environment} onSetUp={() => onSetUp(environment)} onDiscard={() => setup.discard(environment)} />
      ))}
    </ModelSelectorDropdownGroup>
  );
}
