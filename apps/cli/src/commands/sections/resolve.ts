import type { Id } from "../../convex/_generated/dataModel.js";
import type { ConvoyClient } from "../../lib/config/index.js";
import { fetchListSections } from "../tasks/hydrate.js";

/** Mirror of the MCP handler's rule: locale-independent, so every machine picks the same section. */
const normalizeSectionName = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** `none` (any case) means No section. */
export const isNoSection = (identifier: string) => normalizeSectionName(identifier) === "none";

/** A section ID or exact name (case-insensitive) among one List's sections, same contract as the MCP handler. */
export function matchSection<T extends { _id: Id<"taskSections">; name: string }>(sections: T[], listRef: string | undefined, identifier: string): T {
  const byId = sections.find((section) => section._id === identifier);
  const matches = byId ? [byId] : sections.filter((section) => normalizeSectionName(section.name) === normalizeSectionName(identifier));
  if (matches.length > 1) {
    throw new Error(`Section "${identifier}" matches ${matches.length} sections: ${matches.map((section) => section._id).join(", ")}. Pass an ID.`);
  }
  if (matches.length === 0) {
    const listOption = listRef ? ` --list ${listRef}` : "";
    throw new Error(`Section "${identifier}" is not in this List. Run 'convoy sections list${listOption}' to see its sections.`);
  }
  return matches[0];
}

/** `matchSection` after reading the List's sections. */
export async function resolveSectionId(
  client: ConvoyClient,
  projectId: Id<"projects">,
  listRef: string | undefined,
  identifier: string
): Promise<{ id: Id<"taskSections">; name: string }> {
  const sections = await fetchListSections(client, projectId, listRef);
  if (!sections) throw new Error("This Convoy server can't look up sections. Update it, or pass --section after it's updated.");
  const { _id, name } = matchSection(sections, listRef, identifier);
  return { id: _id, name };
}
