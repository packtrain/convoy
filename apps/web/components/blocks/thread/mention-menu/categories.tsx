import type { ReactElement, ReactNode } from "react";
import type { JSONContent } from "@tiptap/react";
import type { FileUIPart } from "ai";
import { Cpu, File as FileIcon, FileText, Paperclip, Sparkles, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { CLI_TYPE_MAP, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { attrsFromCommand, type SkillCatalogItem } from "@/lib/slash-commands/composer";
import { getFileIcon } from "@/lib/tasks/files";
import { mentionLinkNode, type ModelMention, type ResourceMentionKind } from "@/lib/threads/mention-links";
import { matchModelMentions } from "@/lib/threads/model-mentions";
import { ArtifactMentionRow, type ArtifactMentions } from "../artifact-mentions";
import { AttachmentReferencePreview } from "../attachment-references";
import { RESOURCE_KINDS, type ResourceMentions } from "../resource-mentions";
import { MIXED_LIST_ROWS, pendingNote, ResourceIcon, RowText, searchByName } from "./rows";
import { SETTING_CATEGORIES, type ThreadSettingControls, type ThreadSettingKey } from "./settings";

/** The project's Skills, undefined while they load. */
export interface SkillMentions {
  items: readonly SkillCatalogItem[] | undefined;
}

/** What the composer has to search; a category reads only its own part. */
export interface MentionSources {
  attachments: readonly (FileUIPart & { id: string })[];
  /** Whether the message can take files; those it has can be mentioned either way. */
  acceptsFiles: boolean;
  artifacts: ArtifactMentions | null;
  /** Null without a working directory. */
  files: { isOnline: boolean; isLoading: boolean; paths: readonly string[] } | null;
  models: readonly ModelMention[];
  resources: ResourceMentions | null;
  /** Null without a project. */
  skills: SkillMentions | null;
  /** What `@@` can change; null while the composer's controls are disabled. */
  settings: ThreadSettingControls | null;
}

export interface MentionRow {
  /** Identity across searches: a choice follows its row when rows arrive or reorder. */
  key: string;
  content: ReactNode;
  /** The setting's value now, where an empty `@@` search starts. */
  current?: boolean;
  /** Wraps the row's button, for a hover preview. */
  wrap?: (button: ReactElement) => ReactElement;
  /** What picking it does: insert a pill (null refuses), change a thread setting, or search one category. */
  pick:
    | { type: "insert"; node: () => JSONContent | null }
    | { type: "set"; set: (controls: ThreadSettingControls) => void }
    | { type: "category"; token: string };
}

export interface MentionNote {
  text: string;
  searching: boolean;
  /** The search answered with nothing, rather than failed. */
  empty?: boolean;
}

interface MentionResults {
  rows: MentionRow[];
  /** How well the first row matches, lower is better: orders the sections of a mixed `@@` search. */
  rank?: number;
  /** Shown while there are no rows. Without one, a mixed list leaves the section out. */
  note?: MentionNote;
}

export interface MentionSection extends MentionResults {
  key: string;
  /** Its heading; none where the one section only says that nothing matched. */
  label?: string;
  /** What to type to search this section alone. */
  shortcut?: string;
}

type MentionSearch = { sources: MentionSources; query: string; scoped: boolean };

export type MentionCategoryKey = "model" | "file" | "attachment" | "artifact" | "skill" | ResourceMentionKind;

export interface MentionCategory {
  key: MentionCategoryKey | ThreadSettingKey;
  label: string;
  prefix: string;
  alias?: string;
  icon: LucideIcon;
  search: (search: MentionSearch) => MentionResults;
}

/** `rank` is the place in a mixed `@` list. */
type RankedCategory = MentionCategory & { rank: number };

/** A project list by name: null without a project, undefined while it loads, an Error when its query failed. */
function searchList<T>(items: readonly T[] | Error | null | undefined, plural: string, { query, scoped }: MentionSearch, nameOf: (item: T) => string, toRow: (item: T) => MentionRow): MentionResults {
  if (items === null) return { rows: [], ...(scoped ? { note: { text: `Open a workspace to mention its ${plural}`, searching: false } } : {}) };
  if (items === undefined || items instanceof Error) return { rows: [], note: pendingNote(items, plural) };
  // These rows sit above the files, so a mixed list leaves out matches inside a word.
  const { matches } = searchByName(items, query, (item) => [nameOf(item)], { insideWords: scoped });
  return { rows: (scoped ? matches : matches.slice(0, MIXED_LIST_ROWS)).map(toRow) };
}

function resourceCategory(kind: ResourceMentionKind, { alias, rank }: Pick<RankedCategory, "alias" | "rank">): RankedCategory {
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
        (item) => ({
          key: `${kind}:${item.id}`,
          content: (
            <>
              <ResourceIcon kind={kind} item={item} />
              <RowText name={item.label} hint={item.hint} />
              {item.distinction ? <span className="shrink-0 text-xs text-muted-foreground">{item.distinction}</span> : null}
              {item.paused ? (
                <Badge variant="outline" className="shrink-0">
                  Paused
                </Badge>
              ) : null}
            </>
          ),
          pick: { type: "insert", node: () => mentionLinkNode({ type: "resource", mention: { kind, id: item.id, label: item.label } }) },
        })
      ),
  };
}

