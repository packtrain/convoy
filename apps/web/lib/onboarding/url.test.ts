import { expect, test } from "vitest";
import { deploymentUrl, fallbackSiteUrl } from "./url";

// MCP snippet tests take full URLs. Desktop also accepts bare deployment domains.
test("normalizes the API origin without inferring app or HTTP hosts", () => {
  for (const value of ["api.convoy.build", " https://API.convoy.build/ "]) {
    expect(deploymentUrl(value)).toBe("https://api.convoy.build");
  }
  expect(deploymentUrl("demo.convex.cloud/")).toBe("https://demo.convex.cloud");
  expect(deploymentUrl("http://localhost:3210")).toBe("http://localhost:3210");
});

test("rejects invalid deployment origins", () => {
  for (const value of ["", "wrong", "bad host", "demo.convex.site", "https://user:pass@example.org",
    "dashboard.convex.dev", "https://example.org/path", "ftp://example.org", "example.org?token=1"]) {
    expect(deploymentUrl(value)).toBeNull();
  }
});

// Unlike deploymentUrl, this handles a failed HTTP endpoint lookup after submission.
test("only known deployment layouts allow an HTTP fallback", () => {
  expect(fallbackSiteUrl("https://api.example.org")).toBeNull();
  expect(fallbackSiteUrl("https://demo.convex.cloud.other.org")).toBeNull();
  expect(fallbackSiteUrl("https://demo.convex.cloud")).toBe("https://demo.convex.site");
  expect(fallbackSiteUrl("http://localhost:3210")).toBe("http://localhost:3211");
});
