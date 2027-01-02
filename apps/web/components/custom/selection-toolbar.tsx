"use client";

import type { ReactNode } from "react";
import { X } from "lucide-react";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** The floating bar of a multi-selection: its count, what it can do, and clear. */
export function SelectionToolbar({ label, onClear, className, children }: { label: string; onClear: () => void; className?: string; children?: ReactNode }) {
  return (
    <TooltipProvider delayDuration={300}>
      <div
        role="toolbar"
        aria-label="Selection"
        // Toasts rise above it (globals.css).
        data-slot="selection-toolbar"
        className={cn(
          "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 flex items-center gap-1 bg-background border border-border rounded-full px-4 py-2 shadow-lg",
          className
        )}
      >
        <span role="status" className="text-sm font-medium text-foreground pr-2 whitespace-nowrap">{label}</span>
        <div className="w-px h-5 bg-border mx-1" />
        {children}
        <TooltipExt content="Clear selection">
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0 hover:bg-muted rounded-full" onClick={onClear} aria-label="Clear selection">
            <X className="h-4 w-4 text-muted-foreground" />
          </Button>
        </TooltipExt>
      </div>
    </TooltipProvider>
  );
}
