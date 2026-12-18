import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api.js";
import { createConvexHttpClient } from "./config/convex-client.js";
import { retryOnWriteConflict, toUserFacingError } from "./convex-error.js";

/** How the Convex client rejects: clean text in `data`, transport blob in `message`. */
function convexQueryError(clean: string): ConvexError<string> {
  const blob: string = `[CONVEX Q(cli/messages:listRecentSummaries)] [Request ID: abc] Server Error\nUncaught ConvexError: ${clean}\n    at handler (../../convex/cli/messages.ts:720:37)\n\n  Called by client`;
  const error = new ConvexError(blob);
  error.data = clean;
  return error;
}

describe("toUserFacingError", () => {
  it("unwraps a ConvexError to its clean data payload", () => {
    const message = toUserFacingError(
      convexQueryError("Groups and workflow runs have no messages — list the group's members instead")
    );

    expect(message).toBe(
      "Groups and workflow runs have no messages — list the group's members instead"
    );
    expect(message).not.toContain("CONVEX Q(");
    expect(message).not.toContain("Called by client");
  });

  it("falls back to the message when data is not a string", () => {
    const error = new ConvexError("blob");
    error.data = { code: 42 } as never;

    expect(toUserFacingError(error)).toBe("blob");
  });

  it("names --cursor as the likely cause of a server-side failure", () => {
    // Production redacts a plain Error's text, so the cursor cannot be matched on.
    const error = new Error(
      "[CONVEX Q(cli/threads/summaries:listSummaries)] [Request ID: abc] Server Error\n  Called by client"
    );

    expect(toUserFacingError(error, "garbage")).toContain("--cursor is no longer valid");
  });

  it("leaves a server-side failure alone when no cursor was passed", () => {
    const error = new Error("[CONVEX Q(cli/threads/summaries:listSummaries)] Server Error");

    expect(toUserFacingError(error)).not.toContain("--cursor");
  });

  it("does not blame the cursor for an error we raised ourselves", () => {
    expect(
      toUserFacingError(new Error("Thread not found or not accessible."), "valid_cursor")
    ).toBe("Thread not found or not accessible.");
  });

  it("passes a plain Error through unchanged", () => {
    expect(toUserFacingError(new Error("Thread not found or not accessible."))).toBe(
      "Thread not found or not accessible."
    );
  });

  it("stringifies a non-Error throw", () => {
    expect(toUserFacingError("boom")).toBe("boom");
  });
});

describe("retryOnWriteConflict", () => {
  const conflict = () =>
    new Error(
      '[CONVEX M(artifacts/artifacts:replaceInTaskArtifact)] [Request ID: abc] Server Error\nOptimisticConcurrencyControlFailure: Documents read from or written to the "deltas" table changed while this mutation was being run and on every subsequent retry.'
    );

  it("retries a write conflict until the write goes through", async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn().mockRejectedValueOnce(conflict()).mockRejectedValueOnce(conflict()).mockResolvedValueOnce("ok");
      const result = retryOnWriteConflict(run);
      await vi.runAllTimersAsync();

      await expect(result).resolves.toBe("ok");
      expect(run).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up with a clear busy error that names no Convex internals", async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn().mockRejectedValue(conflict());
      const result = retryOnWriteConflict(run);
      const settled = expect(result).rejects.toThrow("Document busy");
      await vi.runAllTimersAsync();

      await settled;
      await expect(result).rejects.not.toThrow("OptimisticConcurrency");
      expect(run).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rethrows any other error at once", async () => {
    const run = vi.fn().mockRejectedValue(new Error("Artifact not found"));

    await expect(retryOnWriteConflict(run)).rejects.toThrow("Artifact not found");
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("retryOnWriteConflict over the HTTP client", () => {
  it("sends one request per attempt and stops at the bound", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ code: "OptimisticConcurrencyControlFailure", message: 'Documents read from or written to the "deltas" table changed while this mutation was being run and on every subsequent retry.' }),
        { status: 503 }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const http = createConvexHttpClient({ url: "https://example.convex.cloud", apiKey: "sk_user_test" });
      const result = retryOnWriteConflict(() => http.mutation(api.artifacts.artifacts.replaceInTaskArtifact, { artifactId: "a" as never, oldString: "x", newString: "y" }));
      const settled = expect(result).rejects.toThrow("Document busy");
      await vi.runAllTimersAsync();

      await settled;
      expect(fetchMock).toHaveBeenCalledTimes(5);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
