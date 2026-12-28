import { mkdir, mkdtemp, readFile, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runGit } from "./exec.js";
import { MAX_FILE_OP_BYTES } from "./checkpoint.js";
import { MAX_DOWNLOAD_BYTES, diffWorkingTree, readWorkingFile, readWorkingFileBytes, revertWorkingFile, revertWorkingTree } from "./working-tree.js";

describe("diffWorkingTree (real git)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-working-tree-test-"));
    await runGit(repo, ["init", "--initial-branch=main"]);
    await writeFile(join(repo, "tracked.txt"), "one\n");
    await runGit(repo, ["add", "tracked.txt"]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("returns one patch covering modified and untracked files", async () => {
    await writeFile(join(repo, "tracked.txt"), "two\n");
    await writeFile(join(repo, "fresh.txt"), "new\n");

    const result = await diffWorkingTree(repo);

    expect(result.truncated).toBe(false);
    expect(result.patch).toContain("--- a/tracked.txt");
    expect(result.patch).toContain("+two");
    expect(result.patch).toContain("new file mode");
    expect(result.patch).toContain("+++ b/fresh.txt");
  });

  it("leaves the user's index untouched", async () => {
    await writeFile(join(repo, "fresh.txt"), "new\n");

    await diffWorkingTree(repo);

    const staged = await runGit(repo, ["diff", "--cached", "--name-only"]);
    expect(staged.stdout.trim()).toBe("");
    const status = await runGit(repo, ["status", "--porcelain"]);
    expect(status.stdout).toContain("?? fresh.txt");
  });

  it("keeps the a/ b/ prefixes the web parser needs despite diff.noprefix", async () => {
    await runGit(repo, ["config", "diff.noprefix", "true"]);
    await writeFile(join(repo, "tracked.txt"), "two\n");

    const result = await diffWorkingTree(repo);

    expect(result.patch).toContain("--- a/tracked.txt");
    expect(result.patch).toContain("+++ b/tracked.txt");
  });

  it.each([
    ["serialized byte limit", "€", 300_000],
    ["git output buffer", "x", 12 * 1024 * 1024],
  ] as const)("returns a partial patch when an untracked file exceeds the %s", async (_, character, count) => {
    await writeFile(join(repo, "tracked.txt"), "two\n");
    await writeFile(join(repo, "untracked.txt"), character.repeat(count));

    const result = await diffWorkingTree(repo);

    expect(result.truncated).toBe(true);
    expect(result.patch).toContain("+two");
    expect(result.patch).toContain("+++ b/untracked.txt");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(MAX_FILE_OP_BYTES);
  });

  it("returns an empty patch for a clean tree", async () => {
    expect(await diffWorkingTree(repo)).toEqual({ patch: "", truncated: false });
  });
});