const hasAttachments = ({ acceptsFiles, attachments }: MentionSources) => acceptsFiles || attachments.length > 0;

/** Every `@` category, in filter order. Adding one here gives it a filter, both prefixes, a section and keyboard selection. */
export const MENTION_CATEGORIES: readonly RankedCategory[] = [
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
              <RowText name={skill.displayLabel} nameClassName="text-violet-600 dark:text-violet-400" hint={skill.description} />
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
    rank: 10,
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
    rank: 9,
    search: ({ sources: { files }, scoped }) => {
      if (!files?.isOnline) {
        const text = files ? "Can't search files while the CLI is offline" : "Choose a working directory to search its files";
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
        note: files.isLoading ? { text: "Searching files…", searching: true } : { text: "No files found", searching: false, empty: true },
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
    search: ({ sources, query, scoped }) => ({
      ...(scoped && !hasAttachments(sources) ? { note: { text: "This message can't take attachments", searching: false } } : {}),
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
            ? { note: { text: "No artifacts found", searching: false, empty: true } }
            : {}),
      };
    },
  },
  resourceCategory("workflow", { alias: "w", rank: 6 }),
  resourceCategory("automation", { alias: "au", rank: 7 }),
  resourceCategory("list", { alias: "l", rank: 8 }),
];

const MIXED_ORDER = [...MENTION_CATEGORIES].sort((a, b) => a.rank - b.rank);

/** `@` mentions; `@@` changes the thread's settings. */
type MentionTrigger = "@" | "@@";

/** What a token searches: one category after a known `prefix:`, else every one its trigger has. */
export interface MentionQuery {
  trigger: MentionTrigger;
  category: MentionCategory | null;
  query: string;
}

/** `text` is the token after its first `@`, so a second one leads it. An unknown prefix is part of the query. */
export function parseMentionQuery(text: string): MentionQuery {
  const trigger = text.startsWith("@") ? "@@" : "@";
  const rest = text.slice(trigger.length - 1);
  const colon = rest.indexOf(":");
  const prefix = rest.slice(0, colon).toLowerCase();
  const categories: readonly MentionCategory[] = trigger === "@@" ? SETTING_CATEGORIES : MENTION_CATEGORIES;
  const category = colon > 0 ? categories.find((item) => item.prefix === prefix || item.alias === prefix) : undefined;
  return category ? { trigger, category, query: rest.slice(colon + 1) } : { trigger, category: null, query: rest };
}

/** What a token asks each source: `scope` is the one resource list it reads or "all", null without a token. */
export function mentionSearch(text: string | null, settings: ThreadSettingControls | null = null) {
  const parsed = text === null ? null : parseMentionQuery(text);
  const mention = parsed?.trigger === "@" ? parsed : null;
  // Of the settings, only workflows come from a list the composer doesn't hold.
  const readsWorkflows = parsed?.trigger === "@@" && Boolean(settings?.workflow) && (parsed.category === null || parsed.category.key === "workflow");
  return {
    scope: mention ? (mention.category?.key ?? ("all" as const)) : readsWorkflows ? ("workflow" as const) : null,
    /** The query one `@` category answers, or null while the token doesn't search it. */
    queryFor: (key: MentionCategoryKey): string | null => (mention && (mention.category === null || mention.category.key === key) ? mention.query : null),
  };
}

