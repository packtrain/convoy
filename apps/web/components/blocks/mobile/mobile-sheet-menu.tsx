"use client";

import { createContext, useContext, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { CheckIcon, ChevronLeft, ChevronRight } from "lucide-react";
import { Slot } from "radix-ui";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { cn } from "@/lib/utils";

/*
 * Menus, popovers, and selects that are Radix overlays on desktop and bottom
 * sheets on mobile, where submenus open as pages with a Back row (OS-2952).
 */

interface SheetMenuPage {
  key: string;
  title: string;
}

/** Set inside the sheet: `depth` is this level, `path` the open pages. */
const SheetMenuContext = createContext<{
  depth: number;
  path: SheetMenuPage[];
  open: (page: SheetMenuPage) => void;
} | null>(null);

/** Rows show only on the sheet's current page. */
function useSheetLevel() {
  const sheet = useContext(SheetMenuContext);
  return sheet ? { sheet, visible: sheet.depth === sheet.path.length } : null;
}

const SHEET_ROW_CLASS =
  "flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm active:bg-muted disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

interface SheetMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The trigger button; on mobile it opens the sheet. */
  trigger: ReactElement;
  /** Accessible name and description of the sheet. */
  title: string;
  description: string;
  /** Hosts that pass raw Radix items keep the dropdown on mobile. */
  dropdownOnly?: boolean;
  /** Desktop dropdown alignment to the trigger. */
  align?: "start" | "end";
  contentRef?: Ref<HTMLDivElement>;
  contentClassName?: string;
  onCloseAutoFocus?: (event: Event) => void;
  children: ReactNode;
}

export function SheetMenu({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  dropdownOnly = false,
  align = "start",
  contentRef,
  contentClassName,
  onCloseAutoFocus,
  children,
}: SheetMenuProps) {
  const isMobile = useIsMobile();
  const [path, setPath] = useState<SheetMenuPage[]>([]);

  if (!isMobile || dropdownOnly) {
    return (
      <DropdownMenu
        // Non-modal: a modal menu sets pointer-events:none on body, which breaks
        // tap-outside dismissal when the composer is hosted inside a vaul drawer.
        modal={false}
        open={open}
        onOpenChange={onOpenChange}
      >
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent ref={contentRef} align={align} className={contentClassName} onCloseAutoFocus={onCloseAutoFocus}>
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const page = path.at(-1);
  return (
    <>
      <Slot.Root
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setPath([]);
          onOpenChange(true);
        }}
      >
        {trigger}
      </Slot.Root>
      <MobileSheet open={open} onClose={() => onOpenChange(false)} title={title} description={description} onCloseAutoFocus={onCloseAutoFocus}>
        {page ? (
          <button
            type="button"
            aria-label="Back"
            className="sticky top-0 z-10 flex w-full cursor-pointer items-center gap-2 border-b bg-background px-4 py-3 text-sm font-medium"
            onClick={() => setPath((current) => current.slice(0, -1))}
          >
            <ChevronLeft className="size-4" />
            <span data-slot="sheet-menu-title">{page.title}</span>
          </button>
        ) : null}
        <SheetMenuContext.Provider
          value={{ depth: 0, path, open: (next) => setPath((current) => [...current, next]) }}
        >
          {/* Search rows in these menus sit flush with dropdown rows; inset them to the sheet's px-3. */}
          <div className="flex flex-col p-2 [&_[data-slot=dropdown-search-input-wrapper]]:px-1.5">{children}</div>
        </SheetMenuContext.Provider>
      </MobileSheet>
    </>
  );
}

interface SheetMenuItemProps {
  children: ReactNode;
  /** Renders the child, a link say, as the row. */
  asChild?: boolean;
  className?: string;
  disabled?: boolean;
  title?: string;
  role?: string;
  onSelect?: (event: Event) => void;
  onClick?: () => void;
  "aria-label"?: string;
  "aria-checked"?: boolean;
  "aria-describedby"?: string;
  "aria-disabled"?: boolean;
}

export function SheetMenuItem({ onSelect, className, role, asChild, ...props }: SheetMenuItemProps) {
  const level = useSheetLevel();
  if (!level) {
    // An explicit `role={undefined}` would erase Radix's role="menuitem".
    return <DropdownMenuItem asChild={asChild} onSelect={onSelect} className={className} {...(role && { role })} {...props} />;
  }
  if (!level.visible) {
    return null;
  }
  // Sheet rows never close the sheet themselves: hosts close it from onClick.
  if (asChild) {
    return <Slot.Root role={role} className={cn(SHEET_ROW_CLASS, className)} {...props} />;
  }
  return (
    <button
      type="button"
      role={role === "menuitemradio" ? "radio" : role}
      className={cn(SHEET_ROW_CLASS, className)}
      {...props}
    />
  );
}

const SheetRadioContext = createContext<{ value: string; onValueChange: (value: string) => void } | null>(null);

export function SheetMenuRadioGroup({
  value,
  onValueChange,
  children,
}: {
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
}) {
  if (!useSheetLevel()) {
    return <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>{children}</DropdownMenuRadioGroup>;
  }
  return <SheetRadioContext.Provider value={{ value, onValueChange }}>{children}</SheetRadioContext.Provider>;
}

