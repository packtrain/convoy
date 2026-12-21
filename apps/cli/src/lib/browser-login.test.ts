import { afterEach, describe, expect, it, vi } from "vitest";
import { exchangeEnrollmentToken, isOpenableUrl, parsePollResponse, parseStartResponse } from "./browser-login.js";

describe("isOpenableUrl", () => {
  it("accepts http and https URLs", () => {
    expect(isOpenableUrl("https://app.convoy.build/cli-login?challenge=x")).toBe(true);
    expect(isOpenableUrl("http://localhost:3000/device")).toBe(true);
  });

  it("rejects non-web schemes and non-URLs (opener guard)", () => {
    expect(isOpenableUrl("file:///etc/passwd")).toBe(false);
    expect(isOpenableUrl("javascript:alert(1)")).toBe(false);
    expect(isOpenableUrl("not a url")).toBe(false);
    expect(isOpenableUrl(42)).toBe(false);
    expect(isOpenableUrl(undefined)).toBe(false);
  });

  it("URL canonicalization percent-encodes shell metacharacters", () => {
    // The opener spawns without a shell AND passes the canonical href, so
    // raw response bytes never reach a command interpreter.
    expect(new URL('https://x.test/" & calc.exe').href).toBe("https://x.test/%22%20&%20calc.exe");
  });
});

describe("parseStartResponse", () => {
  const valid = {
    challengeId: "abc",
    userCode: "WDJB-MJHT",
    loginUrl: "https://app.test/cli-login?challenge=abc",
    deviceUrl: "https://app.test/device",
    expiresAt: 123456,
  };

  it("accepts a well-formed response", () => {
    expect(parseStartResponse(valid)).toEqual(valid);
  });

  it("rejects missing fields, bad URLs, and bad expiry", () => {
    expect(parseStartResponse(null)).toBeNull();
    expect(parseStartResponse({ ...valid, challengeId: "" })).toBeNull();
    expect(parseStartResponse({ ...valid, loginUrl: "file:///x" })).toBeNull();
    expect(parseStartResponse({ ...valid, deviceUrl: 7 })).toBeNull();
    expect(parseStartResponse({ ...valid, expiresAt: "soon" })).toBeNull();
    expect(parseStartResponse({ ...valid, expiresAt: Number.NaN })).toBeNull();
  });
});

describe("parsePollResponse", () => {
  it("accepts every status shape", () => {
    expect(parsePollResponse({ status: "pending" })).toEqual({ status: "pending" });
    expect(parsePollResponse({ status: "denied" })).toEqual({ status: "denied" });
    expect(parsePollResponse({ status: "expired" })).toEqual({ status: "expired" });
    expect(parsePollResponse({ status: "not_found" })).toEqual({ status: "not_found" });
    expect(parsePollResponse({ status: "approved", apiKey: "sk_user_x", email: "a@b.c" })).toEqual({
      status: "approved",
      apiKey: "sk_user_x",
      email: "a@b.c",
    });
  });

  it("keeps the environment an enrollment created (OS-2297)", () => {
    expect(parsePollResponse({ status: "approved", apiKey: "sk_user_x", email: "a@b.c", environmentId: "e1", environmentName: "Box" }))
      .toEqual({ status: "approved", apiKey: "sk_user_x", email: "a@b.c", environmentId: "e1", environmentName: "Box" });
  });

  it("rejects approved responses without a usable key", () => {
    expect(parsePollResponse({ status: "approved" })).toBeNull();
    expect(parsePollResponse({ status: "approved", apiKey: "", email: "a@b.c" })).toBeNull();
    expect(parsePollResponse({ status: "approved", apiKey: 1, email: "a@b.c" })).toBeNull();
    expect(parsePollResponse({ status: "???" })).toBeNull();
    expect(parsePollResponse("approved")).toBeNull();
  });
});

describe("exchangeEnrollmentToken", () => {
  afterEach(() => { vi.restoreAllMocks(); });
  /** The site-URL lookup fails over to `.convex.site`; the poll answers `poll`. */
  function backend(status: number, poll: unknown) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => String(input).endsWith("/api/cli/login/poll")
      ? new Response(JSON.stringify(poll), { status }) : Promise.reject(new Error("offline")));
  }
  const machine = { mode: "isolated" as const, hostname: "box" };

  it("posts the token's two halves with the machine's mode and returns the key", async () => {
    const fetch = backend(200, { status: "approved", scope: "team", apiKey: "k", environmentId: "e", environmentName: "Build box" });
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "chal.ver", machine)).resolves.toEqual({ apiKey: "k", environmentId: "e", environmentName: "Build box" });
    const poll = fetch.mock.calls.find(([input]) => String(input) === "https://a.convex.site/api/cli/login/poll");
    expect(JSON.parse(String(poll?.[1]?.body))).toEqual({ challengeId: "chal", verifier: "ver", purpose: "team-environment", mode: "isolated", hostname: "box" });
  });

  it("says why it was refused", async () => {
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "nodot", machine)).rejects.toThrow("not an enrollment token");
    backend(200, { status: "expired" });
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "c.v", machine)).rejects.toThrow("expired");
    backend(200, { status: "not_found" });
    // After the janitor runs, an expired token is not_found too; so is one whose admin lost the right (CR round 1 #7, #9).
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "c.v", machine)).rejects.toThrow("This enrollment command expired, was already used, or no longer works: its environment was deleted or the admin who added it can no longer manage environments. Show a new one in Organization settings → Environments.");
    // A personal key, from a browser approval passed off as a token, is never installed (CR round 1 #1).
    backend(200, { status: "approved", apiKey: "k", email: "a@b.c", environmentId: "e" });
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "c.v", machine)).rejects.toThrow("not a team environment");
    backend(400, { error: "Team environments need an isolated machine." });
    await expect(exchangeEnrollmentToken("https://a.convex.cloud", "c.v", machine)).rejects.toThrow("Team environments need an isolated machine.");
  });
});
