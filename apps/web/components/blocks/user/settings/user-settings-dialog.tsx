"use client";

import { useState } from "react";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { MOBILE_NAV_BAR_CLEARANCE } from "@/lib/mobile/constants";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { ChevronLeft, ChevronRight, X, Settings, Bell, Bot, Shield, AlertTriangle, Key, Wrench, Server, Palette, Github, HardDrive } from "lucide-react";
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

export type UserSettingsSectionId = "general" | "appearance" | "agents" | "profiles" | "environments" | "developer" | "api-keys" | "notifications" | "connected-accounts" | "account" | "danger";

interface UserSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  section: UserSettingsSectionId;
  onSectionChange: (section: UserSettingsSectionId) => void;
}

const sections = [
  { id: "general" as const, label: "General", icon: Settings, disabled: false },
  { id: "appearance" as const, label: "Appearance", icon: Palette, disabled: false },
  { id: "agents" as const, label: "Agents", icon: Bot, disabled: false },
  { id: "profiles" as const, label: "CLI profiles", icon: Server, disabled: false },
  { id: "environments" as const, label: "Environments", icon: HardDrive, disabled: false },
  { id: "api-keys" as const, label: "API keys", icon: Key, disabled: false },
  {
    id: "notifications" as const,
    label: "Notifications",
    icon: Bell,
    disabled: false,
  },
  // Behind the GitHub integration developer toggle until it ships.
  { id: "connected-accounts" as const, label: "Connected accounts", icon: Github, disabled: false },
  { id: "account" as const, label: "Account", icon: Shield, disabled: true },
  {
    id: "danger" as const,
    label: "Danger zone",
    icon: AlertTriangle,
    disabled: true,
  },
  { id: "developer" as const, label: "Developer", icon: Wrench, disabled: false },
];

export function UserSettingsDialog({ open, onOpenChange, section, onSectionChange }: UserSettingsDialogProps) {
  const showUnfinishedItems = useShowUnfinishedItems();
  const isMobile = useIsMobile();
  // A phone opens on the section its caller picked; Back shows the list.
  const [showSection, setShowSection] = useState(true);
  if (!open && !showSection) setShowSection(true);

  const visibleSections = sections.filter((s) => showUnfinishedItems || !s.disabled);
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
        title={showSection ? sections.find((s) => s.id === section)?.label ?? "Settings" : "Settings"}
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
              <nav className="flex flex-col p-2">
                {visibleSections.map((s) => (
                  <Button key={s.id} variant="ghost" disabled={s.disabled} className="h-12 justify-start gap-3 px-3"
                    onClick={() => { onSectionChange(s.id); setShowSection(true); }}>
                    <s.icon className="size-4 text-muted-foreground" />
                    {s.label}
                    <ChevronRight className="ml-auto size-4 text-muted-foreground" />
                  </Button>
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
          <nav className="w-52 shrink-0 bg-muted/30 p-2 flex flex-col gap-1">
            {visibleSections.map((s) => (
              <Button
                key={s.id}
                variant="ghost"
                onClick={() => !s.disabled && onSectionChange(s.id)}
                disabled={s.disabled}
                className={cn(
                  "h-8 justify-start gap-2 cursor-pointer",
                  section === s.id && !s.disabled && "bg-accent",
                  s.id === "danger" && !s.disabled && "text-destructive hover:text-destructive"
                )}
              >
                <s.icon className="size-4" />
                <span>{s.label}</span>
              </Button>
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
