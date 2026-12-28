import { describe, expect, test } from "vitest";
import { isRepoKey as cliIsRepoKey, toRepoKey as cliToRepoKey, withoutRemoteCredentials as cliWithoutRemoteCredentials } from "../../../../cli/src/commands/worktree-setups/normalize";
import { isRepoKey as webIsRepoKey, toCloneRepository, toHttpsCloneUrl, toRepoKey as webToRepoKey, withoutRemoteCredentials as webWithoutRemoteCredentials } from "./normalize";

// The CLI strips a remote before it sends one, the backend before it stores one: teammates can read it (CR OS-3356).
describe.each([
  ["web", webWithoutRemoteCredentials],
  ["cli", cliWithoutRemoteCredentials],
])("withoutRemoteCredentials (%s)", (_side, withoutRemoteCredentials) => {
  test.each([
    ["https://x-access-token:SECRET@github.com/acme/os.git", "https://github.com/acme/os.git"],
    ["https://SECRET@github.com/acme/os.git", "https://github.com/acme/os.git"],
    ["https://me:SEC@RET?#@github.com/acme/os.git", "https://github.com/acme/os.git"],
    ["https://github.com/acme/os.git?access_token=SECRET", "https://github.com/acme/os.git"],
    ["https::https://me:SECRET@example.org/acme/os.git", "https::https://example.org/acme/os.git"],
    ["ssh://git:SECRET@github.com:22/acme/os.git", "ssh://git@github.com:22/acme/os.git"],
    ["ext::curl -H SECRET https://example.org/acme/os.git", undefined],
    // A helper's own address can hold anything.
    ["ext::curl -H SECRET example.org/acme/os.git", undefined],
    ["ssh://git@github.com/acme/os.git", "ssh://git@github.com/acme/os.git"],
    ["git@github.com:acme/os.git", "git@github.com:acme/os.git"],
    ["https://github.com/acme/os.git", "https://github.com/acme/os.git"],
    ["git@[::1]:acme/os.git", "git@[::1]:acme/os.git"],
    ["/home/me/os.git", "/home/me/os.git"],
  ])("%s", (remote, stored) => {
    expect(withoutRemoteCredentials(remote)).toBe(stored);
  });
});

// The CLI ships its own copy to default `convoy worktree-setups [repo]`; both must agree.
describe.each([
  ["web", webToRepoKey],
  ["cli", cliToRepoKey],
])("toRepoKey (%s)", (_side, toRepoKey) => {
  test.each([
    "git@github-personal:packtrain/convoy.git",
    "git@github.com:packtrain/convoy.git",
    "ssh://git@github.com/packtrain/convoy.git",
    "ssh://git@github.com:2222/packtrain/convoy.git",
    "https://github.com/packtrain/convoy",
    "https://github.com/PackTrain/Convoy.git/",
    "  https://github.com/packtrain/convoy/  ",
  ])("ignores the host and case of %s", (remote) => {
    expect(toRepoKey(remote)).toBe("packtrain/convoy");
  });

  test("keeps the last two segments of a GitLab subgroup path", () => {
    expect(toRepoKey("git@gitlab.com:acme/platform/api.git")).toBe("platform/api");
    expect(toRepoKey("https://gitlab.com/acme/platform/api")).toBe("platform/api");
  });

  test("gives Azure DevOps HTTPS and SSH remotes the same key", () => {
    expect(toRepoKey("https://dev.azure.com/acme/Shop/_git/api")).toBe("shop/api");
    expect(toRepoKey("git@ssh.dev.azure.com:v3/acme/Shop/api")).toBe("shop/api");
    expect(toRepoKey("https://acme.visualstudio.com/Shop/_git/api")).toBe("shop/api");
  });

  test("keeps a `_git` segment outside Azure DevOps", () => {
    expect(toRepoKey("https://github.com/acme/_git")).toBe("acme/_git");
    expect(toRepoKey("git@gitlab.com:acme/_git/api.git")).toBe("_git/api");
  });

  test.each(["/home/me/repos/convoy.git", "file:///home/me/repos/convoy", "C:/Users/me/convoy", "git@host:../convoy.git", "https://h/./convoy"])(
    "has no key for a local or dot-segment remote: %s",
    (remote) => {
      expect(toRepoKey(remote)).toBeNull();
    },
  );

  test.each([undefined, "", "https://github.com/", "https://github.com/convoy", "git@github.com:convoy.git", "https://github.com/o wner/repo", "git@host:owner/re%po"])(
    "has no key for %s",
    (remote) => {
      expect(toRepoKey(remote)).toBeNull();
    },
  );

});

test.each([
  ["web", webIsRepoKey],
  ["cli", cliIsRepoKey],
])("isRepoKey (%s) accepts only the stored form", (_side, isRepoKey) => {
  expect(isRepoKey("packtrain/convoy")).toBe(true);
  for (const value of ["PackTrain/convoy", "convoy", "a/b/c", "../convoy", "o wner/repo"]) expect(isRepoKey(value)).toBe(false);
});

describe("toHttpsCloneUrl (OS-2299)", () => {
  test.each([
    ["git@github.com:acme/app.git", "https://github.com/acme/app.git"],
    ["ssh://git@github.com:2222/acme/app.git", "https://github.com/acme/app.git"],
    [" https://x-access-token:secret@github.com/acme/app ", "https://github.com/acme/app"],
    ["https://git.acme.dev:8443/team/app.git", "https://git.acme.dev:8443/team/app.git"],
  ])("turns %s into %s", (remote, url) => {
    expect(toHttpsCloneUrl(remote)).toBe(url);
  });

  test.each([undefined, "", "/srv/repos/app.git", "file:///srv/app.git", "http://github.com/acme/app.git", "https://github.com", "C:/repos/app"])("has no URL for %s", (remote) => {
    expect(toHttpsCloneUrl(remote)).toBeNull();
  });
});

// Isolated clones mint a token only for an exact host and owner/name (OS-2675 CR round 1 #8, #13).
describe("toCloneRepository", () => {
  test.each([
    ["https://github.com/Acme/app.git", { host: "github.com", owner: "Acme", name: "app" }],
    ["https://github.com/acme/app/", { host: "github.com", owner: "acme", name: "app" }],
    ["https://GitHub.com:8443/acme/app", { host: "github.com:8443", owner: "acme", name: "app" }],
  ])("reads %s", (url, repository) => {
    expect(toCloneRepository(url)).toEqual(repository);
  });

  test.each(["https://github.com/acme", "https://github.com/acme/app/tree/main", "https://github.com//app", "not a url"])("has no repository for %s", (url) => {
    expect(toCloneRepository(url)).toBeNull();
  });
});
