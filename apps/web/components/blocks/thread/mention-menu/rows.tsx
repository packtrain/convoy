import { AgentAvatar } from "@/components/blocks/agents/agent-avatar";
import { TaskListIcon } from "@/components/blocks/project/task-lists/task-list-identity";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { ResourceMentionKind } from "@/lib/threads/mention-links";
import { cn, getInitials } from "@/lib/utils";
import { RESOURCE_KINDS, type ResourceMentionItem } from "../resource-mentions";
import type { MentionNote } from "./categories";

/** Rows of one list in a mixed menu; its own filter lists them all. */
export const MIXED_LIST_ROWS = 8;

/** How well a name answers a lowercase query, best first: the whole name, its start, a word's start, inside a word; -1 for no match. */
function rankName(name: string, query: string): number {
  const text = name.toLowerCase();
  if (text === query) return 0;
  if (text.startsWith(query)) return 1;
  let at = text.indexOf(query);
  if (at === -1) return -1;
  while (at !== -1 && /[\p{L}\p{N}]/u.test(text[at - 1])) at = text.indexOf(query, at + 1);
  return at === -1 ? 3 : 2;
}

/** The items a query matches by any of their names, best first, and the first one's rank. `insideWords` keeps a match that starts inside a word. */
export function searchByName<T>(items: readonly T[], query: string, namesOf: (item: T) => string[], { insideWords }: { insideWords: boolean }): { matches: T[]; rank?: number } {
  const needle = query.toLowerCase();
  const ranked = items
    .map((item) => ({ item, rank: Math.min(...namesOf(item).map((name) => rankName(name, needle)).filter((rank) => rank !== -1)) }))
    .filter(({ rank }) => rank < (insideWords ? 4 : 3))
    .sort((a, b) => a.rank - b.rank);
  return { matches: ranked.map(({ item }) => item), rank: ranked[0]?.rank };
}

/** What a list without rows says: it is loading, or its query failed. */
export function pendingNote(list: Error | undefined, plural: string): MentionNote {
  return list ? { text: `Couldn't load ${plural}`, searching: false } : { text: `Loading ${plural}…`, searching: true };
}

export function RowText({ name, nameClassName = "text-foreground", hint }: { name: string; nameClassName?: string; hint?: string }) {
  return (
    <span className="min-w-0 flex-1 truncate">
      <span className={cn("font-medium", nameClassName)}>{name}</span>
      {hint ? <span className="ml-2 text-muted-foreground">{hint}</span> : null}
    </span>
  );
}

/** An agent's or person's avatar, a List's circle, else the kind's icon in the item's color. */
export function ResourceIcon({ kind, item: { id, label, color, avatarUrl } }: { kind: ResourceMentionKind; item: ResourceMentionItem }) {
  if (kind === "agent") {
    return (
      <span aria-hidden className="flex shrink-0">
        <AgentAvatar name={label} color={color ?? ""} size="xs" className="size-4" />
      </span>
    );
  }
  if (kind === "person") {
    return (
      <Avatar aria-hidden className="size-4">
        <AvatarImage src={avatarUrl} alt="" />
        <AvatarFallback className="text-[8px]">{getInitials(label)}</AvatarFallback>
      </Avatar>
    );
  }
  if (kind === "list") return <TaskListIcon id={id} color={color} className="size-4" />;
  const { icon: Icon } = RESOURCE_KINDS[kind];
  return <Icon className="size-4 shrink-0" style={color ? { color } : undefined} />;
}
