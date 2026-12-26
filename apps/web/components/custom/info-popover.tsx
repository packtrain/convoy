import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/** An (i) button whose popover holds detail kept off the page. */
export function InfoPopover({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label} className="size-5 shrink-0 text-muted-foreground">
          <Info className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label={label} side="top" align="end" collisionPadding={16} className="w-72 text-sm text-muted-foreground [overflow-wrap:anywhere]">
        <p>{children}</p>
      </PopoverContent>
    </Popover>
  );
}
