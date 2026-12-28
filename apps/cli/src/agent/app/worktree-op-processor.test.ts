import { getFunctionName } from "convex/server";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runGit } from "../../lib/git/exec.js";
import { createWorktreeOpProcessor, type PendingWorktreeOp } from "./worktree-op-processor.js";
import { worktreesBeingRemoved } from "./worktree-setup.js";

// Ops run real git, which takes seconds on Windows; waitFor's default is 1 s.
const GIT_WAIT = { timeout: 15_000 };

describe("worktree op processor", () => {
  it("fails an op kind this CLI does not know with an update hint", async () => {
    const mutation = vi.fn().mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    processor.enqueue([
      {
        _id: "op_1",
        profileId: "profile_1",
        kind: "someFutureKind",
        pathId: "path_1",
        path: "/tmp/nowhere",
        status: "pending",
        createdAt: 0,
      } as unknown as PendingWorktreeOp,
    ]);

    await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
    expect(mutation.mock.calls[0][1]).toMatchObject({
      opId: "op_1",
      error: expect.stringMatching(/update @useconvoy\/cli/i),
    });
  });

  it("drain waits for the running op and leaves a later one to the next worker (OS-3356)", async () => {
    let answered!: () => void;
    const mutation = vi.fn(() => new Promise<null>(resolve => { answered = () => resolve(null); }));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    const op = (id: string) => ({ _id: id, profileId: "profile_1", kind: "someFutureKind", pathId: "path_1", path: "/tmp/nowhere", status: "pending", createdAt: 0 }) as unknown as PendingWorktreeOp;
    processor.enqueue([op("op_1")]);
    let drained = false;
    const draining = processor.drain().then(() => { drained = true; });
    processor.enqueue([op("op_1"), op("op_2")]);
    await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
    expect(drained).toBe(false);
    answered();
    await draining;
    expect(mutation).toHaveBeenCalledTimes(1);
  });

  describe("downloadFile (OS-2050)", () => {
    let repo: string;
    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), "convoy-op-processor-"));
      await writeFile(join(repo, "a.bin"), Buffer.from([1, 2, 3]));
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await rm(repo, { recursive: true, force: true });
    });

    const op = (path: string) =>
      ({ _id: "op_1", profileId: "profile_1", kind: "downloadFile", pathId: "path_1", path, filePath: "a.bin", status: "pending", createdAt: 0 }) as unknown as PendingWorktreeOp;

    it("uploads the bytes to the op's upload URL and completes with the storageId", async () => {
      const mutation = vi.fn().mockResolvedValueOnce("https://upload.test/u").mockResolvedValue(null);
      const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ storageId: "st_1" }), { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

      processor.enqueue([op(repo)]);

      await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), GIT_WAIT);
      expect(mutation.mock.calls[0][1]).toMatchObject({ opId: "op_1", sessionId: "session_1" });
      expect(fetchMock).toHaveBeenCalledWith("https://upload.test/u", expect.objectContaining({ method: "POST" }));
      expect(Buffer.from(fetchMock.mock.calls[0][1].body)).toEqual(Buffer.from([1, 2, 3]));
      expect(mutation.mock.calls[1][1]).toMatchObject({ opId: "op_1", storageId: "st_1" });
    });

    it("fails the op when the upload is rejected", async () => {
      const mutation = vi.fn().mockResolvedValueOnce("https://upload.test/u").mockResolvedValue(null);
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500 })));
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

      processor.enqueue([op(repo)]);

      await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), GIT_WAIT);
      expect(mutation.mock.calls[1][1]).toMatchObject({ opId: "op_1", error: expect.stringMatching(/Upload failed: 500/) });
    });
  });
  describe("revertWorkingTree (OS-2234)", () => {
    let repo: string;
    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), "convoy-op-revert-tree-"));
      await runGit(repo, ["init", "--initial-branch=main"]);
      await writeFile(join(repo, "a.txt"), "a\n");
      await runGit(repo, ["add", "."]);
      await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"]);
    });
    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    const op = (path: string, filePaths?: string[]) =>
      ({ _id: "op_1", profileId: "profile_1", kind: "revertWorkingTree", pathId: "path_1", path, filePaths, status: "pending", createdAt: 0 }) as unknown as PendingWorktreeOp;

    it("reverts the listed files and completes the op", async () => {
      await writeFile(join(repo, "a.txt"), "changed\n");
      const mutation = vi.fn().mockResolvedValue(null);
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

      processor.enqueue([op(repo, ["a.txt"])]);

      await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
      expect(mutation.mock.calls[0][1]).toMatchObject({ opId: "op_1" });
      expect(mutation.mock.calls[0][1]).not.toHaveProperty("error");
      expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("a\n");
    });

    // Closest is the one above, whose report arrives; the session may be another one by then (CR OS-3359 round 4 #2).
    it("reports a finished revert again instead of repeating it", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const pending = { ...op(repo, ["a.txt"]), _id: "op_unreported" } as PendingWorktreeOp;
      await writeFile(join(repo, "a.txt"), "changed\n");
      const failed = vi.fn().mockRejectedValue(new Error("Function execution timed out")), onReportFailed = vi.fn();
      createWorktreeOpProcessor({ mutation: failed } as never, "session_1", "profile_1", [], onReportFailed).enqueue([pending]);
      await vi.waitFor(() => expect(onReportFailed).toHaveBeenCalledOnce(), GIT_WAIT);
      // The revert worked, so nothing says that it failed.
      expect(failed.mock.calls.map(([, args]) => args)).toEqual([{ opId: "op_unreported", sessionId: "session_1" }]);
      await writeFile(join(repo, "a.txt"), "later edit\n");
      const mutation = vi.fn().mockResolvedValue(null);
      createWorktreeOpProcessor({ mutation } as never, "session_2", "profile_1").enqueue([pending]);
      await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
      expect(mutation.mock.calls.map(([, args]) => args)).toEqual([{ opId: "op_unreported", sessionId: "session_2" }]);
      expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("later edit\n");
      vi.mocked(console.error).mockRestore();
    });

    it("fails the op without a file list", async () => {
      const mutation = vi.fn().mockResolvedValue(null);
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

      processor.enqueue([op(repo)]);

      await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
      expect(mutation.mock.calls[0][1]).toMatchObject({ opId: "op_1", error: "Missing file paths" });
    });
  });
  describe("gitLog and commitPatch (OS-2534)", () => {
    let repo: string;
    let hash: string;
    beforeEach(async () => {
      repo = await mkdtemp(join(tmpdir(), "convoy-op-history-"));
      await runGit(repo, ["init", "--initial-branch=main"]);
      await writeFile(join(repo, "a.txt"), "a\n");
      await runGit(repo, ["add", "."]);
      await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "init"]);
      hash = (await runGit(repo, ["rev-parse", "HEAD"])).stdout.trim();
    });
    afterEach(async () => {
      await rm(repo, { recursive: true, force: true });
    });

    const op = (kind: string, extra: Record<string, unknown>) =>
      ({ _id: "op_1", profileId: "profile_1", kind, pathId: "path_1", path: repo, status: "pending", createdAt: 0, ...extra }) as unknown as PendingWorktreeOp;

    async function result(pending: PendingWorktreeOp): Promise<Record<string, unknown>> {
      const mutation = vi.fn().mockResolvedValue(null);
      createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1").enqueue([pending]);
      await vi.waitFor(() => expect(mutation).toHaveBeenCalled(), GIT_WAIT);
      return mutation.mock.calls[0][1];
    }

    it("answers gitLog with the first page", async () => {
      const completion = await result(op("gitLog", {}));
      expect(JSON.parse(completion.resultJson as string)).toMatchObject({ commits: [{ hash, subject: "init" }] });
    });

    it("answers a branch-scoped gitLog with the branch's commits and its fork point (OS-2595)", async () => {
      await runGit(repo, ["checkout", "-q", "-b", "feature"]);
      await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "feature"]);
      const completion = await result(op("gitLog", { scope: "branch" }));
      expect(JSON.parse(completion.resultJson as string)).toMatchObject({
        commits: [{ subject: "feature" }],
        fork: { ref: "main", hash, behind: 0 },
      });
    });

    it("answers rescan with each branch's commits ahead of its origin branch and flags the default branch (OS-2992)", async () => {
      await runGit(repo, ["remote", "add", "origin", "/nowhere"]);
      await runGit(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
      await runGit(repo, ["branch", "-q", "--set-upstream-to=origin/main", "main"]);
      await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "unpushed"]);
      await runGit(repo, ["branch", "-q", "feature"]);
      const mutation = vi.fn().mockResolvedValue(null);
      createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1").enqueue([op("rescan", {})]);
      await vi.waitFor(() => expect(mutation.mock.calls.some(([, args]) => args?.opId === "op_1")).toBe(true), GIT_WAIT);
      const completion = mutation.mock.calls.find(([, args]) => args?.opId === "op_1")?.[1];
      const { refs } = JSON.parse(completion.resultJson as string) as { refs: Record<string, unknown>[] };
      expect(refs.find((ref) => ref.name === "main")).toEqual({ name: "main", isCurrent: true, remoteOnly: false, ahead: 1, isDefault: true, onOrigin: true });
      expect(refs.find((ref) => ref.name === "feature")).toEqual({ name: "feature", isCurrent: false, remoteOnly: false });
    });

    it("sends the path's last rescan again with the branches it has now, and nothing for a path nobody scanned (OS-3372)", async () => {
      await runGit(repo, ["branch", "-q", "gone"]);
      const mutation = vi.fn().mockResolvedValue(null);
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
      const lists = () => mutation.mock.calls.filter(([, args]) => args?.opId === "op_1").map(([, args]) => (JSON.parse(args.resultJson) as { refs: { name: string }[] }).refs.map((ref) => ref.name).sort());
      await processor.resendBranches(repo);
      expect(mutation).not.toHaveBeenCalled();

      processor.enqueue([op("rescan", {})]);
      await vi.waitFor(() => expect(lists()).toEqual([["gone", "main"]]), GIT_WAIT);
      await runGit(repo, ["branch", "-q", "-D", "gone"]);
      await processor.resendBranches(repo);
      expect(lists()).toEqual([["gone", "main"], ["main"]]);

      // A refused answer isn't kept: a rescan that is still pending reads the branches again (OS-3156).
      mutation.mockImplementation((_fn, args) => args?.opId ? Promise.reject(new Error("refused")) : Promise.resolve(null));
      await expect(processor.resendBranches(repo)).rejects.toThrow("refused");
      await runGit(repo, ["branch", "-q", "later"]);
      mutation.mockReset().mockResolvedValue(null);
      processor.enqueue([op("rescan", {})]);
      await vi.waitFor(() => expect(lists()).toEqual([["later", "main"]]), GIT_WAIT);
    });

    // Closest is "drain waits for the running op" above; no op stands for a resend (CR OS-3156 second merge #3, #6).
    it("a resend waits for the last answer, then sends nothing from a replaced folder; drain waits for it, refused or not", async () => {
      let problem: string | undefined, answer!: (value?: Error) => void;
      const mutation = vi.fn((_fn: unknown, args: { opId?: string }) => args.opId ? new Promise<null>((resolve, reject) => { answer = (error) => error ? reject(error) : resolve(null); }) : Promise.resolve(null));
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1", [repo], () => {}, () => problem);
      const sent = () => mutation.mock.calls.filter(([, args]) => args.opId).length;
      processor.enqueue([op("rescan", {})]);
      await vi.waitFor(() => expect(sent()).toBe(1), GIT_WAIT);
      const early = processor.resendBranches(repo);
      problem = "Another folder is in its place.";
      answer();
      await early;
      expect(sent()).toBe(1);
      mutation.mockClear();
      // The scan as each run ends too.
      expect(await processor.scanAndSync([repo])).toBe(false);
      expect(mutation).not.toHaveBeenCalled();

      problem = undefined;
      const late = processor.resendBranches(repo).catch((error: Error) => error.message);
      let drained = false;
      const draining = processor.drain().then(() => { drained = true; });
      await vi.waitFor(() => expect(sent()).toBe(1), GIT_WAIT);
      expect(drained).toBe(false);
      answer(new Error("refused"));
      await draining;
      expect(await late).toBe("refused");
    });

    // Closest is the one above, whose repository stays the project's.
    it("doesn't send the branches of another repository a link leads to by now (OS-3156)", async () => {
      const folder = await realpath(await mkdtemp(join(tmpdir(), "folder-")));
      const api = join(folder, "api");
      await runGit(folder, ["clone", "-q", repo, "api"]);
      const mutation = vi.fn().mockResolvedValue(null);
      const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1", [folder]);
      processor.enqueue([op("rescan", { path: api })]);
      await vi.waitFor(() => expect(mutation.mock.calls.some(([, args]) => args?.opId === "op_1")).toBe(true), GIT_WAIT);
      mutation.mockClear();
      await rm(api, { recursive: true, force: true, maxRetries: 20 });
      await symlink(repo, api, "junction");
      await processor.resendBranches(api);
      expect(mutation).not.toHaveBeenCalled();
      await rm(folder, { recursive: true, force: true, maxRetries: 20 });
    });

    describe("worktreeChanges vs main (OS-2596)", () => {
      const commitFile = async (file: string, content: string, message: string) => {
        await writeFile(join(repo, file), content);
        await runGit(repo, ["add", "."]);
        await runGit(repo, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message]);
      };
      const changedPaths = async (extra: Record<string, unknown>) => {
        const completion = await result(op("worktreeChanges", extra));
        const { patch } = JSON.parse(completion.resultJson as string) as { patch: string };
        return [...patch.matchAll(/^diff --git a\/(\S+)/gm)].map((match) => match[1]);
      };

      it("diffs the working tree against the merge-base: committed, uncommitted and untracked, not main's newer commits", async () => {
        await runGit(repo, ["checkout", "-q", "-b", "feature"]);
        await commitFile("committed.txt", "c\n", "feature work");
        await runGit(repo, ["checkout", "-q", "main"]);
        await commitFile("main-only.txt", "m\n", "main moves on");
        await runGit(repo, ["checkout", "-q", "feature"]);
        await writeFile(join(repo, "a.txt"), "edited\n");
        await writeFile(join(repo, "untracked.txt"), "u\n");

        expect(await changedPaths({ scope: "branch" })).toEqual(["a.txt", "committed.txt", "untracked.txt"]);
        expect(await changedPaths({})).toEqual(["a.txt", "untracked.txt"]);
      });

      it("takes the newer merge-base: origin/main when the branch started from it", async () => {
        await commitFile("fetched.txt", "f\n", "fetched");
        await runGit(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
        await runGit(repo, ["reset", "-q", "--hard", "HEAD~1"]);
        await runGit(repo, ["checkout", "-q", "-b", "feature", "origin/main"]);
        await commitFile("feature.txt", "x\n", "feature work");

        expect(await changedPaths({ scope: "branch" })).toEqual(["feature.txt"]);
      });

      it("fails when there is no default branch to compare with", async () => {
        await runGit(repo, ["branch", "-m", "trunk"]);

        expect((await result(op("worktreeChanges", { scope: "branch" }))).error).toBe("No default branch to compare with");
      });
    });

    it("answers commitPatch with the commit named in postRef", async () => {
      const completion = await result(op("commitPatch", { postRef: hash }));
      expect(JSON.parse(completion.resultJson as string)).toMatchObject({ patch: expect.stringContaining("+++ b/a.txt"), truncated: false });
    });

    it("fails commitPatch without a commit", async () => {
      expect(await result(op("commitPatch", {}))).toMatchObject({ error: "Missing commit hash" });
    });

    // The ops above run in one checkout; these must read the linked worktree, not its parent.
    it("reads a linked worktree's history and changes, then removes it and rescans the parent", async () => {
      const linked = `${repo}-feature`;
      try {
        await runGit(repo, ["worktree", "add", "-q", "-b", "feature", linked]);
        await runGit(linked, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "linked work"]);
        await writeFile(join(linked, "a.txt"), "edited\n");
        const log = await result(op("gitLog", { path: linked }));
        expect(JSON.parse(log.resultJson as string).commits[0]).toMatchObject({ subject: "linked work" });
        const changes = await result(op("worktreeChanges", { path: linked }));
        expect(JSON.parse(changes.resultJson as string).patch).toContain("+edited");
        expect(await readFile(join(repo, "a.txt"), "utf8")).toBe("a\n");

        // After the project's folder was replaced its worktree may be another checkout: nothing in it changes (OS-3358).
        const elsewhere = await mkdtemp(join(tmpdir(), "elsewhere-"));
        const revert = { path: linked, filePath: "a.txt" };
        expect((await result(op("revertWorkingFile", { ...revert, parentPath: elsewhere }))).error).toMatch(/doesn't belong/);
        await runGit(elsewhere, ["init", "-q"]);
        expect((await result(op("revertWorkingFile", { ...revert, parentPath: elsewhere }))).error).toMatch(/doesn't belong/);
        expect(await readFile(join(linked, "a.txt"), "utf8")).toBe("edited\n");
        expect(await result(op("revertWorkingFile", { ...revert, parentPath: repo }))).not.toHaveProperty("error");
        expect(await readFile(join(linked, "a.txt"), "utf8")).toBe("a\n");
        // A repository in the project's folder that became a link is not the project's either (CR OS-3359 #13).
        const folder = await realpath(await mkdtemp(join(tmpdir(), "folder-")));
        await symlink(linked, join(folder, "api"), "junction");
        await writeFile(join(linked, "a.txt"), "edited\n");
        for (const pending of [op("revertWorkingFile", { path: join(folder, "api"), filePath: "a.txt" }), op("revertWorkingFile", { path: repo, parentPath: join(folder, "api"), filePath: "a.txt" })]) {
          const refused = vi.fn().mockResolvedValue(null);
          createWorktreeOpProcessor({ mutation: refused } as never, "session_1", "profile_1", [folder]).enqueue([pending]);
          await vi.waitFor(() => expect(refused).toHaveBeenCalledTimes(1), GIT_WAIT);
          expect(refused.mock.calls[0][1].error).toMatch(/doesn't belong/);
        }
        expect(await readFile(join(linked, "a.txt"), "utf8")).toBe("edited\n");
        await runGit(linked, ["checkout", "-q", "--", "a.txt"]);
        await rm(elsewhere, { recursive: true, force: true, maxRetries: 20 });
        await rm(folder, { recursive: true, force: true, maxRetries: 20 });

        const mutation = vi.fn().mockResolvedValue(null);
        createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1").enqueue([op("remove", { path: linked, parentPath: repo })]);
        await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), GIT_WAIT);
        expect(mutation.mock.calls.map(([, args]) => args)).toEqual([
          expect.objectContaining({ scannedParentPaths: [repo], worktrees: [] }),
          expect.objectContaining({ opId: "op_1" }),
        ]);
        expect(mutation.mock.calls[1][1]).not.toHaveProperty("error");
        expect(existsSync(linked)).toBe(false);
      } finally {
        await rm(linked, { recursive: true, force: true, maxRetries: 20 });
      }
    });
  });
});

