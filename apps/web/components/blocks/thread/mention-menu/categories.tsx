import type { ReactElement, ReactNode } from "react";
import type { JSONContent } from "@tiptap/react";
import type { FileUIPart } from "ai";
import { Cpu, File as FileIcon, FileText, Paperclip, Sparkles, type LucideIcon } from "lucide-react";
import { AgentAvatar } from "@/components/blocks/agents/agent-avatar";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { CLI_TYPE_MAP, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { attrsFromCommand, type SkillCatalogItem } from "@/lib/slash-commands/composer";
import { getFileIcon } from "@/lib/tasks/files";
import { mentionLinkNode, type ModelMention, type ResourceMentionKind } from "@/lib/threads/mention-links";
import { matchModelMentions } from "@/lib/threads/model-mentions";
import { getInitials } from "@/lib/utils";
import { ArtifactMentionRow, type ArtifactMentions } from "../artifact-mentions";
import { AttachmentReferencePreview } from "../attachment-references";
import { RESOURCE_KINDS, type ResourceMentions } from "../resource-mentions";

/** The project's Skills, undefined while they load. */
export interface SkillMentions {
  items: readonly SkillCatalogItem[] | undefined;
}

/** What the composer has to search; a category reads only its own part. */
export interface MentionSources {
  attachments: readonly (FileUIPart & { id: string })[];
  artifacts: ArtifactMentions | null;
  /** Null without a working directory. */
  files: { isOnline: boolean; isLoading: boolean; paths: readonly string[] } | null;
  models: readonly ModelMention[];
  resources: ResourceMentions | null;
  /** Null without a project. */
  skills: SkillMentions | null;
}

export interface MentionRow {
  /** Identity across searches: a choice follows its row when rows arrive or reorder. */
  key: string;
  content: ReactNode;
  /** Wraps the row's button, for a hover preview. */
  wrap?: (button: ReactElement) => ReactElement;
  /** What picking it does: insert a pill (null refuses), or search one category. */
  pick: { type: "insert"; node: () => JSONContent | null } | { type: "category"; category: MentionCategory };
}

interface MentionResults {
  rows: MentionRow[];
  /** Shown while there are no rows. Without one, a mixed list leaves the section out. */
  note?: { text: string; searching: boolean };
}

export interface MentionSection extends MentionResults {
  key: string;
  label: string;
}

type MentionSearch = { sources: MentionSources; query: string; scoped: boolean };

export type MentionCategoryKey = "model" | "file" | "attachment" | "artifact" | "skill" | ResourceMentionKind;

export interface MentionCategory {
  key: MentionCategoryKey;
  label: string;
  prefix: string;
  alias: string;
  icon: LucideIcon;
  /** Place in a mixed list. */
  rank: number;
  search: (search: MentionSearch) => MentionResults;
}

/** Rows of one project list in a mixed menu; its own filter lists them all. */
const MIXED_LIST_ROWS = 8;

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

/** A project list by name: null without a project, undefined while it loads, an Error when its query failed. */
function searchList<T>(items: readonly T[] | Error | null | undefined, plural: string, { query, scoped }: MentionSearch, nameOf: (item: T) => string, toRow: (item: T) => MentionRow): MentionResults {
  if (items === null) return { rows: [], ...(scoped ? { note: { text: `Open a project to mention its ${plural}`, searching: false } } : {}) };
  if (items === undefined) return { rows: [], note: { text: `Loading ${plural}…`, searching: true } };
  if (items instanceof Error) return { rows: [], note: { text: `Couldn't load ${plural}`, searching: false } };
  const needle = query.toLowerCase();
  // These rows sit above the files, so a mixed list leaves out matches inside a word.
  const matches = items
    .map((item) => ({ item, rank: rankName(nameOf(item), needle) }))
    .filter(({ rank }) => rank !== -1 && (scoped || rank < 3))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
  return { rows: (scoped ? matches : matches.slice(0, MIXED_LIST_ROWS)).map(toRow) };
}

function resourceCategory(kind: ResourceMentionKind, { alias, rank }: Pick<MentionCategory, "alias" | "rank">): MentionCategory {
  const { plural: label, icon: Icon } = RESOURCE_KINDS[kind];
  return {
    key: kind,
    label,
    prefix: kind,
    alias,
    icon: Icon,
    rank,
    search: (search) =>
      searchList(
        search.sources.resources ? search.sources.resources.items[kind] : null,
        label.toLowerCase(),
        search,
        (item) => item.label,
        ({ id, label: name, hint, distinction, color, avatarUrl, paused }) => ({
          key: `${kind}:${id}`,
          content: (
            <>
              {kind === "agent" ? (
                <span aria-hidden className="flex shrink-0">
                  <AgentAvatar name={name} color={color ?? ""} size="xs" className="size-4" />
                </span>
              ) : kind === "person" ? (
                <Avatar aria-hidden className="size-4">
                  <AvatarImage src={avatarUrl} alt="" />
                  <AvatarFallback className="text-[8px]">{getInitials(name)}</AvatarFallback>
                </Avatar>
              ) : (
                <Icon className="size-4 shrink-0" style={color ? { color } : undefined} />
              )}
              <RowText name={name} hint={hint} />
              {distinction ? <span className="shrink-0 text-xs text-muted-foreground">{distinction}</span> : null}
              {paused ? (
                <Badge variant="outline" className="shrink-0">
                  Paused
                </Badge>
              ) : null}
            </>
          ),
          pick: { type: "insert", node: () => mentionLinkNode({ type: "resource", mention: { kind, id, label: name } }) },
        })
      ),
  };
}

function RowText({ name, hint }: { name: string; hint?: string }) {
  return (
    <span className="min-w-0 flex-1 truncate">
      <span className="font-medium text-foreground">{name}</span>
      {hint ? <span className="ml-2 text-muted-foreground">{hint}</span> : null}
    </span>
  );
}

/** Every `@` category, in filter order. Adding one here gives it a filter, both prefixes, a section and keyboard selection. */
export const MENTION_CATEGORIES: readonly MentionCategory[] = [
  resourceCategory("agent", { alias: "a", rank: 3 }),
  resourceCategory("person", { alias: "p", rank: 4 }),
  {
    key: "skill",
    label: "Skills",
    prefix: "skill",
    alias: "s",
    icon: Sparkles,
    rank: 5,
    search: (search) =>
      searchList(
        search.sources.skills ? search.sources.skills.items : null,
        "skills",
        search,
        (skill) => skill.key,
        (skill) => ({
          key: `skill:${skill.id}`,
          content: (
            <>
              <Sparkles className="size-4 shrink-0 text-violet-600 dark:text-violet-400" />
              <RowText name={skill.displayLabel} hint={skill.description} />
            </>
          ),
          // The `/` menu's pill, so the send check and the agent's wording are the same (docs/specs/skills.md#composer-mentions).
          pick: { type: "insert", node: () => ({ type: "slashCommand", attrs: { ...attrsFromCommand(skill) } }) },
        })
      ),
  },
  {
    key: "model",
    label: "Models",
    prefix: "model",
    alias: "m",
    icon: Cpu,
    rank: 9,
    search: ({ sources, query }) => ({
      rows: matchModelMentions(sources.models, query).map((mention) => ({
        key: `model:${mention.runtime}/${mention.model}`,
        content: (
          <>
            {renderCliIcon(mention.runtime, "size-4 shrink-0")}
            <RowText name={mention.label} hint={CLI_TYPE_MAP[mention.runtime]} />
          </>
        ),
        pick: { type: "insert", node: () => mentionLinkNode({ type: "model", mention }) },
      })),
    }),
  },
  {
    key: "file",
    label: "Files",
    prefix: "file",
    alias: "f",
    icon: FileIcon,
    rank: 8,
    search: ({ sources: { files }, scoped }) => {
      if (!files?.isOnline) {
        const text = files ? "Can't search files while the agent is offline" : "Choose a working directory to search its files";
        return { rows: [], ...(scoped ? { note: { text, searching: false } } : {}) };
      }
      return {
        rows: files.paths.map((path) => {
          const base = path.slice(path.lastIndexOf("/") + 1);
          return {
            key: `file:${path}`,
            content: (
              <>
                <FileIcon className="size-4 shrink-0" />
                <RowText name={base} hint={path.slice(0, path.length - base.length)} />
              </>
            ),
            pick: { type: "insert", node: () => ({ type: "fileMention", attrs: { type: "file-mention", path } }) },
          };
        }),
        // Shown from the first keystroke, so arriving rows don't shift the menu.
        note: files.isLoading ? { text: "Searching files…", searching: true } : { text: "No files found", searching: false },
      };
    },
  },
  {
    key: "attachment",
    label: "Attachments",
    prefix: "attachment",
    alias: "att",
    icon: Paperclip,
    rank: 1,
    search: ({ sources, query }) => ({
      rows: sources.attachments
        .map((file) => ({ file, name: file.filename ?? "attachment" }))
        .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
        .map(({ file, name }) => {
          const Icon = getFileIcon(file.mediaType);
          return {
            key: `attachment:${file.id}`,
            content: (
              <>
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{name}</span>
              </>
            ),
            wrap: (button) => <AttachmentReferencePreview file={file}>{button}</AttachmentReferencePreview>,
            pick: { type: "insert", node: () => ({ type: "fileMention", attrs: { kind: "attachment", attachmentId: file.id, path: name } }) },
          };
        }),
    }),
  },
  {
    key: "artifact",
    label: "Artifacts",
    prefix: "artifact",
    alias: "art",
    icon: FileText,
    rank: 2,
    search: ({ sources: { artifacts }, scoped }) => {
      if (!artifacts) return { rows: [], ...(scoped ? { note: { text: "This message can't take artifacts", searching: false } } : {}) };
      return {
        rows: artifacts.items.map((item) => ({
          key: `artifact:${item.artifactId}`,
          content: <ArtifactMentionRow item={item} />,
          // The composer also attaches it by ID, and refuses past its limit.
          pick: {
            type: "insert",
            node: () => (artifacts.select({ artifactId: item.artifactId, name: item.name }) ? { type: "fileMention", attrs: { type: "file-mention", path: item.name } } : null),
          },
        })),
        ...(artifacts.status === "searching"
          ? { note: { text: "Searching artifacts…", searching: true } }
          : artifacts.status === "done"
            ? { note: { text: "No artifacts found", searching: false } }
            : {}),
      };
    },
  },
  resourceCategory("workflow", { alias: "w", rank: 6 }),
  resourceCategory("automation", { alias: "au", rank: 7 }),
];

const MIXED_ORDER = [...MENTION_CATEGORIES].sort((a, b) => a.rank - b.rank);

/** What an `@` token searches: one category after a known `prefix:`, else every one of them. */
export interface MentionQuery {
  category: MentionCategory | null;
  query: string;
}

/** `text` is the token after `@`. An unknown prefix is part of the query. */
export function parseMentionQuery(text: string): MentionQuery {
  const colon = text.indexOf(":");
  const prefix = text.slice(0, colon).toLowerCase();
  const category = colon > 0 ? MENTION_CATEGORIES.find((item) => item.prefix === prefix || item.alias === prefix) : undefined;
  return category ? { category, query: text.slice(colon + 1) } : { category: null, query: text };
}

/** What a token asks each source: `scope` is the one category it searches or "all", null without a token. */
export function mentionSearch(text: string | null) {
  const parsed = text === null ? null : parseMentionQuery(text);
  return {
    scope: parsed && (parsed.category?.key ?? ("all" as const)),
    /** The query one category answers, or null while the token doesn't search it. */
    queryFor: (key: MentionCategoryKey): string | null => (parsed && (parsed.category === null || parsed.category.key === key) ? parsed.query : null),
  };
}

/** The `@token` text that searches `category` for `query`. */
export function mentionToken(category: MentionCategory | null, query: string): string {
  return category ? `@${category.prefix}:${query}` : `@${query}`;
}

function matchCategories(query: string): MentionRow[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  return MENTION_CATEGORIES.filter((item) => [item.prefix, item.alias, item.label.toLowerCase()].some((name) => name.startsWith(needle))).map((category) => ({
    key: `category:${category.key}`,
    content: (
      <>
        <category.icon className="size-4 shrink-0" />
        <RowText name={category.label} />
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          @{category.prefix}: <span className="ml-1">@{category.alias}:</span>
        </span>
      </>
    ),
    pick: { type: "category", category },
  }));
}

export interface MentionMenuModel extends MentionQuery {
  /** Matching categories first, then results. */
  sections: MentionSection[];
}

/** The menu for a token, or null when nothing applies and `@` stays plain text. Rendering and the keyboard both read it. */
export function buildMentionMenu(sources: MentionSources, text: string): MentionMenuModel | null {
  const { category, query } = parseMentionQuery(text);
  if (category) {
    const { rows, note } = category.search({ sources, query, scoped: true });
    const empty = note ?? { text: `No ${category.label.toLowerCase()} found`, searching: false };
    return { category, query, sections: [{ key: category.key, label: category.label, rows, note: empty }] };
  }
  const categories = matchCategories(query);
  const sections: MentionSection[] = [
    ...(categories.length > 0 ? [{ key: "category", label: "Search in", rows: categories }] : []),
    ...MIXED_ORDER.map((item) => ({ key: item.key, label: item.label, ...item.search({ sources, query, scoped: false }) })).filter(
      (section) => section.rows.length > 0 || section.note
    ),
  ];
  return sections.length > 0 ? { category, query, sections } : null;
}