describe("revertWorkingFile (real git)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-revert-working-test-"));
    await runGit(repo, ["init", "--initial-branch=main"]);
    await writeFile(join(repo, "tracked.txt"), "one\n");
    await runGit(repo, ["add", "tracked.txt"]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("restores a modified tracked file to HEAD, staged or not", async () => {
    await writeFile(join(repo, "tracked.txt"), "two\n");
    await runGit(repo, ["add", "tracked.txt"]);
    await writeFile(join(repo, "tracked.txt"), "three\n");

    await revertWorkingFile(repo, "tracked.txt");

    expect(await readFile(join(repo, "tracked.txt"), "utf8")).toBe("one\n");
    expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("");
  });

  it("brings back a deleted tracked file", async () => {
    await rm(join(repo, "tracked.txt"));

    await revertWorkingFile(repo, "tracked.txt");

    expect(await readFile(join(repo, "tracked.txt"), "utf8")).toBe("one\n");
  });

  it("deletes an untracked file, even when staged", async () => {
    await writeFile(join(repo, "fresh.txt"), "new\n");
    await runGit(repo, ["add", "fresh.txt"]);

    await revertWorkingFile(repo, "fresh.txt");

    await expect(stat(join(repo, "fresh.txt"))).rejects.toThrow();
    expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("");
  });

  it("rejects a path that escapes the checkout", async () => {
    await expect(revertWorkingFile(repo, "../outside.txt")).rejects.toThrow("outside the checkout");
    await expect(revertWorkingFile(repo, "/etc/hosts")).rejects.toThrow("outside the checkout");
  });

  // Closest is "deletes an untracked file" above, which starts from a repository: here nothing says what the file was.
  it("keeps the files of a folder that is no repository", async () => {
    await rm(join(repo, ".git"), { recursive: true });
    await expect(revertWorkingFile(repo, "tracked.txt")).rejects.toThrow("not a git repository");
    expect((await stat(join(repo, "tracked.txt"))).isFile()).toBe(true);
  });

  // Closest is the one above; here a repository around the folder answers for it (CR OS-3359 #11).
  it("keeps the files of a folder inside a larger repository, tracked there or not", async () => {
    await mkdir(join(repo, "sub"));
    await writeFile(join(repo, "sub/tracked.txt"), "one\n");
    await runGit(repo, ["add", "sub/tracked.txt"]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "sub"]);
    await writeFile(join(repo, "sub/new.txt"), "new\n");
    for (const file of ["tracked.txt", "new.txt"]) {
      await expect(revertWorkingFile(join(repo, "sub"), file)).rejects.toThrow("part of a larger repository");
      expect((await stat(join(repo, "sub", file))).isFile()).toBe(true);
    }
  });

  it("deletes a new file before the first commit, but nothing when HEAD can't be read", async () => {
    await writeFile(join(repo, "fresh.txt"), "new\n");
    const head = (await runGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
    await rm(join(repo, ".git/objects", head.slice(0, 2), head.slice(2)));
    await expect(revertWorkingFile(repo, "tracked.txt")).rejects.toThrow();
    expect((await stat(join(repo, "tracked.txt"))).isFile()).toBe(true);
    await writeFile(join(repo, ".git/refs/heads/main"), "broken\n");
    await expect(revertWorkingFile(repo, "tracked.txt")).rejects.toThrow();
    expect((await stat(join(repo, "tracked.txt"))).isFile()).toBe(true);
    await writeFile(join(repo, ".git/HEAD"), "ref: refs/heads/empty\n");
    await runGit(repo, ["checkout", "--orphan", "empty"]).catch(() => runGit(repo, ["symbolic-ref", "HEAD", "refs/heads/empty"]));
    await revertWorkingFile(repo, "fresh.txt");
    await expect(stat(join(repo, "fresh.txt"))).rejects.toThrow();
  });

  // Closest is "deletes an untracked file"; Git reads this name as a pattern for another file (CR OS-3359 round 2 #1).
  it.skipIf(process.platform === "win32")("touches only the named file, whatever its name means to Git", async () => {
    await writeFile(join(repo, "tracked.txt"), "staged\n");
    await runGit(repo, ["add", "tracked.txt"]);
    await writeFile(join(repo, "tracked.txt"), "edited\n");
    for (const name of [":tracked.txt", ":", "track*"]) {
      await writeFile(join(repo, name), "new\n");
      await revertWorkingFile(repo, name);
      await expect(stat(join(repo, name))).rejects.toThrow();
    }
    expect(await readFile(join(repo, "tracked.txt"), "utf8")).toBe("edited\n");
    expect((await runGit(repo, ["show", ":tracked.txt"])).stdout).toBe("staged\n");
  });

  it("deletes nothing while Git can't update the index", async () => {
    await writeFile(join(repo, "fresh.txt"), "new\n");
    await runGit(repo, ["add", "fresh.txt"]);
    await writeFile(join(repo, ".git/index.lock"), "");
    await expect(revertWorkingFile(repo, "fresh.txt")).rejects.toThrow("index.lock");
    expect((await stat(join(repo, "fresh.txt"))).isFile()).toBe(true);
  });

  // "rejects a path that escapes the checkout" is lexical; this parent became a link (CR OS-3359 #22).
  it("deletes nothing through a parent directory that became a link", async () => {
    const outside = await mkdtemp(join(tmpdir(), "convoy-revert-outside-"));
    try {
      await writeFile(join(outside, "keep.txt"), "mine\n");
      await symlink(outside, join(repo, "dir"));
      await expect(revertWorkingFile(repo, "dir/keep.txt")).rejects.toThrow("through a link");
      expect((await stat(join(outside, "keep.txt"))).isFile()).toBe(true);
      // A link inside the checkout leads to another of its files (CR OS-3359 round 2 #3).
      await symlink(repo, join(repo, "inner"));
      await expect(revertWorkingFile(repo, "inner/tracked.txt")).rejects.toThrow("through a link");
      expect((await stat(join(repo, "tracked.txt"))).isFile()).toBe(true);
      await revertWorkingFile(repo, "gone/new.txt");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  // "restores a modified tracked file" replaces that file only; here a folder or a file took its place (CR OS-3359 round 3 #1).
  it("reverts no file whose place other changes took, on disk or staged", async () => {
    const staged = async () => (await runGit(repo, ["ls-files", "--stage"])).stdout;
    await mkdir(join(repo, "dir"));
    await writeFile(join(repo, "dir/f"), "one\n");
    await runGit(repo, ["add", "."]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "dir"]);
    // The file became a folder.
    await rm(join(repo, "tracked.txt"));
    await mkdir(join(repo, "tracked.txt"));
    await writeFile(join(repo, "tracked.txt/new"), "mine\n");
    await expect(revertWorkingFile(repo, "tracked.txt")).rejects.toThrow("is a folder now");
    expect(await readFile(join(repo, "tracked.txt/new"), "utf8")).toBe("mine\n");
    await runGit(repo, ["add", "-A"]);
    await rm(join(repo, "tracked.txt"), { recursive: true });
    await expect(revertWorkingFile(repo, "tracked.txt")).rejects.toThrow("staged");
    // Only the index has the new file, and an empty folder is in its place (CR OS-3156 second merge #2).
    await writeFile(join(repo, "only-staged"), "keep"); await runGit(repo, ["add", "only-staged"]);
    await rm(join(repo, "only-staged")); await mkdir(join(repo, "only-staged"));
    const once = await staged();
    await expect(revertWorkingFile(repo, "only-staged")).rejects.toThrow("it is a folder now");
    expect(await staged()).toBe(once);
    await runGit(repo, ["rm", "-q", "--cached", "only-staged"]);
    // A folder is no file to revert, and keeps what is staged in it.
    await writeFile(join(repo, "dir/f"), "two\n");
    await runGit(repo, ["add", "dir/f"]);
    const twice = await staged();
    await expect(revertWorkingFile(repo, "dir")).rejects.toThrow("is a folder now");
    expect(await staged()).toBe(twice);
    // The folder became a file: its old content stays staged, and the new file is not overwritten.
    await rm(join(repo, "dir"), { recursive: true });
    await writeFile(join(repo, "dir"), "file\n");
    await expect(revertWorkingFile(repo, "dir/f")).rejects.toThrow("dir is no folder any more");
    expect(await readFile(join(repo, "dir"), "utf8")).toBe("file\n");
    await revertWorkingFile(repo, "dir");
    expect([await staged(), await stat(join(repo, "dir")).catch(() => null)]).toEqual([twice, null]);
    await writeFile(join(repo, "dir"), "file\n");
    await runGit(repo, ["add", "-A"]);
    await rm(join(repo, "dir"));
    await expect(revertWorkingFile(repo, "dir/f")).rejects.toThrow("staged");
  });
});

describe("revertWorkingTree (real git)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-revert-tree-test-"));
    await runGit(repo, ["init", "--initial-branch=main"]);
    await writeFile(join(repo, "a.txt"), "a\n");
    await writeFile(join(repo, "b.txt"), "b\n");
    await runGit(repo, ["add", "."]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"]);
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("reverts every listed file: modified, deleted and new", async () => {
    await writeFile(join(repo, "a.txt"), "changed\n");
    await rm(join(repo, "b.txt"));
    await mkdir(join(repo, "dir"));
    await writeFile(join(repo, "dir/new.txt"), "new\n");

    await revertWorkingTree(repo, ["a.txt", "b.txt", "dir/new.txt"]);

    expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("a\n");
    expect(await readFile(join(repo, "b.txt"), "utf8")).toBe("b\n");
    await expect(stat(join(repo, "dir/new.txt"))).rejects.toThrow();
    expect((await runGit(repo, ["status", "--porcelain"])).stdout.trim()).toBe("");
  });

  // Closest is the one above; HEAD has a submodule as one entry, though it is a folder on disk (CR OS-3359 round 3 #1).
  it("resets a submodule's staged commit and keeps its folder", async () => {
    const [one, two] = ["1", "2"].map((digit) => digit.repeat(40));
    await runGit(repo, ["update-index", "--add", "--cacheinfo", `160000,${one},module`]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "module"]);
    await mkdir(join(repo, "module"));
    await writeFile(join(repo, "module/file"), "mine\n");
    await runGit(repo, ["update-index", "--cacheinfo", `160000,${two},module`]);
    await revertWorkingTree(repo, ["module"]);
    expect([(await runGit(repo, ["ls-files", "--stage", "module"])).stdout, await readFile(join(repo, "module/file"), "utf8")]).toEqual([`160000 ${one} 0\tmodule\n`, "mine\n"]);
  });

  // Closest is the one above, whose submodule has no repository of its own to reset (CR OS-3359 round 4 #1).
  it("keeps the edits inside a submodule, though the user's Git also works in submodules", async () => {
    const git = (cwd: string, ...args: string[]) => runGit(cwd, ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "protocol.file.allow=always", ...args]);
    const source = await mkdtemp(join(tmpdir(), "convoy-submodule-"));
    try {
      await git(source, "init", "-q");
      await writeFile(join(source, "s.txt"), "one\n");
      await git(source, "add", "."); await git(source, "commit", "-qm", "one");
      await git(repo, "submodule", "add", "-q", source, "module"); await git(repo, "commit", "-qm", "module");
      await git(repo, "config", "submodule.recurse", "true");
      const module = join(repo, "module");
      await git(module, "commit", "-q", "--allow-empty", "-m", "two");
      await writeFile(join(module, "s.txt"), "staged\n"); await git(module, "add", ".");
      await writeFile(join(module, "s.txt"), "edited\n");
      const inside = async () => [(await git(module, "rev-parse", "HEAD")).stdout, (await git(module, "show", ":s.txt")).stdout, await readFile(join(module, "s.txt"), "utf8")];
      const before = await inside();
      for (const revert of [() => revertWorkingFile(repo, "module"), () => revertWorkingTree(repo, ["module"])]) {
        await git(repo, "add", "module");
        await revert();
        expect(await inside()).toEqual(before);
        expect((await git(repo, "diff", "--cached", "--name-only")).stdout).toBe("");
      }
    } finally { await rm(source, { recursive: true, force: true }); }
  });

  // Closest is "touches nothing when any path escapes the checkout" below; these are inside it (CR OS-3359 round 4 #4).
  it("never deletes Git's own files", async () => {
    const index = await readFile(join(repo, ".git/index"));
    for (const path of [".git/index", ".GIT/index", "sub/.git", ".git"]) await expect(revertWorkingTree(repo, [path])).rejects.toThrow("Git's own");
    expect(await readFile(join(repo, ".git/index"))).toEqual(index);
  });

  // Closest is "reverts every listed file" above; here each file is in the way of the other (CR OS-3359 round 3 #1).
  it("reverts a file that became a folder and a folder that became a file, in any order", async () => {
    await mkdir(join(repo, "dir/deep"), { recursive: true });
    await writeFile(join(repo, "dir/deep/f"), "f\n");
    await runGit(repo, ["add", "."]);
    await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "dir"]);
    for (const order of [["a.txt", "a.txt/sub/new", "dir/deep/f", "dir"], ["dir", "dir/deep/f", "a.txt/sub/new", "a.txt"]]) {
      await rm(join(repo, "a.txt"));
      await mkdir(join(repo, "a.txt/sub"), { recursive: true });
      await writeFile(join(repo, "a.txt/sub/new"), "new\n");
      await rm(join(repo, "dir"), { recursive: true });
      await writeFile(join(repo, "dir"), "file\n");
      await runGit(repo, ["add", "-A"]);
      await revertWorkingTree(repo, order);
      expect([(await runGit(repo, ["status", "--porcelain"])).stdout, await readFile(join(repo, "a.txt"), "utf8"), await readFile(join(repo, "dir/deep/f"), "utf8")]).toEqual(["", "a\n", "f\n"]);
    }
  });

  it("leaves files that are not in the list alone", async () => {
    await writeFile(join(repo, "a.txt"), "changed\n");
    await writeFile(join(repo, "b.txt"), "later edit\n");

    await revertWorkingTree(repo, ["a.txt"]);

    expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("a\n");
    expect(await readFile(join(repo, "b.txt"), "utf8")).toBe("later edit\n");
  });

  it("touches nothing when any path escapes the checkout", async () => {
    await writeFile(join(repo, "a.txt"), "changed\n");

    await expect(revertWorkingTree(repo, ["a.txt", "../outside.txt"])).rejects.toThrow("outside the checkout");

    expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("changed\n");
  });
});

