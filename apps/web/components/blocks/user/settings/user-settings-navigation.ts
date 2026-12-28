import { AlertTriangle, Bell, Bot, Github, HardDrive, Key, Palette, Server, Settings, Shield, Wrench, type LucideIcon } from "lucide-react";

export type UserSettingsSectionId = "general" | "appearance" | "agents" | "profiles" | "environments" | "developer" | "api-keys" | "notifications" | "connected-accounts" | "account" | "danger";

export interface UserSettingsGroup {
  label: string;
  items: { id: UserSettingsSectionId; label: string; icon: LucideIcon; disabled?: boolean }[];
}

/** The groups in both the profile menu and the user settings dialog (docs/specs/app-sidebar.md#profile-menu). */
export const USER_SETTINGS_GROUPS: UserSettingsGroup[] = [
  {
    label: "Preferences",
    items: [
      { id: "general", label: "General", icon: Settings },
      { id: "appearance", label: "Appearance", icon: Palette },
      { id: "notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    label: "Agent setup",
    items: [
      { id: "agents", label: "Agent preferences", icon: Bot },
      { id: "profiles", label: "CLI profiles", icon: Server },
      { id: "environments", label: "Environments", icon: HardDrive },
    ],
  },
  {
    label: "Connections & development",
    items: [
      { id: "connected-accounts", label: "Connected accounts", icon: Github },
      { id: "api-keys", label: "API keys", icon: Key },
      { id: "developer", label: "Developer", icon: Wrench },
    ],
  },
];

/** Only in the dialog, under the Show unfinished items developer setting. */
export const UNFINISHED_USER_SETTINGS_GROUP: UserSettingsGroup = {
  label: "Account",
  items: [
    { id: "account", label: "Account", icon: Shield, disabled: true },
    { id: "danger", label: "Danger zone", icon: AlertTriangle, disabled: true },
  ],
};