describe("syncRepos (OS-2521)", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "convoy-sync-repos-"));
    for (const name of ["old-app", "packages/api"]) {
      await mkdir(join(root, name), { recursive: true });
      await runGit(join(root, name), ["init", "--initial-branch=main"]);
    }
  });
  // A test can end while its unawaited worktree scan still runs git in the folder; Windows refuses to delete it then.
  afterEach(async () => {
    await rm(root, { recursive: true, force: true, maxRetries: 20 });
  });

  it("answers from the local scan while the publish is still pending", async () => {
    const mutation = vi.fn((..._args: unknown[]) => new Promise(() => {}));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    expect(await processor.syncRepos(root)).toEqual(["old-app", "packages/api"]);
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(1), GIT_WAIT);
    expect(mutation.mock.calls[0][1]).toMatchObject({
      path: root,
      repos: [{ path: join(root, "old-app"), relativePath: "old-app" }, { path: join(root, "packages/api"), relativePath: "packages/api" }],
    });
  });

  it("publishes an unchanged scan once, and retries after a failed publish", async () => {
    const mutation = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    const publishes = () => mutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/profiles:syncRepos");
    await processor.syncRepos(root);
    await vi.waitFor(() => expect(publishes()).toHaveLength(1), GIT_WAIT);
    await processor.syncRepos(root);
    await vi.waitFor(() => expect(publishes()).toHaveLength(2), GIT_WAIT);
    await processor.syncRepos(root);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(publishes()).toHaveLength(2);
  });

  it("with published, resolves once the server has the list", async () => {
    let publish!: () => void;
    const mutation = vi.fn((fn: unknown) => getFunctionName(fn as never) === "cli/profiles:syncRepos"
      ? new Promise<null>((resolve) => { publish = () => resolve(null); })
      : Promise.resolve(null));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    let done = false;
    const synced = processor.syncRepos(root, { published: true }).then(() => { done = true; });
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(1), GIT_WAIT);
    expect(done).toBe(false);
    publish();
    await synced;
    // Only a list the server has counts: a worker starts nothing before that (OS-3358).
    const offline = createWorktreeOpProcessor({ mutation: vi.fn().mockRejectedValue(new Error("offline")) } as never, "session_1", "profile_1");
    await expect(offline.syncRepos(root, { published: true })).rejects.toThrow("offline");
  });

  it("scans each repo's worktrees after publishing a changed list, and retries a failed scan", async () => {
    let failScan = true;
    const mutation = vi.fn(async (fn: unknown, _args?: unknown) => {
      if (getFunctionName(fn as never) === "cli/worktrees:sync" && failScan) {
        failScan = false;
        throw new Error("offline");
      }
      return null;
    });
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    const names = () => mutation.mock.calls.map(([fn]) => getFunctionName(fn as never));
    const app = join(root, "old-app");
    await runGit(app, ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "base"]);
    await runGit(app, ["worktree", "add", "-q", "-b", "feat/a", join(root, "wt-a")]);
    const hash = (await runGit(app, ["rev-parse", "HEAD"])).stdout.trim();

    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(names()).toEqual(["cli/profiles:syncRepos", "cli/worktrees:sync"]), GIT_WAIT);
    expect(mutation.mock.calls[1][1]).toMatchObject({
      scannedParentPaths: [app, join(root, "packages/api")],
      // Each worktree carries its HEAD commit for the sidebar's hover card.
      worktrees: [{ parentPath: app, path: await realpath(join(root, "wt-a")), branch: "feat/a", lastCommit: { hash, subject: "base" } }],
    });
    // The failed scan isn't remembered, so the next sync scans again (the list itself is already sent).
    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(names()).toEqual(["cli/profiles:syncRepos", "cli/worktrees:sync", "cli/worktrees:sync"]), GIT_WAIT);
    await processor.syncRepos(root, { published: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(names()).toHaveLength(3);
  });

  // Closest is the one below, whose folder still has a .git (CR OS-3358 round 3).
  it("a folder that is certainly no repository has no worktrees, when the caller vouches for the folder", async () => {
    const mutation = vi.fn().mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    const plain = await mkdtemp(join(tmpdir(), "convoy-plain-"));
    try {
      expect(await processor.scanAndSync([plain])).toBe(false);
      expect(mutation).not.toHaveBeenCalled();
      expect(await processor.scanAndSync([plain], { isFolder: true })).toBe(true);
      expect(mutation.mock.lastCall?.[1]).toMatchObject({ scannedParentPaths: [plain], worktrees: [] });
      // A repository that git can't read keeps its worktrees.
      await mkdir(join(plain, ".git"));
      expect(await processor.scanAndSync([plain], { isFolder: true })).toBe(false);
      expect(mutation).toHaveBeenCalledOnce();
    } finally { await rm(plain, { recursive: true, force: true, maxRetries: 20 }); }
  });

  it("retries a repo whose local worktree scan failed", async () => {
    const mutation = vi.fn().mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    const scans = () => mutation.mock.calls.filter(([fn]) => getFunctionName(fn) === "cli/worktrees:sync").map(([, args]) => args.scannedParentPaths);
    // A missing .git dir makes `git worktree list` fail in packages/api, as a git timeout would.
    await rm(join(root, "packages/api", ".git"), { recursive: true });
    await mkdir(join(root, "packages/api", ".git"));

    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(scans()).toEqual([[join(root, "old-app")]]), GIT_WAIT);
    await rm(join(root, "packages/api", ".git"), { recursive: true });
    await runGit(join(root, "packages/api"), ["init", "--initial-branch=main"]);
    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(scans()).toHaveLength(2), GIT_WAIT);
    expect(scans()[1]).toEqual([join(root, "old-app"), join(root, "packages/api")]);
  });

  it("a scan of a list published before an A → empty → A round trip doesn't stand in for the new one", async () => {
    const pendingScans: Array<() => void> = [];
    const mutation = vi.fn((fn: unknown, _args?: unknown) => getFunctionName(fn as never) === "cli/worktrees:sync"
      ? new Promise<null>((resolve) => pendingScans.push(() => resolve(null)))
      : Promise.resolve(null));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(pendingScans).toHaveLength(1), GIT_WAIT);
    await rm(join(root, "old-app"), { recursive: true });
    await rm(join(root, "packages"), { recursive: true });
    await processor.syncRepos(root, { published: true });
    for (const name of ["old-app", "packages/api"]) {
      await mkdir(join(root, name), { recursive: true });
      await runGit(join(root, name), ["init", "--initial-branch=main"]);
    }
    // The restored list is published while the first scan is still out.
    await processor.syncRepos(root, { published: true });
    pendingScans[0]();
    await vi.waitFor(() => expect(pendingScans).toHaveLength(2), GIT_WAIT);
  });

  it("a late scan of an older list never marks it sent", async () => {
    const pendingScans: Array<() => void> = [];
    const mutation = vi.fn((fn: unknown, _args?: unknown) => getFunctionName(fn as never) === "cli/worktrees:sync"
      ? new Promise<null>((resolve) => pendingScans.push(() => resolve(null)))
      : Promise.resolve(null));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    const published = () => mutation.mock.calls
      .filter(([fn]) => getFunctionName(fn as never) === "cli/profiles:syncRepos")
      .map(([, args]) => (args as { repos: unknown[] }).repos.length);

    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(pendingScans).toHaveLength(1), GIT_WAIT);
    // Both repos leave the folder while the first scan is still out, then come back.
    await rm(join(root, "old-app"), { recursive: true });
    await rm(join(root, "packages"), { recursive: true });
    await processor.syncRepos(root, { published: true });
    pendingScans[0]();
    for (const name of ["old-app", "packages/api"]) {
      await mkdir(join(root, name), { recursive: true });
      await runGit(join(root, name), ["init", "--initial-branch=main"]);
    }
    await processor.syncRepos(root, { published: true });
    expect(published()).toEqual([2, 0, 2]);
    // The returning list's worktrees are listed again: the empty publish dropped them on the server.
    await vi.waitFor(() => expect(pendingScans).toHaveLength(2), GIT_WAIT);
  });

  it("a published sync doesn't wait for the worktree scan", async () => {
    const mutation = vi.fn((fn: unknown) => getFunctionName(fn as never) === "cli/worktrees:sync" ? new Promise(() => {}) : Promise.resolve(null));
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    await processor.syncRepos(root, { published: true });
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(2), GIT_WAIT);
  });

  it("a folder it can't scan publishes nothing", async () => {
    const mutation = vi.fn().mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    await expect(processor.syncRepos(join(root, "missing"))).rejects.toThrow(/ENOENT/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mutation).not.toHaveBeenCalled();
  });

  it("a single-repo folder has no repo line and clears stored repos", async () => {
    const mutation = vi.fn().mockResolvedValue(null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");

    expect(await processor.syncRepos(join(root, "old-app"))).toEqual([]);
    await vi.waitFor(() => expect(mutation).toHaveBeenCalledTimes(1), GIT_WAIT);
    expect(mutation.mock.calls[0][1]).toMatchObject({ path: join(root, "old-app"), repos: [] });
  });
});

