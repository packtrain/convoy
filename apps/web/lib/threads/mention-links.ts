import { isSupportedCliModel } from "@/convex/cli/lib/runtimes/registry";
import { isRecord } from "@/lib/type-guards";
import { MENTION_LINK_PATTERN, RESOURCE_MENTION_KINDS } from "./constants";

// The wire format of composer mentions (docs/specs/cli-composer-file-mentions.md#wire-format). Convex titles threads with it, so no UI imports.

export const MODEL_MENTION_RUNTIMES = ["claude-code", "codex", "antigravity"] as const;
export type ModelMentionRuntime = (typeof MODEL_MENTION_RUNTIMES)[number];

export interface ModelMention {
  runtime: ModelMentionRuntime;
  /** The `--cli-model` value `convoy threads create` takes. */
  model: string;
  label: string;
}

export type ResourceMentionKind = (typeof RESOURCE_MENTION_KINDS)[number];

/** A reference to a project agent, member, workflow, automation or List; it runs, assigns and notifies nothing. */
export interface ResourceMention {
  kind: ResourceMentionKind;
  id: string;
  label: string;
}

type MentionLink = { type: "model"; mention: ModelMention } | { type: "resource"; mention: ResourceMention };
export type MentionLinkPart = { type: "text"; value: string } | MentionLink;

/** A name as a link can carry it: one line, no brackets. */
function cleanLabel(name: string): string {
  return name.replace(/[[\]]/g, "").replace(/\s+/g, " ").trim();
}

/** The label if there is one to show; without it a pill would hide what it stands for. */
function toLabel(value: unknown): string | null {
  return (typeof value === "string" && cleanLabel(value)) || null;
}

/** Attributes of an editor node, pasted HTML or a link back to a mention; null unless they name one. The ID reaches the prompt unseen, so only a Convex ID or a system List's key passes. */
export function toResourceMention(attrs: unknown): ResourceMention | null {
  if (!isRecord(attrs)) return null;
  const kind = RESOURCE_MENTION_KINDS.find((item) => item === attrs.kind);
  const label = toLabel(attrs.label);
  return kind && label && typeof attrs.id === "string" && /^[a-z0-9]+$/.test(attrs.id) ? { kind, id: attrs.id, label } : null;
}

/** The same for a model; its slug must be one the runtime takes, retired ones included. */
export function toModelMention(attrs: unknown): ModelMention | null {
  if (!isRecord(attrs)) return null;
  const runtime = MODEL_MENTION_RUNTIMES.find((item) => item === attrs.runtime);
  const label = toLabel(attrs.label);
  return runtime && label && typeof attrs.model === "string" && /^[^\s()]+$/.test(attrs.model) && isSupportedCliModel(runtime, attrs.model) ? { runtime, model: attrs.model, label } : null;
}

export function serializeModelMention({ runtime, model, label }: ModelMention): string {
  return `@[${cleanLabel(label) || model}](model:${runtime}/${model})`;
}

/** A name with nothing left to show would leave no label to read back, so the kind stands in, or a model's slug. */
export function serializeResourceMention({ kind, id, label }: ResourceMention): string {
  return `@[${cleanLabel(label) || kind}](${kind}:${id})`;
}

function toMentionLink(label: string, kind: string, slug: string): MentionLink | null {
  if (kind !== "model") {
    const mention = toResourceMention({ kind, id: slug, label });
    return mention && { type: "resource", mention };
  }
  const slash = slug.indexOf("/");
  if (slash === -1) return null;
  const mention = toModelMention({ runtime: slug.slice(0, slash), model: slug.slice(slash + 1), label });
  return mention && { type: "model", mention };
}

/** Splits out mention links; a link of an unknown runtime, or with no real ID, stays text. */
export function splitMentionLinks(text: string): MentionLinkPart[] {
  const parts: MentionLinkPart[] = [];
  let end = 0;
  for (const match of text.matchAll(MENTION_LINK_PATTERN)) {
    const link = toMentionLink(match[1], match[2], match[3]);
    if (!link) continue;
    if (match.index > end) parts.push({ type: "text", value: text.slice(end, match.index) });
    parts.push(link);
    end = match.index + match[0].length;
  }
  if (end < text.length) parts.push({ type: "text", value: text.slice(end) });
  return parts;
}

/** The editor node of a mention link. A type alias, so it stays JSON-shaped for drafts. */
export type MentionLinkNode = { type: "modelMention" | "resourceMention"; attrs: { [key: string]: string } };

export function mentionLinkNode(link: MentionLink): MentionLinkNode {
  return link.type === "model"
    ? { type: "modelMention", attrs: { ...link.mention, label: cleanLabel(link.mention.label) || link.mention.model } }
    : { type: "resourceMention", attrs: { ...link.mention, label: cleanLabel(link.mention.label) || link.mention.kind } };
}

/** Text as its reader sees it: every mention by its label. */
export function mentionDisplayText(text: string): string {
  return splitMentionLinks(text)
    .map((part) => (part.type === "text" ? part.value : part.mention.label))
    .join("");
}
