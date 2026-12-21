import type { Infer } from "convex/values";
import type { Attribution } from "../../../lib/contracts/attribution";
import type { changeDetailsValidator, eventTypeValidator } from "./validators";

type EventType = Infer<typeof eventTypeValidator>;
type ChangeDetails = Infer<typeof changeDetailsValidator>;

/**
 * Editing burst window: a same-actor repeat on the same subject inside it reuses
 * the existing row (docs/specs/task-activity-log.md#coalescing).
 */
export const ACTIVITY_COALESCE_WINDOW_MS = 5 * 60 * 1000;

/**
 * What a coalescible row is "about", or null if the event never coalesces. Two
 * rows collapse only when their subjects match, so edits to two different
 * artifacts stay separate rows even inside one burst.
 */
export function coalesceSubject(
  eventType: EventType,
  changeDetails: ChangeDetails | undefined
): string | null {
  switch (eventType) {
    // Whole-task fields: one subject each, and neither row renders a value.
    case "description_edited":
    case "name_edited":
      return eventType;
    // Per artifact; file names repeat, and the row renders the name, so a rename ends the burst.
    case "artifact_updated":
      return changeDetails?.type === "artifact" ? `artifact_updated:${changeDetails.artifactId}:${changeDetails.fileName}` : null;
    default:
      return null;
  }
}

/** One writer: the member alone, or one run of their agent (docs/specs/agent-attribution.md#display). */
export function isSameWriter(a: Attribution | undefined, b: Attribution | undefined): boolean {
  return writerKey(a) === writerKey(b);
}

function writerKey(attribution: Attribution | undefined): string {
  if (!attribution) return "member";
  if (attribution.kind === "automation") return `automation:${attribution.automationId}`;
  return attribution.kind === "thread" ? `thread:${attribution.messageId}` : `mcpClient:${attribution.clientName ?? ""}`;
}
