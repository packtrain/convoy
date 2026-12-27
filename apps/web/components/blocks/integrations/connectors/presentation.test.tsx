/** @vitest-environment jsdom */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { catalogBrand, composio, gatewayBrands, github, headerGraphics, Hero, type Brand } from "./presentation";

afterEach(cleanup);

/** The slug of the drawing in a header, or "stripes". */
function decoration(brand: Brand) {
  const { container } = render(<Hero brand={brand} title="Main" subtitle="acme" />);
  const drawing = screen.queryByTestId("header-graphic");
  const stripes = container.querySelector('svg[viewBox="0 0 300 180"]');
  // Always there: the stripes replace a drawing the text would touch. jsdom has no layout, so only a browser shows which one is visible.
  expect(stripes?.closest("[aria-hidden]")).toBeTruthy();
  const layer = drawing?.closest("[aria-hidden]");
  if (drawing) expect(layer?.querySelector('[data-title="Main"][data-subtitle="acme"]')).toBeTruthy();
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
