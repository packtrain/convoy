import { getAppUrlBase } from "@/convex/lib/shared/appUrl";
import { TASK_REF_PATTERN } from "@/lib/ai-tools/convoy-task-writer-tool";
import { Status } from "@/lib/tasks/status";
import { isThreadPullRequestState } from "@/lib/threads/pull-request";

export type ProjectLink = {
  organizationSlug: string;
  projectAlias: string;
  /** Path plus query, for in-app navigation. */
  path: string;
};

export type TaskLinkTarget = ProjectLink & { refId: string };
export type ArtifactLinkTarget = ProjectLink & { artifactId: string; refId?: string; commentId?: string };

/** `repo` is `owner/name` or a repository ID. */
export type PullRequestLinkTarget = ProjectLink & { repo: string; number: number };

const PROJECT_PATH = /^\/o\/([^/]+)\/([^/]+)(?:\/kanban)?\/?$/;
const TASK_PAGE_PATH = /^\/o\/([^/]+)\/([^/]+)\/tasks\/([^/]+)\/?$/;
const ARTIFACT_PAGE_PATH = /^\/o\/([^/]+)\/([^/]+)\/artifacts\/([^/]+)\/?$/;
const PULL_REQUESTS_PATH = /^\/o\/([^/]+)\/([^/]+)\/pull-requests\/?$/;
const STATUSES = new Set<string>(Object.values(Status));

/** The href as a URL on the app origin; null for other origins and unparsable hrefs. */
function parseAppUrl(href: string | undefined): URL | null {
  if (!href) return null;
  const base = getAppUrlBase();
  try {
    const url = new URL(href, base);
    return url.origin === new URL(base).origin ? url : null;
  } catch {
    return null;
  }
}

/** Task pages, task panels and direct artifact links (docs/specs/cli-thread-message-links.md). */
export function parseConvoyLink(href: string | undefined): TaskLinkTarget | ArtifactLinkTarget | null {
  const url = parseAppUrl(href);
  if (!url) return null;
  const artifact = ARTIFACT_PAGE_PATH.exec(url.pathname);
  const page = TASK_PAGE_PATH.exec(url.pathname);
  const match = artifact ?? page ?? PROJECT_PATH.exec(url.pathname);
  if (!match) return null;
  try {
    const project = {
      organizationSlug: decodeURIComponent(match[1]),
      projectAlias: decodeURIComponent(match[2]),
      path: url.pathname + url.search,
    };
    if (artifact) {
      return {
        ...project,
        artifactId: decodeURIComponent(artifact[3]),
        commentId: url.searchParams.get("comment") || undefined,
      };
    }
    const refId = page ? page[3] : url.searchParams.get("task");
    if (!refId || !TASK_REF_PATTERN.test(refId)) return null;
    const artifactId = url.searchParams.get("artifact");
    return artifactId ? { ...project, refId, artifactId } : { ...project, refId };
  } catch {
    // Malformed escapes (`%E0%A4`) throw URIError; render the link as external.
    return null;
  }
}

/** A PR reader link, `/pull-requests?repo=…&pr=N`, on the app origin. */
export function parsePullRequestLink(href: string | undefined): PullRequestLinkTarget | null {
  const url = parseAppUrl(href);
  const match = url && PULL_REQUESTS_PATH.exec(url.pathname);
  const pr = url?.searchParams.get("pr") ?? "";
  const repo = url?.searchParams.get("repo");
  if (!match || !repo || !/^[1-9]\d*$/.test(pr)) {
    return null;
  }
  // Slugs and aliases are URL-safe, so they need no decoding.
  return { repo, number: Number(pr), organizationSlug: match[1], projectAlias: match[2], path: url.pathname + url.search };
}

/** Reads the snapshot from the link title: `type=bug; status=In Progress`, or `state=open` for a PR. */
export function parseSnapshot(title: string | undefined) {
  const fields = new Map(
    (title ?? "").split(";").map((pair) => {
      const [key, ...value] = pair.split("=");
      return [key.trim().toLowerCase(), value.join("=").trim()] as const;
    })
  );
  const status = fields.get("status");
  const state = fields.get("state");
  return {
    typeKey: fields.get("type") || undefined,
    status: status && STATUSES.has(status) ? (status as Status) : undefined,
    state: isThreadPullRequestState(state) ? state : undefined,
  };
}
