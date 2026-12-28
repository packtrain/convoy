"use client";

import { useState } from "react";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { MOBILE_NAV_BAR_CLEARANCE } from "@/lib/mobile/constants";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { ConnectedAccountsSection } from "@/components/blocks/integrations";
import { cn } from "@/lib/utils";
import { useShowUnfinishedItems } from "@/lib/dev-mode/use-dev-mode";
import { GeneralSection } from "./general-section";
import { AppearanceSection } from "./appearance-section";
import { AgentAutomationSection } from "./agent-automation-section";
import { ApiKeysSection } from "./api-keys";
import { DeveloperSection } from "./developer-section";
import { ProfilesSection } from "./profiles-section";
import { EnvironmentsSection } from "./environments";
import { NotificationsSection } from "./notifications-section";
import { UNFINISHED_USER_SETTINGS_GROUP, USER_SETTINGS_GROUPS, type UserSettingsSectionId } from "./user-settings-navigation";

interface UserSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  section: UserSettingsSectionId;
  onSectionChange: (section: UserSettingsSectionId) => void;
}

export function UserSettingsDialog({ open, onOpenChange, section, onSectionChange }: UserSettingsDialogProps) {
  const showUnfinishedItems = useShowUnfinishedItems();
  const isMobile = useIsMobile();
  // A phone opens on the section its caller picked; Back shows the list.
  const [showSection, setShowSection] = useState(true);
  if (!open && !showSection) setShowSection(true);

  const groups = showUnfinishedItems ? [...USER_SETTINGS_GROUPS, UNFINISHED_USER_SETTINGS_GROUP] : USER_SETTINGS_GROUPS;
  const content = (
    <>
      {section === "general" && <GeneralSection />}
      {section === "appearance" && <AppearanceSection />}
      {section === "agents" && <AgentAutomationSection />}
      {section === "profiles" && <ProfilesSection />}
      {section === "environments" && <EnvironmentsSection onOpenProfiles={() => onSectionChange("profiles")} />}
      {section === "developer" && <DeveloperSection />}
      {section === "api-keys" && <ApiKeysSection />}
      {section === "notifications" && <NotificationsSection />}
      {section === "connected-accounts" && <ConnectedAccountsSection />}
    </>
  );

  if (isMobile) {
    const close = () => onOpenChange(false);
    return (
      <MobileSheet open={open} onClose={close} body="fill"
        title={showSection ? groups.flatMap((group) => group.items).find((s) => s.id === section)?.label ?? "Settings" : "Settings"}
        description="Manage your personal settings."
      >
        <div className="flex h-[76dvh] min-h-0 flex-col">
          <div className="flex shrink-0 items-center justify-between border-b px-3 py-2">
            {showSection ? (
              <Button variant="ghost" aria-label="Back to settings" onClick={() => setShowSection(false)}>
                <ChevronLeft />Settings
              </Button>
            ) : <span className="pl-2 text-base font-semibold">Settings</span>}
            <Button size="icon" variant="ghost" aria-label="Close settings" onClick={close}><X /></Button>
          </div>
          <div key={showSection ? section : "list"} className="min-h-0 overflow-y-auto overscroll-contain" style={{ paddingBottom: MOBILE_NAV_BAR_CLEARANCE }}>
            {showSection ? <div className="flex min-w-0 flex-col p-4">{content}</div> : (
              <nav className="flex flex-col gap-3 p-2">
                {groups.map((group) => (
                  <div key={group.label} role="group" aria-label={group.label} className="flex flex-col">
                    <div className="px-3 py-1 text-xs font-medium text-muted-foreground">{group.label}</div>
                    {group.items.map((s) => (
                      <Button key={s.id} variant="ghost" disabled={s.disabled} className="h-12 justify-start gap-3 px-3"
                        onClick={() => { onSectionChange(s.id); setShowSection(true); }}>
                        <s.icon className="size-4 text-muted-foreground" />
                        {s.label}
                        <ChevronRight className="ml-auto size-4 text-muted-foreground" />
                      </Button>
                    ))}
                  </div>
                ))}
              </nav>
            )}
          </div>
        </div>
      </MobileSheet>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl sm:max-w-3xl p-0 gap-0 overflow-hidden">
        <DialogTitle className="sr-only">User settings</DialogTitle>
        <DialogDescription className="sr-only">Manage your account, CLI profiles, environments, API keys, and local developer settings.</DialogDescription>
        <div className="flex h-[500px] min-w-0">
          {/* Sidebar */}
          <nav className="w-52 shrink-0 overflow-y-auto bg-muted/30 p-2 flex flex-col gap-3">
            {groups.map((group) => (
              <div key={group.label} role="group" aria-label={group.label} className="flex flex-col gap-1">
                <div className="px-2.5 py-1 text-xs font-medium text-muted-foreground">{group.label}</div>
                {group.items.map((s) => (
                  <Button
                    key={s.id}
                    variant="ghost"
                    onClick={() => onSectionChange(s.id)}
                    disabled={s.disabled}
                    className={cn("h-8 justify-start gap-2 cursor-pointer", section === s.id && "bg-accent")}
                  >
                    <s.icon className="size-4" />
                    <span>{s.label}</span>
                  </Button>
                ))}
              </div>
            ))}
          </nav>

          {/* Main content */}
          <div className="flex-1 flex flex-col min-w-0 overflow-x-hidden overflow-y-auto p-6">
            {content}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
