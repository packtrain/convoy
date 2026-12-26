"use client";

import { ArrowUpRight, BookOpen, CircleHelp, Compass, Keyboard, Megaphone, MessageSquare } from "lucide-react";
import { SheetMenuItem, SheetMenuSeparator, SheetMenuSub } from "@/components/blocks/mobile/mobile-sheet-menu";
import { externalRoutes } from "@/lib/navigation";

const RESOURCES = [
  { label: "Documentation", icon: BookOpen, url: externalRoutes.docs },
  { label: "Send feedback", icon: MessageSquare, url: externalRoutes.feedback },
  { label: "What's new", icon: Megaphone, url: externalRoutes.changelog },
];

export const PROFILE_SUBMENU_CLASS = "max-h-[calc(100svh-1rem)] w-60 overflow-y-auto rounded-xl";

interface HelpMenuProps {
  /** Left out without a project to set up. */
  onGettingStarted?: () => void;
  onShortcuts: () => void;
}

/** Help & resources, a submenu of the profile menu (docs/specs/getting-started.md#help--resources). */
export function HelpMenu({ onGettingStarted, onShortcuts }: HelpMenuProps) {
  return (
    <SheetMenuSub
      subKey="help"
      title="Help & resources"
      triggerClassName="max-md:min-h-11"
      contentClassName={PROFILE_SUBMENU_CLASS}
      trigger={
        <>
          <CircleHelp />
          <span className="flex-1">Help &amp; resources</span>
        </>
      }
    >
      {onGettingStarted ? (
        <SheetMenuItem className="max-md:min-h-11" onClick={onGettingStarted}>
          <Compass />
          Getting started
        </SheetMenuItem>
      ) : null}
      <SheetMenuItem className="max-md:min-h-11" onClick={onShortcuts}>
        <Keyboard />
        Keyboard shortcuts
      </SheetMenuItem>
      <SheetMenuSeparator />
      {RESOURCES.map(({ label, icon: Icon, url }) => (
        <SheetMenuItem key={label} asChild className="max-md:min-h-11">
          <a href={url} target="_blank" rel="noopener noreferrer">
            <Icon />
            {label}
            <ArrowUpRight className="ml-auto size-3.5 text-muted-foreground" />
          </a>
        </SheetMenuItem>
      ))}
    </SheetMenuSub>
  );
}