// Spec: docs/specs/cli-worktrees.md#automatic-cleanup. The scans above publish repos, not worktrees.
describe("worktree scans during cleanup", () => {
  it("never publishes a worktree that cleanup is removing, so no new thread can pick it", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "convoy-scan-cleanup-")));
    const repo = join(root, "repo");
    await mkdir(repo);
    await runGit(repo, ["init", "-q", "-b", "main"]);
    await runGit(repo, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "initial"]);
    await runGit(repo, ["worktree", "add", "-q", "-b", "feat/going", join(root, "going")]);
    await runGit(repo, ["worktree", "add", "-q", "-b", "feat/staying", join(root, "staying")]);
    const mutation = vi.fn(async (..._args: unknown[]) => null);
    const processor = createWorktreeOpProcessor({ mutation } as never, "session_1", "profile_1");
    worktreesBeingRemoved.add(join(root, "going"));
    try {
      await processor.scanAndSync([repo]);
      const synced = mutation.mock.calls.find(([fn]) => getFunctionName(fn as never) === "cli/worktrees:sync")?.[1] as { worktrees: { path: string }[] };
      expect(synced.worktrees.map((worktree) => worktree.path)).toEqual([join(root, "staying")]);
    } finally {
      worktreesBeingRemoved.clear();
      await rm(root, { recursive: true, force: true });
    }
  });
});