export function SheetMenuRadioItem({
  value,
  title,
  onSelect,
  children,
}: {
  value: string;
  title?: string;
  /** Desktop only; `event.preventDefault()` keeps the menu open. */
  onSelect?: (event: Event) => void;
  children: ReactNode;
}) {
  const level = useSheetLevel();
  const group = useContext(SheetRadioContext);
  if (!level || !group) {
    return <DropdownMenuRadioItem value={value} title={title} onSelect={onSelect}>{children}</DropdownMenuRadioItem>;
  }
  if (!level.visible) {
    return null;
  }
  const checked = group.value === value;
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      title={title}
      className={SHEET_ROW_CLASS}
      onClick={() => group.onValueChange(value)}
    >
      {children}
      {checked && <CheckIcon className="ml-auto size-4 shrink-0" />}
    </button>
  );
}

export function SheetMenuLabel({ className, ...props }: { id?: string; className?: string; children: ReactNode }) {
  const level = useSheetLevel();
  if (!level) {
    return <DropdownMenuLabel className={className} {...props} />;
  }
  return level.visible ? <div className={cn("px-3 py-1.5 font-medium", className)} {...props} /> : null;
}

export function SheetMenuSeparator() {
  const level = useSheetLevel();
  if (!level) {
    return <DropdownMenuSeparator />;
  }
  return level.visible ? <div className="my-1 h-px bg-border" /> : null;
}

/** Non-menu content (a search field, a hint) that belongs to one sheet page. */
export function SheetMenuPageOnly({ children }: { children: ReactNode }) {
  const level = useSheetLevel();
  return !level || level.visible ? children : null;
}

/** A submenu on desktop; on mobile a row that opens `children` as the sheet's next page. */
export function SheetMenuSub({
  subKey,
  title,
  trigger,
  disabled,
  triggerClassName,
  contentClassName,
  contentDescribedBy,
  children,
}: {
  subKey: string;
  title: string;
  trigger: ReactNode;
  disabled?: boolean;
  triggerClassName?: string;
  contentClassName?: string;
  contentDescribedBy?: string;
  children: ReactNode;
}) {
  const level = useSheetLevel();
  if (!level) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled} className={triggerClassName}>
          {trigger}
        </DropdownMenuSubTrigger>
        <DropdownMenuPortal>
          <DropdownMenuSubContent
            aria-describedby={contentDescribedBy}
            collisionPadding={8}
            className={contentClassName}
          >
            {children}
          </DropdownMenuSubContent>
        </DropdownMenuPortal>
      </DropdownMenuSub>
    );
  }
  const { sheet, visible } = level;
  if (sheet.path[sheet.depth]?.key === subKey) {
    return (
      <SheetMenuContext.Provider value={{ ...sheet, depth: sheet.depth + 1 }}>
        {children}
      </SheetMenuContext.Provider>
    );
  }
  if (!visible) {
    return null;
  }
  return (
    <button
      type="button"
      disabled={disabled}
      className={cn(SHEET_ROW_CLASS, triggerClassName)}
      onClick={() => sheet.open({ key: subKey, title })}
    >
      {trigger}
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** A popover on desktop; on mobile its content opens in a bottom sheet. */
export function SheetPopover({
  open,
  onOpenChange,
  onEscapeKeyDown,
  trigger,
  title,
  contentClassName,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `preventDefault` keeps it open, for content with a level to go back to. */
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  trigger: ReactElement;
  /** Accessible name and description of the sheet. */
  title: string;
  contentClassName?: string;
  children: ReactNode;
}) {
  if (!useIsMobile()) {
    return (
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>{trigger}</PopoverTrigger>
        <PopoverContent align="start" className={contentClassName} onEscapeKeyDown={onEscapeKeyDown}>
          {children}
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <>
      <Slot.Root aria-haspopup="dialog" aria-expanded={open} onClick={() => onOpenChange(true)}>
        {trigger}
      </Slot.Root>
      <MobileSheet open={open} onClose={() => onOpenChange(false)} onEscapeKeyDown={onEscapeKeyDown} title={title} description={title}>
        {/* The sheet scrolls, so a picker list drops its own height cap. */}
        <div className="p-2 [&_[data-slot=dropdown-search-input-wrapper]]:px-1.5 [&_[data-slot=searchable-picker-list]]:max-h-none">{children}</div>
      </MobileSheet>
    </>
  );
}

interface SheetSelectItem {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  className?: string;
}

/** A select on desktop; on mobile the same trigger opens its items as radio rows in a bottom sheet. */
export function SheetSelect({
  value,
  onValueChange,
  items,
  title,
  disabled,
  triggerId,
  triggerLabel,
  triggerClassName,
}: {
  value: string;
  onValueChange?: (value: string) => void;
  items: SheetSelectItem[];
  /** Accessible name and description of the sheet. */
  title: string;
  disabled?: boolean;
  triggerId?: string;
  triggerLabel?: string;
  triggerClassName?: string;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  return (
    <>
      {/* On mobile the select never opens; its trigger opens the sheet instead. */}
      <Select value={value} onValueChange={onValueChange} disabled={disabled} open={open && !isMobile} onOpenChange={setOpen}>
        <SelectTrigger id={triggerId} aria-label={triggerLabel} className={triggerClassName}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value} disabled={item.disabled} className={item.className}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {isMobile ? (
        <MobileSheet open={open} onClose={() => setOpen(false)} title={title} description={title}>
          <div role="radiogroup" aria-label={title} className="flex flex-col p-2">
            {items.map((item) => (
              <button
                key={item.value}
                type="button"
                role="radio"
                aria-checked={item.value === value}
                disabled={item.disabled}
                className={SHEET_ROW_CLASS}
                onClick={() => {
                  onValueChange?.(item.value);
                  setOpen(false);
                }}
              >
                {item.label}
                {item.value === value && <CheckIcon className="ml-auto size-4 shrink-0" />}
              </button>
            ))}
          </div>
        </MobileSheet>
      ) : null}
    </>
  );
}
