const SEGMENT = /^(?!\.{1,2}$)[\w.-]+$/;
const URL_FORM = /^[a-z][a-z\d+.-]*:\/\/([^/]*)(.*)$/i;
// Git reads `host:path` as scp-like only with no slash before the colon; a one-letter host is a Windows drive.
const SCP_FORM = /^([^/:]{2,}):(.*)$/;
const AZURE_HOST = /(^|[@.])(dev\.azure\.com|visualstudio\.com)(:\d+)?$/i;

/**
 * A git remote's `owner/repo`, lowercased, host ignored, or null when it has no
 * such pair or no host. Spec: cli-worktrees.md#worktree-setup-scripts.
 */
export function toRepoKey(gitRemoteUrl: string | undefined): string | null {
  const remote = gitRemoteUrl?.trim() ?? "";
  const url = URL_FORM.exec(remote);
  const path = url ? (url[1] ? url[2] : undefined) : SCP_FORM.exec(remote)?.[2];
  if (path === undefined) return null;
  const segments = path.replace(/\/+$/, "").replace(/\.git$/, "").split("/").filter(Boolean);
  // Azure DevOps HTTPS puts `_git` between project and repo; its SSH form does not.
  if (url && AZURE_HOST.test(url[1]) && segments.at(-2) === "_git") segments.splice(-2, 1);
  const pair = segments.slice(-2);
  return pair.length === 2 && pair.every((segment) => SEGMENT.test(segment)) ? pair.join("/").toLowerCase() : null;
}

/** The stored form `toRepoKey` produces. */
export function isRepoKey(value: string): boolean {
  const pair = value.split("/");
  return pair.length === 2 && pair.every((segment) => SEGMENT.test(segment)) && value === value.toLowerCase();
}

/** A remote as an HTTPS clone URL without credentials, or null. An SSH remote maps to its host and path. */
export function toHttpsCloneUrl(gitRemoteUrl: string | undefined): string | null {
  const remote = gitRemoteUrl?.trim() ?? "";
  const scp = URL_FORM.test(remote) ? null : SCP_FORM.exec(remote);
  let url: URL;
  try { url = new URL(scp ? `ssh://${scp[1]}/${scp[2]}` : remote); } catch { return null; }
  if ((url.protocol !== "https:" && url.protocol !== "ssh:") || url.pathname.length < 2) return null;
  // An SSH port says nothing about HTTPS, so only an https remote keeps its port.
  return `https://${url.protocol === "https:" ? url.host : url.hostname}${url.pathname}`;
}

/**
 * A remote as Convoy may store it: teammates can read a profile's paths, so no token, password or query. An SSH user is
 * no secret. Undefined for a remote helper's own address (`ext::…`), which can hold anything.
 */
export function withoutRemoteCredentials(gitRemoteUrl: string): string | undefined {
  if (/^[^/:[]*::/.test(gitRemoteUrl) && !/^[^/:]*::[a-z\d+.-]+:\/\/\S*$/i.test(gitRemoteUrl)) return undefined;
  if (!gitRemoteUrl.includes("://")) return gitRemoteUrl;
  return gitRemoteUrl
    .replace(/([a-z\d+.-]+:\/\/)([^/]*)@/gi, (_, scheme: string, user: string) => (/ssh/i.test(scheme) ? `${scheme}${user.split(":")[0]}@` : scheme))
    .replace(/[?#].*$/, "");
}

/** Path entries for a reader or a merge: a row stored before remotes were cleaned can still hold a token. */
export function withoutPathCredentials<T extends { gitRemoteUrl?: string }>(paths: T[]): T[] {
  return paths.map((path) => (path.gitRemoteUrl ? { ...path, gitRemoteUrl: withoutRemoteCredentials(path.gitRemoteUrl) } : path));
}

/** An HTTPS clone URL's host (with any port, lowercased) and `owner/name`, or null for anything deeper or shallower. */
export function toCloneRepository(cloneUrl: string): { host: string; owner: string; name: string } | null {
  let url: URL;
  try { url = new URL(cloneUrl); } catch { return null; }
  const [owner, name, ...rest] = url.pathname.replace(/^\/|\/$/g, "").replace(/\.git$/, "").split("/");
  return owner && name && rest.length === 0 ? { host: url.host, owner, name } : null;
}

/** The folder name a computer gives a project it sets up itself; the CLI's `createManagedFolder` has the same rule. */
export function toManagedFolderName(projectName: string): string {
  const plain = [...projectName.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")].slice(0, 60).join("");
  return plain.replace(/^[.\s]+|[.\s]+$/g, "") || "Project";
}