describe("readWorkingFile (real fs)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-working-tree-test-"));
    await writeFile(join(repo, "tracked.txt"), "one\n");
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("returns the on-disk content, untracked or not", async () => {
    await writeFile(join(repo, "tracked.txt"), "two\n");

    expect(await readWorkingFile(repo, "tracked.txt")).toEqual({ content: "two\n", truncated: false });
  });

  it("refuses binary files and missing files", async () => {
    await writeFile(join(repo, "blob.bin"), Buffer.from([0x89, 0x50, 0x00, 0x47]));

    await expect(readWorkingFile(repo, "blob.bin")).rejects.toThrow("Binary file");
    await expect(readWorkingFile(repo, "gone.txt")).rejects.toThrow("File not found");
  });

  it("rejects a path that escapes the checkout", async () => {
    await expect(readWorkingFile(repo, "../outside.txt")).rejects.toThrow("outside the checkout");
  });
});

describe("readWorkingFileBytes (real fs)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), "convoy-working-tree-test-"));
  });

  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it("returns raw bytes, binary included, and refuses missing or escaping paths", async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x00, 0x47]);
    await writeFile(join(repo, "blob.bin"), bytes);

    expect(await readWorkingFileBytes(repo, "blob.bin")).toEqual(bytes);
    await expect(readWorkingFileBytes(repo, "gone.bin")).rejects.toThrow("File not found");
    await expect(readWorkingFileBytes(repo, "../outside.bin")).rejects.toThrow("outside the checkout");
  });

  it("refuses a file past the size cap before reading it", async () => {
    await writeFile(join(repo, "huge.bin"), "");
    await truncate(join(repo, "huge.bin"), MAX_DOWNLOAD_BYTES + 1);

    await expect(readWorkingFileBytes(repo, "huge.bin")).rejects.toThrow("too large to download");
  });

  it("refuses symlinks that resolve outside the checkout, in both readers", async (context) => {
    // A standard Windows user can't create symlinks, and Git for Windows checks them out as text files.
    context.skip(process.platform === "win32", "symlinks need Developer Mode on Windows");
    const outside = join(repo, "..", `convoy-outside-${Date.now()}.txt`);
    await writeFile(outside, "secret\n");
    try {
      await symlink(outside, join(repo, "link.txt"));
      await mkdir(join(repo, "inner"));
      await writeFile(join(repo, "inner", "ok.txt"), "fine\n");
      await symlink(join(repo, "inner"), join(repo, "inner-link"));
      await symlink(join(repo, ".."), join(repo, "up"));

      await expect(readWorkingFileBytes(repo, "link.txt")).rejects.toThrow("outside the checkout");
      await expect(readWorkingFile(repo, "link.txt")).rejects.toThrow("outside the checkout");
      await expect(readWorkingFileBytes(repo, join("up", "..", "..", "etc", "hosts"))).rejects.toThrow("outside the checkout");
      // Links that stay inside still read.
      expect((await readWorkingFile(repo, join("inner-link", "ok.txt"))).content).toBe("fine\n");
    } finally {
      await rm(outside, { force: true });
    }
  });
});
