"use client";

import { useRef, useState } from "react";
import { ArrowUpRight, BookOpen, ChevronRight, ChevronUp, CircleHelp, Compass, Keyboard, Megaphone, MessageSquare } from "lucide-react";
import type { Id } from "@/convex/_generated/dataModel";
import { GettingStartedDialog, useGettingStartedProject } from "@/components/blocks/getting-started";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { externalRoutes } from "@/lib/navigation";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";

const RESOURCES = [
  { label: "Documentation", icon: BookOpen, url: externalRoutes.docs },
  { label: "Send feedback", icon: MessageSquare, url: externalRoutes.feedback },
  { label: "What's new", icon: Megaphone, url: externalRoutes.changelog },
];

type HelpDialog = "getting-started" | "shortcuts";

/** Help & resources, above the profile in the sidebar and the mobile menu (docs/specs/getting-started.md#help--resources). */
export function HelpMenu({ organizationId, organizationSlug }: { organizationId: Id<"organizations">; organizationSlug: string }) {
  const { isMobile } = useSidebar();
  const project = useGettingStartedProject(organizationId, organizationSlug);
  const [dialog, setDialog] = useState<HelpDialog | null>(null);
  // Opened once the menu has given focus back to its trigger, so closing the dialog returns it there.
  const picked = useRef<HelpDialog | null>(null);
  const Chevron = isMobile ? ChevronUp : ChevronRight;

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size={isMobile ? "default" : "sm"}
                tooltip="Help & resources"
                className="cursor-pointer data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                <CircleHelp className="size-4" />
                <span className="flex-1">Help &amp; resources</span>
                <Chevron className="size-3.5 text-muted-foreground group-data-[collapsible=icon]:hidden" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side={isMobile ? "top" : "right"}
              align={isMobile ? "start" : "end"}
              className="w-60 max-md:w-(--radix-dropdown-menu-trigger-width)"
              onCloseAutoFocus={() => {
                if (picked.current) setDialog(picked.current);
                picked.current = null;
              }}
            >
              {project ? (
                <DropdownMenuItem className="cursor-pointer max-md:min-h-11" onSelect={() => (picked.current = "getting-started")}>
                  <Compass />
                  Getting started
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem className="cursor-pointer max-md:min-h-11" onSelect={() => (picked.current = "shortcuts")}>
                <Keyboard />
                Keyboard shortcuts
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              {RESOURCES.map(({ label, icon: Icon, url }) => (
                <DropdownMenuItem key={label} asChild className="cursor-pointer max-md:min-h-11">
                  <a href={url} target="_blank" rel="noopener noreferrer">
                    <Icon />
                    {label}
                    <ArrowUpRight className="ml-auto size-3.5 text-muted-foreground" />
                  </a>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
      {project ? (
        <GettingStartedDialog
          open={dialog === "getting-started"}
          onOpenChange={(open) => setDialog(open ? "getting-started" : null)}
          organizationSlug={organizationSlug}
          project={project}
        />
      ) : null}
      <KeyboardShortcutsDialog
        open={dialog === "shortcuts"}
        onOpenChange={(open) => setDialog(open ? "shortcuts" : null)}
        organizationId={organizationId}
      />
    </>
  );
}
