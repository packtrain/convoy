import type { CSSProperties, ReactNode } from "react";
import { CircleX } from "lucide-react";
import { cn } from "@/lib/utils";

// The palette comes straight from the `--danger-callout*` vars rather than
// Tailwind color utilities: a bespoke `@theme` namespace never reached the
// browser in dev, so the surface silently rendered grey.
const SURFACE_STYLE = {
  backgroundColor: "color-mix(in oklab, var(--danger-callout) 15%, transparent)",
  borderColor: "color-mix(in oklab, var(--danger-callout-accent) 25%, transparent)",
} satisfies CSSProperties;

const ICON_STYLE = { color: "var(--danger-callout-accent)" } satisfies CSSProperties;
const TITLE_STYLE = { color: "var(--danger-callout-copy)" } satisfies CSSProperties;
const DETAIL_STYLE = {
  color: "color-mix(in oklab, var(--danger-callout-copy) 80%, transparent)",
} satisfies CSSProperties;

/**
 * Red callout for an error the user can act on — stale app version, failed run.
 * Actions sit below the text, at the left; give the primary one `DANGER_CALLOUT_ACTION_CLASS`.
 */
export function DangerCallout({
  title,
  description,
  actions,
  details,
  inlineActions = false,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** Below the description, e.g. a collapsed log. */
  details?: ReactNode;
  /** Actions on the right once the callout is wide enough, for a banner that floats over the page and must stay short. */
  inlineActions?: boolean;
  className?: string;
}) {
  return (
    <div role="alert" style={SURFACE_STYLE} className={cn("@container rounded-lg border p-4", className)}>
      {/* A container query, not a viewport one: a thread pane can be narrow on a wide screen. */}
      <div className={cn("flex flex-col gap-3", inlineActions && "@lg:flex-row @lg:items-center @lg:justify-between")}>
        <div className="flex min-w-0 gap-3">
          <CircleX aria-hidden="true" className="size-5 shrink-0" style={ICON_STYLE} />
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-medium" style={TITLE_STYLE}>
              {title}
            </h3>
            {description ? (
              <div className="mt-1 text-sm break-words whitespace-pre-wrap" style={DETAIL_STYLE}>
                {description}
              </div>
            ) : null}
            {details ? (
              <div className="mt-3 text-sm" style={DETAIL_STYLE}>
                {details}
              </div>
            ) : null}
          </div>
        </div>
        {/* Stacked, the actions line up with the text and wrap inside the card. */}
        {actions ? <div className={cn("flex shrink-0 flex-wrap items-center gap-2 pl-8", inlineActions && "@lg:flex-nowrap @lg:pl-0")}>{actions}</div> : null}
      </div>
    </div>
  );
}

export const DANGER_CALLOUT_ACTION_CLASS = "danger-callout-action shrink-0";
