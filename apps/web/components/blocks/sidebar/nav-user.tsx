"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ChevronsUpDown, LogOut } from "lucide-react";
import { GettingStartedDialog, useGettingStartedProject } from "@/components/blocks/getting-started";
import { SheetMenuItem, SheetMenuLabel, SheetMenuPageOnly, SheetMenuSeparator } from "@/components/blocks/mobile/mobile-sheet-menu";
import { UserSettingsDialog, type UserSettingsSectionId } from "@/components/blocks/user/settings";
import { USER_SETTINGS_GROUPS } from "@/components/blocks/user/settings/user-settings-navigation";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAppSignOut, useAppUser } from "@/lib/auth/hooks";
import { getInitials } from "@/lib/utils";
import { HelpMenu } from "./help-menu";
import { KeyboardShortcutsDialog } from "./keyboard-shortcuts-dialog";
import { NavMenu } from "./nav-menu";

interface NavUserProps {
  organizationId: Id<"organizations">;
  organizationSlug: string;
  /** A phone closes its app menu with the settings opened from it. */
  onSettingsClose?: () => void;
}

/** The profile menu: user settings, help and Log out (docs/specs/app-sidebar.md#profile-menu). */
export function NavUser({ organizationId, organizationSlug, onSettingsClose }: NavUserProps) {
  const signOut = useAppSignOut();
  const { user } = useAppUser();
  const organizations = useQuery(api.organizations.core.listForUser, {});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSectionId>("general");
  const [helpDialog, setHelpDialog] = useState<"getting-started" | "shortcuts" | null>(null);
  const setupProject = useGettingStartedProject(organizationId, organizationSlug);

  const name = user?.fullName ?? user?.firstName ?? "User";
  const avatar = (
    <Avatar className="size-8 group-data-[collapsible=icon]:size-7">
      <AvatarImage src={user?.imageUrl ?? ""} alt="" />
      <AvatarFallback className="text-xs">{getInitials(name)}</AvatarFallback>
    </Avatar>
  );
  // A blank line holds the name's place while it loads.
  const organizationName = organizations?.find((candidate) => candidate._id === organizationId)?.name ?? "\u00A0";

  return (
    <>
      <NavMenu
        title="Profile menu"
        description="Open your settings and help, or log out"
        side="right"
        trigger={{
          size: "lg",
          children: (
            <>
              {avatar}
              <span className="grid min-w-0 flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                <span className="truncate font-medium">{name}</span>
                <span className="truncate text-xs text-muted-foreground">{organizationName}</span>
              </span>
              <ChevronsUpDown className="text-muted-foreground group-data-[collapsible=icon]:hidden" />
            </>
          ),
        }}
      >
        {(pick) => (
          <>
            <SheetMenuPageOnly>
              <div className="flex items-center gap-2 px-1.5 py-2">
                {avatar}
                <span className="grid min-w-0 flex-1 text-sm leading-tight">
                  <span className="truncate font-medium">{name}</span>
                  <span className="truncate text-xs text-muted-foreground">{user?.email}</span>
                </span>
              </div>
            </SheetMenuPageOnly>
            <SheetMenuSeparator />
            {USER_SETTINGS_GROUPS.map((group) => (
              <div key={group.label} role="group" aria-label={group.label}>
                <SheetMenuLabel>{group.label}</SheetMenuLabel>
                {group.items.map(({ id, label, icon: Icon }) => (
                  <SheetMenuItem
                    key={id}
                    className="max-md:min-h-11"
                    onClick={pick(() => {
                      setSettingsSection(id);
                      setSettingsOpen(true);
                    })}
                  >
                    <Icon />
                    {label}
                  </SheetMenuItem>
                ))}
                <SheetMenuSeparator />
              </div>
            ))}
            <HelpMenu
              onGettingStarted={setupProject ? pick(() => setHelpDialog("getting-started")) : undefined}
              onShortcuts={pick(() => setHelpDialog("shortcuts"))}
            />
            <SheetMenuSeparator />
            <SheetMenuItem className="max-md:min-h-11" onClick={() => void signOut({ redirectUrl: "/" })}>
              <LogOut />
              Log out
            </SheetMenuItem>
          </>
        )}
      </NavMenu>

      <UserSettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) onSettingsClose?.();
        }}
        section={settingsSection}
        onSectionChange={setSettingsSection}
      />
      {setupProject ? (
        <GettingStartedDialog
          open={helpDialog === "getting-started"}
          onOpenChange={(open) => setHelpDialog(open ? "getting-started" : null)}
          organizationSlug={organizationSlug}
          project={setupProject}
        />
      ) : null}
      <KeyboardShortcutsDialog
        open={helpDialog === "shortcuts"}
        onOpenChange={(open) => setHelpDialog(open ? "shortcuts" : null)}
        organizationId={organizationId}
      />
    </>
  );
}
