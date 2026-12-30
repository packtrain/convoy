import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

type SplitButtonProps = {
  children: ReactNode;
  destructive: boolean;
  disabled: boolean;
  onClick: () => void;
  /** What the chevron opens, for a screen reader. */
  more: string;
  choices: { label: string; onSelect: () => void }[];
};

/** A card's main decision, with the other ones behind a chevron. What disables it also closes its menu (docs/specs/connectors.md#where-they-decide). */
export function SplitButton({ children, destructive, disabled, onClick, more, choices }: SplitButtonProps) {
  const [open, setOpen] = useState(false);
  // For good: it must not open again by itself once the card can be answered.
  if (open && disabled) setOpen(false);
  const variant = destructive ? "destructive" : "default";
  return (
    <ButtonGroup>
      <Button size="sm" variant={variant} disabled={disabled} onClick={onClick}>{children}</Button>
      {choices.length > 0 && (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant={variant} disabled={disabled} aria-label={more}><ChevronDown /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-max">
            {/* Disabled too, because a menu that closes is still there while it fades. */}
            {choices.map(({ label, onSelect }) => <DropdownMenuItem key={label} disabled={disabled} onSelect={onSelect}>{label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </ButtonGroup>
  );
}
