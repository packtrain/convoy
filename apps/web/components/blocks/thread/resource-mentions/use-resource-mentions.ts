"use client";

import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import type { Id } from "@/convex/_generated/dataModel";
import { RESOURCE_MENTION_KINDS } from "@/lib/threads/constants";
import type { ResourceMention, ResourceMentionKind } from "@/lib/threads/mention-links";
import { RESOURCE_KINDS } from "./kinds";

export interface ResourceMentionItem extends ResourceMention {
  /** Muted text after the name: what it is. */
  hint?: string;
  /** Tells it from another item of the same name. */
  distinction?: string;
  color?: string;
  avatarUrl?: string;
  paused?: boolean;
}

/** One kind's list: undefined while it loads, an Error when its query failed, null while no open query searches it. */
type ResourceList = ResourceMentionItem[] | Error | null | undefined;

export type ResourceMentions = ReturnType<typeof useResourceMentions>;

/**
 * The lists of `scope`'s kinds ("all" for every one). The same arguments from every caller, so Convex holds one
 * subscription per list; and a failed query comes back as an Error instead of taking the page down.
 */
export function useResourceLists(projectId: Id<"projects"> | undefined, scope: string | null): Record<string, unknown> {
  const queries = useMemo(
    () =>
      Object.fromEntries(
        RESOURCE_MENTION_KINDS.filter((kind) => scope === "all" || scope === kind).flatMap((kind) => (projectId ? [[kind, { query: RESOURCE_KINDS[kind].query(), args: { projectId } }]] : []))
      ),
    [projectId, scope]
  );
  return useQueries(queries);
}

/** A kind's rows as menu items, by name unless the kind keeps its order; those that share one also say how they differ. */
export function toResourceItems(kind: ResourceMentionKind, rows: readonly Parameters<(typeof RESOURCE_KINDS)[ResourceMentionKind]["details"]>[0][]): ResourceMentionItem[] {
  const count = new Map<string, number>();
  for (const { name } of rows) count.set(name.toLowerCase(), (count.get(name.toLowerCase()) ?? 0) + 1);
  return rows
    .map((row) => ({
      kind,
      id: row._id,
      label: row.name,
      ...RESOURCE_KINDS[kind].details(row),
      // The end of the ID, which the pill's tooltip shows too: copies can share a name, a description and a date.
      ...(count.get(row.name.toLowerCase()) !== 1 && { distinction: [...(row.createdAt === undefined ? [] : [new Date(row.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })]), row._id.slice(-5)].join(" · ") }),
    }))
    .sort((a, b) => (RESOURCE_KINDS[kind].keepsOrder ? 0 : a.label.localeCompare(b.label)));
}

/** The project's agents, people, workflows, automations and Lists for the composer's `@` menu, read only while an open query searches them. */
export function useResourceMentions(projectId: Id<"projects"> | undefined) {
  /** The category an open `@` query searches, "all" for a mixed one, null while closed. */
  const [scope, setScope] = useState<string | null>(null);
  const lists = useResourceLists(projectId, scope);
  return useMemo(() => {
    const read = (kind: ResourceMentionKind): ResourceList => {
      if (!projectId || (scope !== "all" && scope !== kind)) return null;
      const rows = lists[kind];
      return Array.isArray(rows) ? toResourceItems(kind, rows) : (rows as Error | undefined);
    };
    return { items: Object.fromEntries(RESOURCE_MENTION_KINDS.map((kind) => [kind, read(kind)])) as Record<ResourceMentionKind, ResourceList>, setScope };
  }, [projectId, scope, lists]);
}
