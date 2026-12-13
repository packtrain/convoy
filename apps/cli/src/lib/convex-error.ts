import { ConvexError } from "convex/values";

/**
 * The Convex client's own transport frame, prepended to every server-side
 * failure. Stable across deployments, unlike the message it wraps: production
 * redacts a plain `Error`'s text to "Server Error".
 */
const TRANSPORT_FRAME = "[CONVEX ";

/**
 * A caught error's user-facing message, with Convex's transport noise removed.
 *
 * A failed query rejects with the `[CONVEX Q(path)] ... Called by client`
 * stacktrace in `message`; a `ConvexError`'s clean text is in `data`. Mirrors
 * `getErrorMessage` in `apps/web/lib/errors.ts` — this package cannot import it.
 *
 * `cursor` is the caller's `--cursor`, if any. Convex raises an undeserializable
 * cursor as a plain `Error` from inside `.paginate()`, whose text production
 * redacts, so the cursor is named as the likely cause rather than matched on.
 */
export function toUserFacingError(error: unknown, cursor?: string): string {
  if (error instanceof ConvexError) {
    return typeof error.data === "string" ? error.data : error.message;
  }

  if (!(error instanceof Error)) {
    return String(error);
  }

  // Only a server-side failure carries the frame; anything we threw ourselves
  // (a missing thread, a bad --limit) already reads correctly.
  if (cursor !== undefined && error.message.includes(TRANSPORT_FRAME)) {
    return `${error.message}\nThis often means --cursor is no longer valid. Re-run without --cursor to start from the first page.`;
  }

  return error.message;
}

// Backoff between attempts; each attempt already carries Convex's own quick retries.
const CONFLICT_RETRY_DELAYS_MS = [250, 500, 1000, 2000];

/**
 * Runs a synced-doc write again while concurrent typing in the browser makes it fail OCC.
 * Mirrors `retryOnWriteConflict` in `apps/web/convex/lib/collaboration/sync.ts`.
 */
export async function retryOnWriteConflict<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (!isWriteConflict(error)) throw error;
      if (attempt === CONFLICT_RETRY_DELAYS_MS.length) {
        throw new Error("Document busy: people kept editing it during this write, so it was not applied. Retry in a few seconds.");
      }
      await new Promise((resolve) => setTimeout(resolve, CONFLICT_RETRY_DELAYS_MS[attempt]));
    }
  }
}

function isWriteConflict(error: unknown) {
  return error instanceof Error && /OptimisticConcurrencyControlFailure|changed while this mutation was being run/.test(error.message);
}
