"use client";

import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { SheetMenu } from "@/components/blocks/mobile/mobile-sheet-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

export const NAV_SUBMENU_CLASS = "max-h-[calc(100svh-1rem)] w-60 overflow-y-auto rounded-xl";

interface NavMenuProps {
  /** Props of the sidebar button that opens the menu, its content included. */
  trigger: ComponentProps<typeof SidebarMenuButton>;
  /** Accessible name and description of the phone drawer. */
  title: string;
  description: string;
  side: "bottom" | "right";
  /** `pick` closes the menu, then opens a dialog. */
  children: (pick: (open: () => void) => () => void) => ReactNode;
}

/** A sidebar button whose menu is a dropdown on desktop and a bottom drawer on a phone. */
export function NavMenu({ trigger, title, description, side, children }: NavMenuProps) {
  const { isMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Runs once the menu has given focus back to its trigger, so closing the dialog returns it there.
  const openPicked = useRef<(() => void) | null>(null);
  const menu = children((openDialog) => () => {
    openPicked.current = openDialog;
    setOpen(false);
  });
  const onClosed = () => {
    triggerRef.current?.focus();
    openPicked.current?.();
    openPicked.current = null;
  };
  const button = (
    <SidebarMenuButton
      {...trigger}
      ref={triggerRef}
      className={cn(
        "data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground group-data-[collapsible=icon]:justify-center",
        trigger.className
      )}
    />
  );

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        {isMobile ? (
          <SheetMenu open={open} onOpenChange={setOpen} trigger={button} title={title} description={description} onCloseAutoFocus={onClosed}>
            {menu}
          </SheetMenu>
        ) : (
          <DropdownMenu open={open} onOpenChange={setOpen}>
            <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
            <DropdownMenuContent side={side} align={side === "right" ? "end" : "start"} className="min-w-60 rounded-xl" onCloseAutoFocus={onClosed}>
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
