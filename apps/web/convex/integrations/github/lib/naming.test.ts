import { describe, expect, test } from "vitest";
import { cloneFolders } from "./naming";

const repo = (owner: string, name: string, providerRepositoryId = name.length) => ({ owner, name, providerRepositoryId });

// No closer test: the environments test covers the action end to end with plain names only (CR OS-2687 round 1 #5).
describe("cloneFolders", () => {
  test("one repository is the folder itself; several are named after themselves", () => {
    expect(cloneFolders([repo("acme", "app")])).toEqual(["."]);
    expect(cloneFolders([repo("acme", "app"), repo("acme", "api")])).toEqual(["app", "api"]);
  });

  test("a name detection skips, the launcher refuses or another repository takes gets the owner, then the repository's id", () => {
    expect(cloneFolders([
      repo("acme", "app", 1), repo("other", "app", 2), repo("x", "acme-app", 3),
      repo("acme", "foo-worktrees", 4), repo("acme", ".github", 5), repo("acme", "node_modules", 6), repo("acme", "-dash", 7), repo("acme", "a".repeat(101), 8),
    ])).toEqual(["app", "other-app", "acme-app", "repo-4", "acme-.github", "acme-node_modules", "acme--dash", "repo-8"]);
    // Case-insensitive, so `App` and `app` never share a folder.
    expect(cloneFolders([repo("acme", "app", 1), repo("other", "App", 2)])).toEqual(["app", "other-App"]);
    // `repo-<id>` itself may be taken, and so may its first numbered variant.
    expect(cloneFolders([repo("acme", "repo-42", 1), repo("acme", "app-worktrees", 42)])).toEqual(["repo-42", "repo-42-2"]);
    expect(cloneFolders([repo("acme", "repo-42", 1), repo("acme", "repo-42-2", 2), repo("acme", "app-worktrees", 42)]))
      .toEqual(["repo-42", "repo-42-2", "repo-42-3"]);
  });
});
