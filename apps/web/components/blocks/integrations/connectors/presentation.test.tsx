/** @vitest-environment jsdom */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { catalogBrand, composio, gatewayBrands, github, headerGraphics, Hero, type Brand } from "./presentation";

afterEach(cleanup);

/** The slug of the drawing in a header, or "stripes". */
function decoration(brand: Brand) {
  const { container } = render(<Hero brand={brand} title="Main" subtitle="" />);
  const drawing = screen.queryByTestId("header-graphic");
  const stripes = container.querySelector('svg[viewBox="0 0 300 180"]');
  expect((drawing ?? stripes)?.closest("[aria-hidden]")).toBeTruthy();
  expect(drawing && stripes).toBeNull();
  const slug = drawing?.style.getPropertyValue("--dark").match(/connection-headers\/(.+)-dark\.svg/)?.[1];
  cleanup();
  return slug ?? "stripes";
}

// Closest: connectors-section.test.tsx, which opens whole pages from project data; this needs only the header, for many services.
test("a service with its own drawing shows it, and any other keeps the stripes", () => {
  expect([github, gatewayBrands.linear, gatewayBrands.sentry, catalogBrand("slack", "Slack")].map(decoration)).toEqual(["github", "linear", "sentry", "slack"]);
  expect([catalogBrand("toolfound", "Toolfound"), composio].map(decoration)).toEqual(["stripes", "stripes"]);
  const missing = [...headerGraphics]
    .flatMap((slug) => [`${slug}-light.svg`, `${slug}-dark.svg`])
    .filter((file) => !existsSync(join(process.cwd(), "public/connection-headers", file)));
  expect(missing).toEqual([]);
});
