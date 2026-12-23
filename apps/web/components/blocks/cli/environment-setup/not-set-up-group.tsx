"use client";

import { useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ModelSelectorDropdownGroup, ModelSelectorDropdownItem } from "@/components/ai-elements/model-selector-dropdown";
import { CircleAlert, Clock, Info, Loader2 } from "lucide-react";
import { useIsMobile } from "@/hooks/browser/use-mobile";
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

type RowProps = { showId: boolean; environment: OfferedEnvironment; onSetUp: () => void; onDiscard: () => void };

function EnvironmentName({ environment, showId }: Pick<RowProps, "environment" | "showId">) {
  return (
    <>
      <span className="truncate" title={environment.name}>{environment.name}</span>
      {showId && <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{environment._id.slice(-5)}</span>}
    </>
  );
}

function TeamRow({ environment, showId, onSetUp, onDiscard }: RowProps) {
  const [open, setOpen] = useState(false);
  const search = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobile();
  const status = setupStatus(environment);
  const labels = rowLabels(environment);
  const Icon = status?.failed ? CircleAlert : !status ? Info : environment.isOnline ? Loader2 : Clock;
  const run = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <ModelSelectorDropdownItem
          value={`${environment._id} ${environment.name} ${labels.badge} not set up`}
          onSelect={() => {
            search.current = document.activeElement instanceof HTMLInputElement ? document.activeElement : null;
            setOpen(true);
          }}
          aria-haspopup="dialog"
          aria-expanded={open}
          showCheckIcon={false}
        >
          <span className={cn("size-2 shrink-0 rounded-full", environment.isOnline ? "bg-success" : "bg-muted-foreground/40")} />
          <span className="sr-only">{environment.isOnline ? "online" : "offline"}</span>
          <EnvironmentName environment={environment} showId={showId} />
          <Icon aria-hidden className={cn("size-3.5 shrink-0", status?.failed ? "text-destructive" : "text-muted-foreground", status && !status.failed && environment.isOnline && "animate-spin")} />
          <span className="sr-only">{status?.failed ? "Workspace setup failed" : status ? "Setup pending" : "Set up workspace"}</span>
          <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] text-muted-foreground in-data-[selected=true]:bg-background">{labels.badge}</span>
        </ModelSelectorDropdownItem>
      </PopoverAnchor>
      <PopoverContent
        data-team-setup
        aria-label={`Workspace on ${environment.name}`}
        side={isMobile ? "top" : "right"}
        align="start"
        collisionPadding={12}
        className="max-w-[calc(100vw-1.5rem)] gap-3 p-3 [overflow-wrap:anywhere]"
        onEscapeKeyDown={() => search.current?.focus()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        <div className="font-medium">{environment.name}</div>
        {status?.failed ? (
          <div className="space-y-1 text-xs">
            <p className="font-medium text-destructive">Setup failed</p>
            {status.text !== SETUP_FAILED && <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-muted-foreground">{status.text}</p>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">{status?.text ?? (environment.isOnline ? "Set up a private workspace on this machine." : "Setup starts when this machine comes online.")}</p>
        )}
        <div className="flex justify-end gap-2">
          {status && <Button size="sm" variant="outline" onClick={() => run(onDiscard)}>{status.failed ? "Discard" : "Cancel"}</Button>}
          {(!status || status.failed) && <Button size="sm" onClick={() => run(onSetUp)}>{status ? "Retry" : labels.action}</Button>}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function EnvironmentRow(props: RowProps) {
  const { environment, showId, onSetUp, onDiscard } = props;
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
        <span className={cn("size-2 shrink-0 rounded-full", environment.isOnline ? "bg-success" : "bg-muted-foreground/40")} />
        <span className="sr-only">{environment.isOnline ? "online" : "offline"}</span>
        <EnvironmentName environment={environment} showId={showId} />
        <span className="shrink-0 rounded-sm bg-muted px-1 text-[10px] capitalize text-muted-foreground in-data-[selected=true]:bg-background">{labels.badge}</span>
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
export function NotSetUpGroup({ setup, profileNames = [], onSetUp }: { profileNames?: string[]; setup: EnvironmentSetup; onSetUp: (environment: OfferedEnvironment) => void }) {
  if (setup.environments.length === 0) return null;
  const seen = new Set(profileNames);
  const repeated = new Set<string>();
  for (const { name } of setup.environments) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  return (
    <ModelSelectorDropdownGroup className={cn(profileNames.length > 0 && "border-t border-border")}>
      {setup.environments.map((environment) => (
        <EnvironmentRow
          key={environment._id}
          environment={environment}
          showId={repeated.has(environment.name)}
          onSetUp={() => onSetUp(environment)}
          onDiscard={() => setup.discard(environment)}
        />
      ))}
    </ModelSelectorDropdownGroup>
  );
}
