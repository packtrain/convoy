import { sanitizeBranchFragment } from "@/lib/threads/worktree-branches";
import { MAX_AUTOMATION_NAME_LENGTH } from "./constants";
import { errors } from "../errors";
import { ensure } from "../../lib/shared/ensure";

/** Trimmed, with inner whitespace collapsed. */
export function normalizeAutomationName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  ensure(name).notEq("", errors.AUTOMATION_NAME_REQUIRED);
  ensure(name.length).lte(MAX_AUTOMATION_NAME_LENGTH, errors.automationNameTooLong(MAX_AUTOMATION_NAME_LENGTH));
  return name;
}

/** "Review PRs · #482", "Triage · OS-1204" (docs/specs/automations.md#the-thread). */
export function automationThreadTitle(automationName: string, about: string): string {
  return `${automationName} · ${about}`;
}

/** The new worktree's branch: the Automation's name, what the event is about, and a suffix from the Automation and the event that keeps two runs off one branch. */
export function automationBranchName(automation: { _id: string; name: string }, parts: readonly string[], eventId: string): string {
  const fragment = sanitizeBranchFragment(automation.name);
  return `automation/${[fragment, ...parts, idSuffix(`${automation._id}:${eventId}`)].join("-")}`;
}

/** Four base-36 characters from an FNV-1a hash: an ID's own characters repeat across rows at both ends. */
export function idSuffix(id: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  return ((hash >>> 0) % 36 ** 4).toString(36).padStart(4, "0");
}
