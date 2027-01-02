import type { CSSProperties } from "react";
import { Folder } from "lucide-react";
import { cn } from "@/lib/utils";

/** A folder's own icon: muted, or in the folder's color, whose lightness is limited so that each one shows on a card in both themes (docs/specs/project-artifacts.md#folder-colors). */
export function FolderIcon({ color, className }: { color: string | undefined; className?: string }) {
  return (
    <Folder
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0",
        color
          ? "fill-(--folder-color)/25 text-[oklch(from_var(--folder-color)_min(l,var(--folder-max-l,0.63))_c_h)] dark:text-[oklch(from_var(--folder-color)_max(l,0.6)_c_h)]"
          : "text-muted-foreground",
        className
      )}
      style={color ? ({ "--folder-color": color } as CSSProperties) : undefined}
    />
  );
}
