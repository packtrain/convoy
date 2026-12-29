/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";

import { SettingsPageHeader, SettingsTwoColumnSection } from "./settings-layout";

describe("SettingsPageHeader", () => {
  afterEach(cleanup);

  test("renders a breadcrumb with the parent's link and the current page", () => {
    render(
      <SettingsPageHeader
        title="Edit prompt"
        breadcrumb={{
          parent: { href: { pathname: "/o/acme/settings/prompts" }, label: "Prompts" },
          page: "Edit",
        }}
      />
    );

    expect(screen.getByRole("heading", { name: "Edit prompt" })).toBeDefined();
    expect(
      screen.getByRole("link", { name: "Prompts" }).getAttribute("href")
    ).toBe("/o/acme/settings/prompts");
    expect(screen.getByText("Edit").getAttribute("aria-current")).toBe("page");
  });

  test("omits parent navigation when no breadcrumb is provided", () => {
    render(<SettingsPageHeader title="General" />);

    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("SettingsTwoColumnSection", () => {
  afterEach(cleanup);

  test("a danger section titles itself in the destructive color", () => {
    render(
      <SettingsTwoColumnSection title="Danger zone" description="Actions that cannot be undone." tone="danger">
        <p>Rows</p>
      </SettingsTwoColumnSection>
    );

    expect(screen.getByRole("heading", { name: "Danger zone" }).className).toContain("text-destructive");
  });

  test("a default section keeps the foreground title", () => {
    render(
      <SettingsTwoColumnSection title="Organization">
        <p>Fields</p>
      </SettingsTwoColumnSection>
    );

    expect(screen.getByRole("heading", { name: "Organization" }).className).not.toContain("text-destructive");
  });
});