/** The token that searches `category` for `query`. */
export function mentionToken(trigger: MentionTrigger, category: MentionCategory | null, query: string): string {
  return category ? `${trigger}${category.prefix}:${query}` : `${trigger}${query}`;
}

/** A category's section heading, with the shortest token that opens it. */
function sectionHeading(trigger: MentionTrigger, { key, label, prefix, alias }: MentionCategory) {
  return { key, label, shortcut: `${trigger}${alias ?? prefix}:` };
}

function matchCategories(trigger: MentionTrigger, categories: readonly MentionCategory[], query: string): MentionRow[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  return categories
    .filter((item) => [item.prefix, item.alias, item.label.toLowerCase()].some((name) => name?.startsWith(needle)))
    .map((category) => ({
      key: `category:${category.key}`,
      content: (
        <>
          <category.icon className="size-4 shrink-0" />
          <RowText name={category.label} />
          <span className="shrink-0 font-mono text-xs text-muted-foreground">
            {mentionToken(trigger, category, "")}
            {category.alias ? <> <span className="ml-1">{`${trigger}${category.alias}:`}</span></> : null}
          </span>
        </>
      ),
      pick: { type: "category", token: mentionToken(trigger, category, "") },
    }));
}

export interface MentionMenuModel extends MentionQuery {
  /** The categories its filter row offers. */
  filters: readonly MentionCategory[];
  /** Matching categories first, then results. */
  sections: MentionSection[];
}

/** Rows per kind of a menu without a query, so more kinds are in sight. */
const BARE_ROWS = 4;

/** A bare menu's rows, with the setting's current value among them. */
function bareRows(rows: MentionRow[]): MentionRow[] {
  return [...rows].sort((a, b) => Number(b.current ?? false) - Number(a.current ?? false)).slice(0, BARE_ROWS);
}

/** Whether an `@` filter could ever have rows. */
function hasSource({ key }: MentionCategory, sources: MentionSources): boolean {
  if (key === "artifact") return sources.artifacts !== null;
  return key !== "attachment" || hasAttachments(sources);
}

/** The menu for a token, or null when nothing applies and it stays plain text. Rendering and the keyboard both read it. */
export function buildMentionMenu(sources: MentionSources, text: string): MentionMenuModel | null {
  const parsed = parseMentionQuery(text);
  const { trigger, category, query } = parsed;
  const configures = trigger === "@@";
  // Only the settings this composer can change; none while its controls are disabled.
  const filters = configures ? SETTING_CATEGORIES.filter((item) => sources.settings?.[item.key]) : MENTION_CATEGORIES.filter((item) => hasSource(item, sources));
  if (filters.length === 0) return null;
  if (category) {
    const { rows, note } = category.search({ sources, query, scoped: true });
    // A second word that finds nothing belongs to the message.
    if (query.includes(" ") && rows.length === 0 && !note?.searching) return null;
    const empty = note ?? { text: `No ${category.label.toLowerCase()} found`, searching: false };
    return { ...parsed, filters, sections: [{ ...sectionHeading(trigger, category), rows, note: empty }] };
  }
  const categories = matchCategories(trigger, filters, query);
  const results: MentionSection[] = (configures ? filters : MIXED_ORDER)
    .map((item) => ({ ...sectionHeading(trigger, item), ...item.search({ sources, query, scoped: false }) }))
    .filter((section) => section.rows.length > 0 || section.note)
    .map((section) => (query ? section : { ...section, rows: bareRows(section.rows) }));
  // The best match leads, whichever setting it is; a list still loading could hold it, so it holds Enter too.
  const rankOf = ({ rank, note }: MentionSection) => rank ?? (note?.searching ? 0 : Infinity);
  if (configures && query) results.sort((a, b) => rankOf(a) - rankOf(b) || 0);
  const sections: MentionSection[] = [...(categories.length > 0 ? [{ key: "category", label: "Search in", rows: categories }] : []), ...results];
  if (query && sections.length > 0 && sections.every(({ rows, note }) => rows.length === 0 && note?.empty)) {
    return { ...parsed, filters, sections: [{ key: "none", rows: [], note: { text: "No results found", searching: false } }] };
  }
  // A mistyped setting says so rather than going out with the message.
  if (configures && sections.length === 0) sections.push({ key: "setting", rows: [], note: { text: "No settings found", searching: false } });
  return sections.length > 0 ? { ...parsed, filters, sections } : null;
}
