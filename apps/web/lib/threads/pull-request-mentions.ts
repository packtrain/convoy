import { isSameRepository } from "@/convex/lib/contracts/github";
import { isRecord } from "@/lib/type-guards";

/** Composer `#` pull request mention (docs/specs/github-integration.md#composer-references); serializes as `owner/repo#123`. */
export interface PullRequestMention {
  owner: string;
  name: string;
  number: number;
}

export type PullRequestMentionTextPart = { type: "text"; value: string } | { type: "pullRequest"; mention: PullRequestMention };

/** `owner/repo#123` at a token boundary. */
const PULL_REQUEST_MENTION_PATTERN = /(?<![\w./-])([\w.-]+)\/([\w.-]+)#(\d+)(?!\w)/g;

/** Editor node attrs back to a mention, or null when they don't name a PR. */
export function toPullRequestMention(attrs: unknown): PullRequestMention | null {
  if (!isRecord(attrs) || typeof attrs.owner !== "string" || typeof attrs.name !== "string" || typeof attrs.number !== "number") return null;
  return { owner: attrs.owner, name: attrs.name, number: attrs.number };
}

/** Digits match the number's prefix; anything else matches the title, case-insensitive. */
export function matchesPullRequestQuery(pr: { number: number; title: string }, query: string): boolean {
  const needle = query.toLowerCase();
  return /^\d+$/.test(needle) ? String(pr.number).startsWith(needle) : pr.title.toLowerCase().includes(needle);
}

/** Splits out `owner/repo#123` tokens whose repository is in `repos`; others stay text. */
export function splitPullRequestMentions(text: string, repos: readonly { owner: string; name: string }[]): PullRequestMentionTextPart[] {
  const parts: PullRequestMentionTextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(PULL_REQUEST_MENTION_PATTERN)) {
    const [token, owner, name, digits] = match;
    if (!repos.some((repo) => isSameRepository(repo, { owner, name }))) continue;
    if (match.index > end) parts.push({ type: "text", value: text.slice(end, match.index) });
    parts.push({ type: "pullRequest", mention: { owner, name, number: Number(digits) } });
    end = match.index + token.length;
  }
  if (end < text.length) parts.push({ type: "text", value: text.slice(end) });
  return parts;
}
