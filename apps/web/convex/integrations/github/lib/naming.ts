/** The launcher's folder rule (launcher.py REPOSITORY_FOLDER): no leading `.` or `-`, at most 100 characters. */
const FOLDER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

/** Folders multi-repo detection skips (apps/cli/src/lib/git/repo.ts), so a clone there would never show. */
const skipped = (folder: string) => folder.toLowerCase() === "node_modules" || folder.toLowerCase().endsWith("-worktrees");

/**
 * Each repository's folder in a team Space: `.` for the only one, else its name, its owner and name, `repo-<id>`, or
 * `repo-<id>-2`, `-3`…, the first that is valid and free. Spec: docs/specs/cli-team-environments.md#cloning-the-projects-repositories
 */
export function cloneFolders(repositories: Array<{ owner: string; name: string; providerRepositoryId: number }>): string[] {
  if (repositories.length === 1) return ["."];
  const taken = new Set<string>();
  return repositories.map(({ owner, name, providerRepositoryId }) => {
    const free = (candidate: string) => FOLDER.test(candidate) && !skipped(candidate) && !taken.has(candidate.toLowerCase());
    let folder = [name, `${owner}-${name}`, `repo-${providerRepositoryId}`].find(free);
    for (let n = 2; !folder; n++) folder = [`repo-${providerRepositoryId}-${n}`].find(free);
    taken.add(folder.toLowerCase());
    return folder;
  });
}

/** The App's bot as git's author and committer, at the noreply address GitHub links to it. Spec: docs/specs/cli-team-environments.md#commits-in-a-space */
export function botCommitAuthor(slug: string, botUserId: string): { name: string; email: string } {
  return { name: `${slug}[bot]`, email: `${botUserId}+${slug}[bot]@users.noreply.github.com` };
}
