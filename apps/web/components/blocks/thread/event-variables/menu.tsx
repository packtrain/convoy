"use client";

import { Braces } from "lucide-react";
import { PromptInputButton } from "@/components/ai-elements/prompt-input";
import type { EventVariable } from "@/convex/lib/contracts/eventVariables";
import { visibleName } from "@/lib/integrations/naming";
import { cn } from "@/lib/utils";
import { useEventVariables } from "./context";

/** The `{{` menu's rows: what every event can have, then the service's own fields under its name. */
export function EventVariableRows({
  items,
  activeIndex,
  activeItemRef,
  onSelect,
}: {
  items: readonly EventVariable[];
  activeIndex: number;
  activeItemRef: (node: HTMLButtonElement | null) => void;
  onSelect: (item: EventVariable) => void;
}) {
  const service = useEventVariables()?.source?.service;
  return (
    <div className="flex flex-col gap-px" data-event-variable-menu>
      {items.map((item, index) => [
        item.own && !items[index - 1]?.own ? (
          <div key="own" className="px-3 pb-0.5 pt-1 text-xs font-medium text-muted-foreground">
            From {visibleName(service ?? "")}
          </div>
        ) : null,
        <button
          key={item.name}
          type="button"
          ref={index === activeIndex ? activeItemRef : undefined}
          className={cn(
            "h-8 cursor-pointer truncate rounded-lg px-3 text-left text-sm font-medium text-foreground transition-colors",
            index === activeIndex ? "bg-accent" : "hover:bg-muted/60"
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(item)}
        >
          {visibleName(item.label)}
        </button>,
      ])}
    </div>
  );
}

/** Types `{{` for people who don't know it. Shown only where variables work. */
export function InsertVariableButton({ onInsert, size }: { onInsert: () => void; size?: "icon-xs" }) {
  if (useEventVariables() === null) return null;
  return (
    // The editor keeps its focus and its cursor.
    <PromptInputButton size={size} aria-label="Insert event field" title="Insert event field" className="text-muted-foreground" onMouseDown={(event) => event.preventDefault()} onClick={onInsert}>
      <Braces className="size-4" />
    </PromptInputButton>
  );
}
