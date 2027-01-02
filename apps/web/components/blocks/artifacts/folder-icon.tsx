import type { CSSProperties } from "react";
import { Folder, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A folder's own icon: muted, or in the folder's color, whose lightness is limited so that each one shows on a card in both themes
 * (docs/specs/project-artifacts.md#folder-colors). A stroke, since a focused menu item sets the text color of all it holds.
 */
export function FolderIcon({ color, icon: Icon = Folder, className }: { color: string | undefined; icon?: LucideIcon; className?: string }) {
  return (
    <Icon
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0",
        color
          ? "fill-(--folder-color)/25 stroke-[oklch(from_var(--folder-color)_min(l,var(--folder-max-l,0.63))_c_h)] dark:stroke-[oklch(from_var(--folder-color)_max(l,0.6)_c_h)]"
          : "text-muted-foreground",
        className
      )}
      style={color ? ({ "--folder-color": color } as CSSProperties) : undefined}
    />
  );
}
