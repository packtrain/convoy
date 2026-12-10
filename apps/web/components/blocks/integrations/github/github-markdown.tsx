"use client";

import { createContext, useContext, useMemo } from "react";
import { defaultRemarkPlugins } from "streamdown";
import { MessageResponse, type MessageResponseProps } from "@/components/ai-elements/message";
import { taskLinkComponents } from "@/components/blocks/task-links";
import { AppLink, appRoute, href } from "@/lib/navigation";

/** Where `#n` and task refs in GitHub markdown point; set by the PR and issue readers. */
export type GithubReferences = { organizationSlug: string; projectAlias: string; repositoryId: string };
export const GithubReferencesContext = createContext<GithubReferences | null>(null);

type HastNode = { type: string; value?: string; children?: HastNode[] };
const hasText = (node: HastNode): boolean =>
  node.type === "text" ? Boolean(node.value?.trim()) : (node.children ?? []).some(hasText);

/** GitHub bodies put icons inline (bot tables, badges); Streamdown's image wrapper and `sup` lift them off the text. */
const components: MessageResponseProps["components"] = {
  // Vercel wraps its avatars in a text-less <sup> only to nudge them; that lift is 7px here.
  sup: ({ node, children }) => (node && !hasText(node) ? children : <sup>{children}</sup>),
  // eslint-disable-next-line @next/next/no-img-element -- remote markdown images, sized by their own attributes
  img: ({ src, alt, title, width, height }) => <img src={src} alt={alt} title={title} width={width} height={height} className="inline max-w-full align-middle" />,
  a: (props) => <ReferenceLink {...props} />,
};

/** `#n` reads as a plain link, as on GitHub; a task ref, like any app link, becomes the task chip. */
function ReferenceLink(props: Parameters<typeof taskLinkComponents.a>[0]) {
  const references = useContext(GithubReferencesContext);
  const issues = references && `${href(appRoute.projectIssues(references.organizationSlug, references.projectAlias))}?`;
  if (issues && props.href?.startsWith(issues)) {
    return (
      <AppLink href={props.href} className="font-medium text-primary underline">
        {props.children}
      </AppLink>
    );
  }
  return <taskLinkComponents.a {...props} />;
}

type MdastNode = { type: string; value?: string; url?: string; children?: MdastNode[] };
// Split keeps both groups: [text, boundary, @login, text, ...], so every third part is a login.
const MENTION = /(^|\W)(@[A-Za-z\d][A-Za-z\d-]*)/g;

/** Bolds `@login` in text, as GitHub does; code and link text stay as they are. */
function boldMentions(node: MdastNode) {
  if (!node.children || node.type === "link" || node.type === "strong") return;
  node.children = node.children.flatMap((child): MdastNode[] => {
    if (child.type !== "text") {
      boldMentions(child);
      return [child];
    }
    return (child.value ?? "").split(MENTION).flatMap((part, index): MdastNode[] => {
      if (index % 3 === 2) return [{ type: "strong", children: [{ type: "text", value: part }] }];
      return part ? [{ type: "text", value: part }] : [];
    });
  });
}

/** How many inline HTML `<a>`, `<code>` or `<pre>` tags this raw HTML opens, less those it closes. */
const htmlDepth = (html: string) => (html.match(/<(a|code|pre)\b/gi)?.length ?? 0) - (html.match(/<\/(a|code|pre)\s*>/gi)?.length ?? 0);

/** Links `#n` to the issue reader and the project's task refs to the Task, as GitHub autolinks them; code, link text and `@login` stay as they are. */
function linkReferences(node: MdastNode, references: GithubReferences) {
  if (!node.children || node.type === "link" || node.type === "linkReference") return;
  const { organizationSlug, projectAlias, repositoryId } = references;
  // Aliases are letters only (TASK_REF_PATTERN), so the alias needs no escaping.
  const pattern = new RegExp(`(?<![\\w#@/-])(?:#([1-9]\\d*)|${projectAlias}-\\d+)(?![\\w-])`, "g");
  // Inline HTML tags are siblings of the text they wrap.
  let insideHtml = 0;
  node.children = node.children.flatMap((child): MdastNode[] => {
    if (child.type === "html") insideHtml = Math.max(0, insideHtml + htmlDepth(child.value ?? ""));
    if (insideHtml || child.type !== "text") {
      if (!insideHtml) linkReferences(child, references);
      return [child];
    }
    const value = child.value ?? "";
    const parts: MdastNode[] = [];
    let from = 0;
    for (const match of value.matchAll(pattern)) {
      const target = match[1] ? appRoute.projectIssue(organizationSlug, projectAlias, repositoryId, Number(match[1])) : appRoute.task(organizationSlug, match[0]);
      if (match.index > from) parts.push({ type: "text", value: value.slice(from, match.index) });
      parts.push({ type: "link", url: href(target), children: [{ type: "text", value: match[0] }] });
      from = match.index + match[0].length;
    }
    if (from < value.length) parts.push({ type: "text", value: value.slice(from) });
    return parts;
  });
}

const defaults = [...Object.values(defaultRemarkPlugins), () => boldMentions];

/** A GitHub description or comment body (docs/specs/github-integration.md → PR reader). */
export function GithubMarkdown({ children }: { children: string }) {
  const references = useContext(GithubReferencesContext);
  const remarkPlugins = useMemo(() => (references ? [...defaults, () => (tree: MdastNode) => linkReferences(tree, references)] : defaults), [references]);
  // A task-list item shows its checkbox alone, as on GitHub.
  return (
    <MessageResponse className="text-sm [&_li:has(>input[type=checkbox])]:list-none" components={components} remarkPlugins={remarkPlugins}>
      {children}
    </MessageResponse>
  );
}
