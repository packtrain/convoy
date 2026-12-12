import { beforeEach, describe, expect, test, vi } from "vitest";

const query = vi.fn();
vi.mock("convex/browser", () => ({ ConvexHttpClient: class { query = query; } }));

const { GET } = await import("./route");
const get = (fileId: string) => GET(new Request(`https://app.convoy.build/files/${fileId}`), { params: Promise.resolve({ fileId }) });

describe("GET /files/<id>", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CONVEX_URL", "http://127.0.0.1:3210");
    query.mockReset();
  });

  test("redirects to the blob's storage URL", async () => {
    query.mockResolvedValue("https://dep.convex.cloud/api/storage/abc");
    const response = await get("k17abc");
    expect(query).toHaveBeenCalledWith(expect.anything(), { fileId: "k17abc" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://dep.convex.cloud/api/storage/abc");
  });

  test("answers 404 for an unknown file", async () => {
    query.mockResolvedValue(null);
    expect((await get("nope")).status).toBe(404);
  });
});
