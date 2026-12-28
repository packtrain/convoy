// @vitest-environment node
import { afterEach, expect, test, vi } from "vitest";
import { GET } from "./route";

const get = (slug: string) => GET(new Request("https://app.test"), { params: Promise.resolve({ slug }) });
const answer = (body: BodyInit | null, headers: Record<string, string>, status = 200) => {
  const request = vi.fn(async () => new Response(body, { status, headers }));
  vi.stubGlobal("fetch", request);
  return request;
};
const svg = { "content-type": "image/svg+xml" };
afterEach(() => vi.unstubAllGlobals());

// No route that relays another host's file has a test yet; app-version and browser-login return their own data.
test("a logo comes from the one host and can't run anything on our origin", async () => {
  const request = answer("<svg/>", svg);
  const response = await get("notion");
  expect(request).toHaveBeenCalledWith("https://logos.composio.dev/api/notion", expect.objectContaining({ redirect: "error", cache: "no-store" }));
  expect(await response.text()).toBe("<svg/>");
  expect(response.headers.get("content-security-policy")).toMatch(/default-src 'none'.*sandbox/);
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  request.mockClear();
  for (const slug of ["../toolkits", "a/b", "a?b", "https://x.test", "A", ""]) expect((await get(slug)).status).toBe(404);
  expect(request).not.toHaveBeenCalled();
});

test("anything that isn't a small image of that service is missing", async () => {
  for (const [body, headers, status] of [
    ["<svg/>", { ...svg, "x-logo-fallback": "true" }, 200],
    ["<html/>", { "content-type": "text/html" }, 200],
    ["", svg, 200],
    ["x".repeat(512_001), svg, 200],
    ["<svg/>", svg, 500],
  ] as const) {
    answer(body, headers, status);
    expect((await get("notion")).status).toBe(404);
  }
  // Without a length, it stops reading at the limit.
  let sent = 0;
  answer(new ReadableStream({ pull: (stream) => (sent++ < 50 ? stream.enqueue(new Uint8Array(100_000)) : stream.close()) }), svg);
  expect((await get("notion")).status).toBe(404);
  expect(sent).toBeLessThan(10);
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("down"))));
  expect((await get("notion")).status).toBe(404);
});
