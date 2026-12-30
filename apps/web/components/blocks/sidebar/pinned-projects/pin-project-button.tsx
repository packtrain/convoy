"use client";

import { Pin } from "lucide-react";
import { SheetMenuItem } from "@/components/blocks/mobile/mobile-sheet-menu";
import type { NavProject } from "@/lib/routing/use-current-project";
import { cn } from "@/lib/utils";
import { usePinToggle } from "./use-pinned-projects";

/** Pins or unpins a project from its row in the switcher, which has to be `relative`. Keeps the menu open. */
export function PinProjectButton({ project, organization }: { project: NavProject; organization: { name: string; slug: string } }) {
  const { isPinned, toggle } = usePinToggle(project, organization);
  return (
    <SheetMenuItem
      aria-label={`${isPinned ? "Unpin" : "Pin"} ${project.name}`}
      className={cn(
        "absolute inset-y-0 right-0 w-8 justify-center p-0 focus:bg-transparent focus:[&_svg]:stroke-3 max-md:w-11",
        !isPinned && "text-muted-foreground"
      )}
      disabled={isPinned === undefined}
      onClick={toggle}
      onSelect={(event) => event.preventDefault()}
    >
      <Pin className={cn("size-3", isPinned && "fill-current")} />
    </SheetMenuItem>
  );
}
