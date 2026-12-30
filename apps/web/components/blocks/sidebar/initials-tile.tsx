import { cn } from "@/lib/utils";

/** The colored square that stands for a project or an organization. */
export function InitialsTile({ color, initials, className }: { color: string | null | undefined; initials: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-[5px] font-semibold leading-none",
        initials.length === 1 ? "text-[10px]" : "text-[9px]",
        color ? "text-white!" : "bg-icon-muted text-foreground",
        className
      )}
      style={color ? { backgroundColor: color } : undefined}
    >
      <span className="[text-box:trim-both_cap_alphabetic]">{initials}</span>
    </span>
  );
}
