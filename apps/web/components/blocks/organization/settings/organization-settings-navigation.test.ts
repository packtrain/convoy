import { describe, expect, test, vi } from "vitest";

import type { DevSettingsSnapshot } from "@/lib/dev-mode/use-dev-mode";
import { getOrganizationSettingsNavItems } from "./organization-settings-navigation";

vi.mock("@/lib/environment/config", () => ({ APP_ENVIRONMENT: "production" }));

const DEV_SETTINGS_ALL_DISABLED: DevSettingsSnapshot = {
  extraProjectSettings: false,
  taskListShowRank: false,
  showUnfinishedItems: false,
  teamEnvironments: false,
  toolCallDebug: false,
  connectionsPreview: false,
};

const FUTURE_IDS = ["workflows", "task-templates", "project-templates"];

describe("getOrganizationSettingsNavItems", () => {
  test("hides future sections by default", () => {
    const ids = getOrganizationSettingsNavItems(
      "acme",
      "general",
      DEV_SETTINGS_ALL_DISABLED
    ).map((item) => item.id);

    for (const id of FUTURE_IDS) expect(ids).not.toContain(id);
  });

  test("shows future sections disabled when unfinished items are shown", () => {
    const items = getOrganizationSettingsNavItems("acme", "general", {
      ...DEV_SETTINGS_ALL_DISABLED,
      showUnfinishedItems: true,
    });

    for (const id of FUTURE_IDS) {
      expect(items.find((item) => item.id === id)?.disabled).toBe(true);
    }
  });

  test("shows Environments only with the Team environments setting (OS-3382)", () => {
    const hidden = getOrganizationSettingsNavItems("acme", "general", DEV_SETTINGS_ALL_DISABLED);
    expect(hidden.map((item) => item.id)).not.toContain("environments");

    const shown = getOrganizationSettingsNavItems("acme", "environments", { ...DEV_SETTINGS_ALL_DISABLED, teamEnvironments: true });
    expect(shown.find((item) => item.id === "environments")).toMatchObject({ href: { pathname: "/o/acme/settings/environments" }, isActive: true });
  });

  // Closest: the Environments test above; this one is behind another setting.
  test("shows Connections and Gateway accounts only with the Connections preview", () => {
    const hidden = getOrganizationSettingsNavItems("acme", "general", DEV_SETTINGS_ALL_DISABLED);
    expect(hidden.map((item) => item.id)).not.toContain("gateways");
    expect(hidden.map((item) => item.id)).not.toContain("connections");

    const shown = getOrganizationSettingsNavItems("acme", "gateways", { ...DEV_SETTINGS_ALL_DISABLED, connectionsPreview: true });
    expect(shown.find((item) => item.id === "connections")).toMatchObject({ href: { pathname: "/o/acme/settings/connections" }, isActive: false });
    expect(shown.find((item) => item.id === "gateways")).toMatchObject({ href: { pathname: "/o/acme/settings/gateways" }, isActive: true });
  });
});
