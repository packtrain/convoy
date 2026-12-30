"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { CliMessageArtifact } from "@/convex/lib/contracts/validators";
import { useDebounce } from "@/hooks/react/use-debounce";
import { useLastResolvedValue } from "@/hooks/react/use-last-resolved-value";

type ArtifactRow = { _id: Id<"artifacts">; name: string; contentType: "markdown" | "html"; visibility?: "private" | "team" };

export interface ArtifactMentionItem {
  artifactId: Id<"artifacts">;
  name: string;
  contentType: "markdown" | "html";
  /** Which list it came from: an attached task's, the project's pins, or the project's own. */
  source: "task" | "pinned" | "project";
  isPrivate: boolean;
  /** Already a pill on the draft. */
  isAttached?: boolean;
}

export type ArtifactMentions = NonNullable<ReturnType<typeof useArtifactMentions>>;

/** The `@` menu's Artifacts section stops here (docs/specs/project-artifacts.md#threads). */
export const MAX_ARTIFACT_MENTION_ROWS = 8;

/** The server searches letter and digit runs only, like the Artifacts page; `@./` has nothing to search. */
const isSearchable = (query: string) => /[\p{L}\p{N}]/u.test(query);

/**
 * Task artifacts, then pins, then project artifacts, each once, whose name contains every query word.
 * Project rows filter too: a previous search's page shows until the next one arrives. Attached rows go
 * last, before the cap, so the highlight starts on a row Enter can attach.
 */
export function buildArtifactMentionItems(
  query: string,
  { task = [], pinned = [], project = [] }: { task?: readonly ArtifactRow[]; pinned?: readonly ArtifactRow[]; project?: readonly ArtifactRow[] },
  attached: ReadonlySet<string> = new Set()
): ArtifactMentionItem[] {
  if (query.trim() !== "" && !isSearchable(query)) return [];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (row: ArtifactRow) => words.every((word) => row.name.toLowerCase().includes(word));
  const seen = new Set<Id<"artifacts">>();
  const items: ArtifactMentionItem[] = [];
  const add = (rows: readonly ArtifactRow[], source: ArtifactMentionItem["source"]) => {
    for (const row of rows) {
      if (seen.has(row._id)) continue;
      seen.add(row._id);
      const isAttached = attached.has(row._id);
      items.push({ artifactId: row._id, name: row.name, contentType: row.contentType, source, isPrivate: row.visibility === "private", isAttached });
    }
  };
  add(task.filter(matches), "task");
  add(pinned.filter(matches), "pinned");
  add(project.filter(matches), "project");
  return [...items.filter((item) => !item.isAttached), ...items.filter((item) => item.isAttached)].slice(0, MAX_ARTIFACT_MENTION_ROWS);
}

/**
 * Artifacts for the composer's `@` menu, subscribed only while the composer
 * reports an `@` query. Null when the composer takes no artifacts.
 */
export function useArtifactMentions({
  projectId,
  organizationId,
  taskIds: [draftTaskId, threadTaskId],
  onSelect,
  attachedIds = [],
}: {
  projectId: Id<"projects"> | undefined;
  organizationId: Id<"organizations">;
  /** The draft's task, then the thread's; a repeat or a gap reads nothing. */
  taskIds: readonly [draft?: Id<"tasks">, thread?: Id<"tasks">];
  onSelect: ((artifact: CliMessageArtifact) => boolean) | undefined;
  attachedIds?: readonly string[];
}) {
  const [query, setQuery] = useState<string | null>(null);
  const active = query !== null && projectId !== undefined && onSelect !== undefined;
  const searchable = query !== null && isSearchable(query);
  const search = useDebounce(searchable ? query.trim() : "", 200);
  const otherTaskId = threadTaskId === draftTaskId ? undefined : threadTaskId;
  const draftTask = useQuery(api.artifacts.artifacts.listTaskArtifactsByTask, active && draftTaskId ? { taskId: draftTaskId } : "skip");
  const threadTask = useQuery(api.artifacts.artifacts.listTaskArtifactsByTask, active && otherTaskId ? { taskId: otherTaskId } : "skip");
  const task = useMemo(() => [...(draftTask ?? []), ...(threadTask ?? [])], [draftTask, threadTask]);
  // The sidebar holds the same subscription, so this adds no reads.
  const pinnedEntries = useQuery(api.artifacts.artifacts.listPinnedArtifactsForOrganization, active ? { organizationId } : "skip");
  const pinned = pinnedEntries?.find((entry) => entry.projectId === projectId)?.artifacts;
  // A string key, so a new array with the same pills keeps the rows.
  const attachedKey = attachedIds.join(",");
  const attached = useMemo(() => new Set(attachedKey.split(",")), [attachedKey]);
  // A search reads up to 200 summaries: skip it when task and pinned rows Enter can attach fill the section, or there's no word to search.
  const sectionFull =
    active && buildArtifactMentionItems(query, { task, pinned }, attached).filter((item) => !item.isAttached).length >= MAX_ARTIFACT_MENTION_ROWS;
  const needsProject = active && !sectionFull && (searchable || query.trim() === "");
  const projectPage = useQuery(
    api.artifacts.artifacts.listProjectArtifacts,
    needsProject ? { projectId, paginationOpts: { numItems: MAX_ARTIFACT_MENTION_ROWS, cursor: null }, ...(search && { search }) } : "skip"
  );
  // A new search keeps the last rows until its own arrive, so the menu doesn't flicker per keystroke.
  const project = useLastResolvedValue({ cacheKey: projectId ? `artifact-mentions:${projectId}` : null, enabled: active, value: projectPage?.page });
  const items = useMemo(
    () => (active ? buildArtifactMentionItems(query, { task, pinned, project }, attached) : []),
    [active, query, task, pinned, project, attached]
  );
  // The section shows for a searchable or empty query: "searching" until every list it needs has answered.
  const pending =
    (draftTaskId !== undefined && draftTask === undefined) ||
    (otherTaskId !== undefined && threadTask === undefined) ||
    pinnedEntries === undefined ||
    (needsProject && (projectPage === undefined || search !== (searchable ? query.trim() : "")));
  const status: "searching" | "done" | null = !active || (!needsProject && !sectionFull) ? null : pending ? "searching" : "done";
  return useMemo(() => (onSelect ? { items, status, setQuery, select: onSelect } : null), [items, status, onSelect]);
}
