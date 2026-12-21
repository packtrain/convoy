export const DEV_SETTING_ENABLED_VALUE = "1";
export const DEV_SETTING_DISABLED_VALUE = "0";
export const DEV_SETTINGS_STORAGE_EVENT = "convoy:dev-settings-change";

export const DEV_SETTINGS = {
  connectionsPreview: {
    label: "Connections preview",
    description: "Show Connections instead of Integrations in projects you manage.",
    storageKey: "convoy.dev-setting.connections-preview",
  },
  extraProjectSettings: {
    label: "Extra project settings",
    description:
      "Enable the in-progress project settings sections and customization tabs.",
    storageKey: "convoy.dev-setting.extra-project-settings",
  },
  taskListShowRank: {
    label: "Task list: Show rank",
    description:
      "Show each task's raw LexoRank in the main project task list.",
    storageKey: "convoy.dev-setting.task-list-show-rank",
  },
  showUnfinishedItems: {
    label: "Show unfinished items",
    description:
      "Show disabled placeholder menu items, tabs and settings sections for features that are not built yet.",
    storageKey: "convoy.dev-setting.show-unfinished-items",
  },
  teamEnvironments: {
    label: "Team environments",
    description:
      "Show Environments in Organization and Project settings, where admins add and connect machines the whole team's agents run on.",
    storageKey: "convoy.dev-setting.team-environments",
  },
  githubCopilot: {
    label: "Agents: GitHub Copilot",
    description: "Offer GitHub Copilot CLI in the agent picker and in setup. A Copilot thread can't take a follow-up message yet.",
    storageKey: "convoy.dev-setting.github-copilot",
  },
  toolCallDebug: {
    label: "Threads: Tool call debug",
    description: "Show a button on tool call rows that copies the raw tool call JSON.",
    storageKey: "convoy.dev-setting.tool-call-debug",
  },
} as const;

export type DevSettingId = keyof typeof DEV_SETTINGS;

export const DEV_SETTING_IDS = Object.keys(DEV_SETTINGS) as DevSettingId[];
