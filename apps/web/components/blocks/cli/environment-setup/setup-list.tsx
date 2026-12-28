"use client";

import { useRef, useState } from "react";
import { CircleAlert, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { EnvironmentDot } from "@/components/blocks/cli/environment-load";
import { rowLabels, setupStatus, type EnvironmentSetup } from "./use-environment-setup";

/** The no-profiles state's first step: one row per environment with Set up, or that setup's state. */
export function SetupList({ setup }: { setup: EnvironmentSetup }) {
  const listRef = useRef<HTMLUListElement>(null);
  return (
    <ul ref={listRef} aria-label="Environments" tabIndex={-1} className="divide-y divide-border rounded-lg border border-border outline-none focus-visible:ring-1 focus-visible:ring-ring">
      {setup.environments.map((environment) => {
        const status = setupStatus(environment);
        const labels = rowLabels(environment);
        const pending = status !== null && !status.failed;
        const discard = () => setup.discard(environment);
        // After the popup closes, focus the row's first action; the list if the row is gone or now pending,
        // so a second Enter doesn't cancel the request just sent.
        const start = () => setup.startSetup(environment, () =>
          listRef.current?.querySelector<HTMLElement>(`[data-environment="${environment._id}"]:not([data-pending]) button[data-primary]`) ?? listRef.current);
        return (
          <li key={environment._id} data-environment={environment._id} data-pending={pending || undefined} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-center gap-2">
                <EnvironmentDot isOnline={environment.isOnline} level={environment.loadLevel} />
                <span className="truncate text-sm font-medium text-foreground">{environment.name}</span>
                {labels.badge && <span className="rounded-sm bg-muted px-1 text-[10px] text-muted-foreground">{labels.badge}</span>}
              </span>
              <span className={cn("mt-0.5 flex min-w-0 items-start gap-1 text-xs", status?.failed ? "text-destructive" : "text-muted-foreground")}>
                {pending && environment.isOnline && <Loader2 className="mt-0.5 size-3 shrink-0 animate-spin" aria-hidden />}
                {/* A failure stays one line; the full error sits behind the alert icon. */}
                <span className="min-w-0 truncate">{status?.failed ? "Setup failed" : status?.text ?? (environment.isOnline ? "Online" : "Offline")}</span>
              </span>
            </span>
            {status?.failed && <FailureIcon name={environment.name} error={status.text} />}
            {/* One first-action button across states, so focus survives Set up → Cancel → Set up. */}
            <Button
              data-primary
              size="sm"
              variant={pending ? "ghost" : "secondary"}
              className="shrink-0 cursor-pointer"
              aria-label={pending ? `Cancel setup on ${environment.name}` : status ? `Retry setup on ${environment.name}` : `${labels.action} ${environment.name} here`}
              onClick={pending ? discard : start}
            >
              {pending ? "Cancel" : status ? "Retry" : labels.action}
            </Button>
            {status?.failed && (
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0 cursor-pointer"
                aria-label={`Discard setup on ${environment.name}`}
                onClick={(event) => {
                  // Discard is about to go; focus the first button, which becomes Set up.
                  event.currentTarget.parentElement?.querySelector<HTMLElement>("button[data-primary]")?.focus();
                  discard();
                }}
              >
                Discard
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The failed row's full error: on hover and focus, and on tap, since touch has neither. */
function FailureIcon({ name, error }: { name: string; error: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <Button size="icon-sm" variant="ghost" className="shrink-0 cursor-pointer text-destructive hover:text-destructive" aria-label={`Why setup failed on ${name}`}
          // Radix closes on click.
          onClick={(event) => { event.preventDefault(); setOpen(true); }}>
          <CircleAlert aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{error}</TooltipContent>
    </Tooltip>
  );
}
