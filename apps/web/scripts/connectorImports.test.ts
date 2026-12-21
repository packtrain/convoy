import { expect, test } from "vitest";
import { allowedImport } from "./connectorImports.mjs";

test("only host code can import the public connector entry", () => {
  const host = "apps/web/convex/integrations/connectors.ts";
  const provider = "packages/integrations/providers/reference.ts";
  expect(allowedImport(host, "@convoy/integrations")).toBe(true);
  expect(allowedImport(host, "@convoy/integrations/internal")).toBe(false);
  expect(allowedImport(host, "../../../../packages/integrations/index")).toBe(false);
  expect(allowedImport(host, "@/../../packages/integrations/index")).toBe(false);
  expect(allowedImport(provider, "../index.ts")).toBe(true);
  expect(allowedImport(provider, "@/convex/schema")).toBe(false);
  expect(allowedImport(provider, "../../../apps/web/convex/schema")).toBe(false);
  expect(allowedImport(provider, "convex/values")).toBe(false);
});
