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

/** "Review PRs · #482" (docs/specs/automations.md#the-thread). */
export function automationThreadTitle(automationName: string, pullRequestNumber: number): string {
  return `${automationName} · #${pullRequestNumber}`;
}

/** The new worktree's branch. The suffix, from the Automation and the event, keeps two runs off one branch. */
export function automationBranchName(
  automation: { _id: string; name: string },
  pullRequest: { number: number; headSha: string },
  eventId: string
): string {
  const fragment = sanitizeBranchFragment(automation.name);
  return `automation/${fragment}-${pullRequest.number}-${pullRequest.headSha.slice(0, 7)}-${idSuffix(`${automation._id}:${eventId}`)}`;
}

/** Four base-36 characters from an FNV-1a hash: an ID's own characters repeat across rows at both ends. */
export function idSuffix(id: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) hash = Math.imul(hash ^ id.charCodeAt(index), 0x01000193);
  return ((hash >>> 0) % 36 ** 4).toString(36).padStart(4, "0");
}
