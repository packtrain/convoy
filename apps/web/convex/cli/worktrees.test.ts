import * as cliProfilesRepo from "./lib/cliProfilesRepo";
import { expect, test, describe, vi, beforeEach, afterEach } from "vitest";
import { api } from "../_generated/api";
import { createTestContext } from "../../convex-testing";
import { buildPathEntry } from "../../convex-testing/builders";
import { mergeProfilePaths, mergeWorktreeEntries, setProfilePathsIfChanged } from "./lib/cliProfilesRepo";

describe("cli worktrees", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function setup() {
    const ctx = createTestContext();
    const { user, project, asUser, t } = await ctx.setupProject();

    const apiKeyResult = await asUser.mutation(api.apiKeys.core.create, {
      name: "CLI Key",
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
    });

    const repoPath = buildPathEntry({
      path: "/home/dev/repo",
      gitRemoteUrl: "git@github.com:acme/repo.git",
    });
    const profile = await ctx.cliProfile(user._id, project._id, {
      paths: [repoPath],
    });
    const session = await ctx.cliSession(profile._id, apiKeyResult.id);

    return {
      ctx,
      user,
      project,
      asUser,
      t,
      apiKey: apiKeyResult.key,
      profile,
      repoPath,
      session,
    };
  }

  describe("threads.create with worktree spec", () => {
    test("keeps the parent checkout when an existing worktree disappears from discovery", async () => {
      const s = await setup();
      const entry = buildPathEntry({ path: "/wt/existing", kind: "worktree", parentPathId: s.repoPath.id, branch: "feat/existing" });
      await s.t.run(async (ctx) => {
        await ctx.db.patch("cliProfiles", s.profile._id, { paths: [s.repoPath, entry] });
      });
      const threadId = await s.asUser.mutation(api.cli.threads.core.create, {
        profileId: s.profile._id, pathId: entry.id, cliType: "claude-code", content: "Review this worktree",
      });
      await s.t.mutation(api.cli.worktrees.sync, {
        profileId: s.profile._id, sessionId: s.session._id, apiKey: s.apiKey,
        scannedParentPaths: [s.repoPath.path], worktrees: [],
      });
      const pending = await s.t.query(api.cli.threads.lists.listPendingThreads, { profileId: s.profile._id, apiKey: s.apiKey });
      expect(pending.find((item) => item._id === threadId)?.worktree).toMatchObject({
        parentPathId: s.repoPath.id, parentPath: s.repoPath.path,
        parentGitRemoteUrl: s.repoPath.gitRemoteUrl, branch: "feat/existing", status: "created",
      });
    });

    test("stores a pending spec and exposes it via listPendingThreads", async () => {
      const s = await setup();

      const threadId = await s.asUser.mutation(api.cli.threads.core.create, {
        profileId: s.profile._id,
        pathId: s.repoPath.id,
        cliType: "claude-code",
        content: "Fix the login bug",
        worktree: {
          parentPathId: s.repoPath.id,
          branch: "feat/fix-login",
          baseRef: "main",
          startFromOrigin: true,
        },
      });

      const pending = await s.t.query(api.cli.threads.lists.listPendingThreads, {
        profileId: s.profile._id,
        apiKey: s.apiKey,
      });
      const item = pending.find((chat) => chat._id === threadId);
      expect(item?.workingDirectory).toBe(s.repoPath.path);
      expect(item?.worktree).toMatchObject({
        parentPathId: s.repoPath.id,
        branch: "feat/fix-login",
        baseRef: "main",
        startFromOrigin: true,
        status: "pending",
      });
    });

    test("rejects mismatched parent, worktree parents, and invalid branches", async () => {
      const s = await setup();
      const base = {
        profileId: s.profile._id,
        cliType: "claude-code" as const,
        content: "hello",
      };

      await expect(
        s.asUser.mutation(api.cli.threads.core.create, {
          ...base,
          pathId: s.repoPath.id,
          worktree: { parentPathId: "other-path", branch: "feat/x" },
        })
      ).rejects.toThrow("Worktree parent must match the selected path");

      await expect(
        s.asUser.mutation(api.cli.threads.core.create, {
          ...base,
          pathId: s.repoPath.id,
          worktree: { parentPathId: s.repoPath.id, branch: "bad..branch" },
        })
      ).rejects.toThrow("Invalid worktree branch name");

      const worktreeEntry = buildPathEntry({
        path: "/home/dev/repo-worktrees/feat-x",
        kind: "worktree",
        parentPathId: s.repoPath.id,
        branch: "feat/x",
      });
      await s.t.run(async (runCtx) => {
        await runCtx.db.patch("cliProfiles", s.profile._id, {
          paths: [s.repoPath, worktreeEntry],
        });
      });
      await expect(
        s.asUser.mutation(api.cli.threads.core.create, {
          ...base,
          pathId: worktreeEntry.id,
          worktree: { parentPathId: worktreeEntry.id, branch: "feat/y" },
        })
      ).rejects.toThrow("Worktrees can only be created from a repository path");
    });
  });

  describe("resolveCreated", () => {
    test("returns canonical workspace state at run start without another profile read", async () => {
      const s = await setup();
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: "/stale-snapshot",
        git: {
          previousWorkingDirectory: "/removed",
          worktree: { parentPathId: s.repoPath.id, branch: "feat/fix", status: "pending" },
        },
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      const message = await s.ctx.cliMessage(thread._id, s.profile._id);
      const reads = vi.spyOn(cliProfilesRepo, "getCliProfileById");
      try {
        const started = await s.t.mutation(api.cli.messages.startRunResponse, {
          threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
          userMessageIds: [message._id],
        });
        expect(started).toMatchObject({ workspace: {
          pathId: s.repoPath.id, path: s.repoPath.path, previousPath: "/removed",
          worktree: {
            parentPathId: s.repoPath.id, parentPath: s.repoPath.path,
            parentGitRemoteUrl: s.repoPath.gitRemoteUrl, branch: "feat/fix", status: "pending",
          },
        } });
        expect(reads).toHaveBeenCalledTimes(1);
      } finally {
        reads.mockRestore();
      }
    });

    test("loads the profile once when reading a claimed workspace", async () => {
      const s = await setup();
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: s.repoPath.path,
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      const reads = vi.spyOn(cliProfilesRepo, "getCliProfileById");
      try {
        await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
          threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
        });
        expect(reads).toHaveBeenCalledTimes(1);
      } finally {
        reads.mockRestore();
      }
    });

    test("rejects container threads even if stale data carries a live claim", async () => {
      const s = await setup();
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        kind: "group", claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      await expect(s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      })).rejects.toThrow("Groups and workflow runs cannot be processed by a CLI");
    });

    test("acknowledges recovery context only for the matching completed run", async () => {
      const s = await setup();
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        path: s.repoPath.path, pathId: s.repoPath.id,
        git: { previousWorkingDirectory: "/removed" },
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      const message = await s.ctx.cliMessage(thread._id, s.profile._id, {
        role: "assistant", status: "streaming", claimedBySessionId: s.session._id,
      });
      const args = { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey };
      await s.t.mutation(api.cli.messages.complete, { ...args,
        workspaceNotice: { previousPath: "/older", path: s.repoPath.path },
      });
      expect(await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      })).toMatchObject({ previousPath: "/removed" });
      await s.t.mutation(api.cli.messages.complete, { ...args,
        workspaceNotice: { previousPath: "/removed", path: s.repoPath.path },
      });
      expect(await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      })).not.toHaveProperty("previousPath");
    });

    test("repairs a claimed thread after discovery prunes its worktree", async () => {
      const s = await setup();
      const threadId = await s.asUser.mutation(api.cli.threads.core.create, {
        profileId: s.profile._id, pathId: s.repoPath.id, cliType: "claude-code", content: "Continue",
        worktree: { parentPathId: s.repoPath.id, branch: "feat/fix" },
      });
      await s.t.mutation(api.cli.worktrees.resolveCreated, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey, path: "/wt/removed", branch: "feat/fix",
      });
      await s.t.mutation(api.cli.worktrees.sync, {
        profileId: s.profile._id, sessionId: s.session._id, apiKey: s.apiKey,
        scannedParentPaths: [s.repoPath.path], worktrees: [],
      });
      await s.t.mutation(api.cli.threads.runControl.claimThread, { threadId, sessionId: s.session._id, apiKey: s.apiKey, leaseMs: 120000 });
      await s.t.mutation(api.cli.worktrees.resolveExecutionWorkspace, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey,
        expectedPath: "/wt/removed", path: s.repoPath.path, repositoryId: "repository-1", branch: "main",
      });
      const workspace = await s.t.query(api.cli.worktrees.getExecutionWorkspace, { threadId, sessionId: s.session._id, apiKey: s.apiKey });
      expect(workspace).toEqual({ pathId: s.repoPath.id, path: s.repoPath.path, previousPath: "/wt/removed" });
      const thread = await s.asUser.query(api.cli.threads.core.get, { threadId });
      expect(thread?.branch).toBe("main");
      await expect(s.t.mutation(api.cli.worktrees.resolveExecutionWorkspace, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey,
        expectedPath: "/wt/removed", path: "/somewhere-else", repositoryId: "repository-1", branch: "main",
      })).rejects.toThrow("Thread working directory changed");
      const op = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: s.repoPath.path,
      });
      // Release the recovered thread before enqueueing Undo in the parent.
      await s.t.mutation(api.cli.threads.runControl.releaseClaim, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey,
      });
      const opId = await s.asUser.mutation(api.cli.worktreeOps.enqueue, {
        profileId: s.profile._id, pathId: s.repoPath.id, kind: "revertRun",
        preRef: `refs/convoy/checkpoints/${threadId}/old-run/pre`,
      });
      expect(await s.asUser.query(api.cli.worktreeOps.get, { opId }))
        .toMatchObject({ allowLegacyCheckpoint: false });
      const safeOpId = await s.asUser.mutation(api.cli.worktreeOps.enqueue, {
        profileId: s.profile._id, pathId: s.repoPath.id, kind: "revertRun",
        preRef: `refs/convoy/checkpoints/${op._id}/old-run/pre`,
      });
      expect(await s.asUser.query(api.cli.worktreeOps.get, { opId: safeOpId }))
        .toMatchObject({ allowLegacyCheckpoint: true });
      await s.t.mutation(api.cli.threads.runControl.claimThread, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey, leaseMs: 120000,
      });
      const otherSession = await s.ctx.cliSession(s.profile._id, s.session.apiKeyId);
      await expect(s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId, sessionId: otherSession._id, apiKey: s.apiKey,
      })).rejects.toThrow("not claimed by this session");
      vi.setSystemTime(Date.now() + 120001);
      await expect(s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId, sessionId: s.session._id, apiKey: s.apiKey,
      })).rejects.toThrow("not claimed by this session");
    });

    test("registers the worktree path and repoints the thread; idempotent", async () => {
      const s = await setup();
      const threadId = await s.asUser.mutation(api.cli.threads.core.create, {
        profileId: s.profile._id,
        pathId: s.repoPath.id,
        cliType: "claude-code",
        content: "Fix it",
        worktree: { parentPathId: s.repoPath.id, branch: "feat/fix" },
      });

      const worktreePath = "/home/dev/repo-worktrees/feat-fix";
      const resolveArgs = {
        threadId,
        sessionId: s.session._id,
        path: worktreePath,
        branch: "feat/fix",
        apiKey: s.apiKey,
      };
      await s.t.mutation(api.cli.worktrees.resolveCreated, resolveArgs);
      await s.t.mutation(api.cli.worktrees.resolveCreated, resolveArgs);

      const { thread, profile } = await s.t.run(async (runCtx) => ({
        thread: await runCtx.db.get("cliThreads", threadId),
        profile: await runCtx.db.get("cliProfiles", s.profile._id),
      }));

      const worktreeEntries = profile!.paths.filter((path) => path.kind === "worktree");
      expect(worktreeEntries).toHaveLength(1);
      expect(worktreeEntries[0]).toMatchObject({
        path: worktreePath,
        branch: "feat/fix",
        parentPathId: s.repoPath.id,
        gitRemoteUrl: s.repoPath.gitRemoteUrl,
      });

      expect(thread?.pathId).toBe(worktreeEntries[0]!.id);
      expect(thread?.path).toBe(worktreePath);
      expect(thread?.git?.worktree?.status).toBe("created");
    });

    test("rejects when the thread has no worktree spec", async () => {
      const s = await setup();
      const threadId = await s.asUser.mutation(api.cli.threads.core.create, {
        profileId: s.profile._id,
        pathId: s.repoPath.id,
        cliType: "claude-code",
        content: "No worktree here",
      });

      await expect(
        s.t.mutation(api.cli.worktrees.resolveCreated, {
          threadId,
          sessionId: s.session._id,
          path: "/tmp/x",
          branch: "feat/x",
          apiKey: s.apiKey,
        })
      ).rejects.toThrow("Thread has no pending worktree");
    });
  });

  describe("moveThread", () => {
    const target = "/home/dev/repo-worktrees/feat-x";
    const move = { path: target, repositoryId: "repository-1", worktreeId: "worktree-1", branch: "feat/x" };

    async function runningLocalThread(s: Awaited<ReturnType<typeof setup>>) {
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: s.repoPath.path,
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      const message = await s.ctx.cliMessage(thread._id, s.profile._id, {
        role: "assistant", status: "streaming", claimedBySessionId: s.session._id,
      });
      return { thread, message };
    }

    test("repoints a running local thread at the worktree for its next run", async () => {
      const s = await setup();
      const { thread, message } = await runningLocalThread(s);

      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });

      const workspace = await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      });
      expect(workspace).toMatchObject({
        path: target, previousPath: s.repoPath.path, movedByAgent: true,
        worktree: {
          parentPathId: s.repoPath.id, parentPath: s.repoPath.path, parentGitRemoteUrl: s.repoPath.gitRemoteUrl,
          repositoryId: "repository-1", worktreeId: "worktree-1", branch: "feat/x", status: "created",
        },
      });
      const profile = await s.t.run((ctx) => ctx.db.get("cliProfiles", s.profile._id));
      expect(profile?.paths.find((path) => path.id === workspace.pathId))
        .toMatchObject({ path: target, kind: "worktree", parentPathId: s.repoPath.id, branch: "feat/x" });
      expect((await s.asUser.query(api.cli.threads.core.get, { threadId: thread._id }))?.branch).toBe("feat/x");

      // The current run still finishes in the old checkout: its reports must not undo the move.
      await s.t.mutation(api.cli.threads.runControl.reportExecutionBranch, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey, branch: "main", path: s.repoPath.path,
      });
      await s.t.mutation(api.cli.threads.runControl.reportPullRequest, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey, path: s.repoPath.path,
        pullRequest: {
          provider: "github", number: 1, title: "Old branch", url: "https://github.com/acme/repo/pull/1",
          state: "open", headBranch: "main", baseBranch: "main", capturedAt: Date.now(),
        },
      });
      await s.t.mutation(api.cli.messages.complete, { messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey });
      const after = await s.asUser.query(api.cli.threads.core.get, { threadId: thread._id });
      expect(after?.branch).toBe("feat/x");
      expect(after?.pullRequest).toBeUndefined();
      expect(await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      })).toMatchObject({ previousPath: s.repoPath.path, movedByAgent: true });
    });

    test("the next completed run acknowledges the move", async () => {
      const s = await setup();
      const { thread, message } = await runningLocalThread(s);
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });

      await s.t.mutation(api.cli.messages.complete, {
        messageId: message._id, sessionId: s.session._id, apiKey: s.apiKey,
        workspaceNotice: { previousPath: s.repoPath.path, path: target },
      });

      const workspace = await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      });
      expect(workspace).not.toHaveProperty("previousPath");
      expect(workspace).not.toHaveProperty("movedByAgent");
    });

    test("a folder thread can't move into a worktree; its repo thread can (OS-2647)", async () => {
      const s = await setup();
      const folder = buildPathEntry({ path: "/home/dev/acme" });
      const repo = buildPathEntry({ path: "/home/dev/acme/new-app", label: "new-app", kind: "repo", parentPathId: folder.id });
      await s.t.run(async (ctx) => {
        await ctx.db.patch("cliProfiles", s.profile._id, { paths: [folder, repo] });
      });
      const onFolder = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { pathId: folder.id, path: folder.path });
      const onRepo = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { pathId: repo.id, path: repo.path });
      const worktree = { ...move, path: "/home/dev/acme/new-app-worktrees/feat-x" };

      await expect(s.t.mutation(api.cli.worktrees.moveThread, { threadId: onFolder._id, apiKey: s.apiKey, ...worktree }))
        .rejects.toThrow(/holds several git repositories/);
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: onRepo._id, apiKey: s.apiKey, ...worktree });
      const stored = await s.t.run((ctx) => ctx.db.get("cliThreads", onRepo._id));
      expect(stored?.git?.worktree?.parentPathId).toBe(repo.id);
      // A repo's worktree still belongs to the folder; a single repo's worktree has none.
      const profile = await s.t.run((ctx) => ctx.db.get("cliProfiles", s.profile._id));
      const { toExecutionWorkspace } = await import("./lib/validators");
      expect(toExecutionWorkspace(stored!, profile!).projectFolder).toBe(folder.path);
      expect(toExecutionWorkspace({ ...stored!, pathId: s.repoPath.id, git: undefined }, { ...profile!, paths: [s.repoPath] }).projectFolder).toBeUndefined();
      // A vanished repo moves to the nearest configured path holding it, whatever the order.
      const outer = buildPathEntry({ path: "/home/dev" });
      const gone = { ...stored!, pathId: "gone", path: repo.path, git: undefined };
      for (const paths of [[outer, folder], [folder, outer]]) {
        expect(toExecutionWorkspace(gone, { ...profile!, paths }).pathId).toBe(folder.id);
      }
    });

    test("moves a worktree thread to another worktree of the same repository only", async () => {
      const s = await setup();
      const entry = buildPathEntry({ path: "/wt/old", kind: "worktree", parentPathId: s.repoPath.id, branch: "feat/old" });
      await s.t.run(async (ctx) => {
        await ctx.db.patch("cliProfiles", s.profile._id, { paths: [s.repoPath, entry] });
      });
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: entry.id, path: entry.path,
        git: { worktree: { parentPathId: s.repoPath.id, repositoryId: "repository-1", worktreeId: "old", branch: "feat/old", status: "created" } },
      });

      await expect(s.t.mutation(api.cli.worktrees.moveThread, {
        threadId: thread._id, apiKey: s.apiKey, ...move, repositoryId: "other-repository",
      })).rejects.toThrow("The parent checkout no longer matches this thread's repository");
      await expect(s.t.mutation(api.cli.worktrees.moveThread, {
        threadId: thread._id, apiKey: s.apiKey, ...move, path: s.repoPath.path,
      })).rejects.toThrow("Not a linked worktree of this thread's repository");

      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });
      const stored = await s.t.run((ctx) => ctx.db.get("cliThreads", thread._id));
      expect(stored).toMatchObject({
        path: target,
        git: { previousWorkingDirectory: "/wt/old", worktree: { worktreeId: "worktree-1", branch: "feat/x", status: "created" } },
      });
    });

    test("refuses legacy Undo checkpoints in the new checkout", async () => {
      const s = await setup();
      const { thread } = await runningLocalThread(s);
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });
      await s.t.mutation(api.cli.threads.runControl.releaseClaim, { threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey });

      const stored = await s.t.run((ctx) => ctx.db.get("cliThreads", thread._id));
      const opId = await s.asUser.mutation(api.cli.worktreeOps.enqueue, {
        profileId: s.profile._id, pathId: stored!.pathId, kind: "revertRun",
        preRef: `refs/convoy/checkpoints/${thread._id}/old-run/pre`,
      });
      expect(await s.asUser.query(api.cli.worktreeOps.get, { opId })).toMatchObject({ allowLegacyCheckpoint: false });
    });

    test("keeps the checkout the run is still in protected from discards and removal", async () => {
      const s = await setup();
      const entry = buildPathEntry({ path: "/wt/old", kind: "worktree", parentPathId: s.repoPath.id, branch: "feat/old" });
      await s.t.run(async (ctx) => {
        await ctx.db.patch("cliProfiles", s.profile._id, { paths: [s.repoPath, entry] });
      });
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: entry.id, path: entry.path,
        git: { worktree: { parentPathId: s.repoPath.id, repositoryId: "repository-1", worktreeId: "old", branch: "feat/old", status: "created" } },
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });

      await expect(s.asUser.mutation(api.cli.worktreeOps.enqueue, {
        profileId: s.profile._id, pathId: entry.id, kind: "revertWorkingFile", filePath: "src/index.ts",
      })).rejects.toThrow("A thread is currently running in this working directory");
      await expect(s.asUser.mutation(api.cli.worktreeOps.enqueue, {
        profileId: s.profile._id, pathId: entry.id, kind: "remove",
      })).rejects.toThrow("A thread is currently running in this worktree");
    });

    test("a second move keeps the directory the run is in as the previous one", async () => {
      const s = await setup();
      const { thread } = await runningLocalThread(s);
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });
      await s.t.mutation(api.cli.worktrees.moveThread, {
        threadId: thread._id, apiKey: s.apiKey, ...move, path: "/home/dev/repo-worktrees/feat-y", worktreeId: "worktree-2", branch: "feat/y",
      });

      await s.t.mutation(api.cli.threads.runControl.reportExecutionBranch, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey, branch: "main", path: s.repoPath.path,
      });
      expect((await s.asUser.query(api.cli.threads.core.get, { threadId: thread._id }))?.branch).toBe("feat/y");
      expect(await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      })).toMatchObject({ path: "/home/dev/repo-worktrees/feat-y", previousPath: s.repoPath.path, movedByAgent: true });
    });

    test("moving back to the directory the run is in clears the pending move", async () => {
      const s = await setup();
      const entry = buildPathEntry({ path: "/wt/old", kind: "worktree", parentPathId: s.repoPath.id, branch: "feat/old" });
      await s.t.run(async (ctx) => {
        await ctx.db.patch("cliProfiles", s.profile._id, { paths: [s.repoPath, entry] });
      });
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: entry.id, path: entry.path,
        git: { worktree: { parentPathId: s.repoPath.id, repositoryId: "repository-1", worktreeId: "old", branch: "feat/old", status: "created" } },
        claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 120000,
      });
      await s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move });
      await s.t.mutation(api.cli.worktrees.moveThread, {
        threadId: thread._id, apiKey: s.apiKey, ...move, path: entry.path, worktreeId: "old", branch: "feat/old",
      });

      const workspace = await s.t.query(api.cli.worktrees.getExecutionWorkspace, {
        threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey,
      });
      expect(workspace).toMatchObject({ pathId: entry.id, path: entry.path });
      expect(workspace).not.toHaveProperty("previousPath");
      expect(workspace).not.toHaveProperty("movedByAgent");
    });

    test("rejects a thread whose worktree is still pending", async () => {
      const s = await setup();
      const thread = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: s.repoPath.path,
        git: { worktree: { parentPathId: s.repoPath.id, branch: "feat/fix", status: "pending" } },
      });
      await expect(s.t.mutation(api.cli.worktrees.moveThread, { threadId: thread._id, apiKey: s.apiKey, ...move }))
        .rejects.toThrow("The thread's worktree is still being created");
    });
  });

  describe("sync", () => {
    test("adds, keeps stable ids, and prunes scanned worktrees", async () => {
      const s = await setup();
      const syncArgs = {
        profileId: s.profile._id,
        sessionId: s.session._id,
        apiKey: s.apiKey,
      };

      await s.t.mutation(api.cli.worktrees.sync, {
        ...syncArgs,
        scannedParentPaths: [s.repoPath.path],
        worktrees: [
          { parentPath: s.repoPath.path, path: "/wt/a", branch: "feat/a", lastCommit: { hash: "abc123", subject: "Add a", committedAt: 1_700_000_000_000 } },
          { parentPath: s.repoPath.path, path: "/wt/b", branch: "feat/b" },
        ],
      });

      const firstPaths = await s.t.run(async (runCtx) => (await runCtx.db.get("cliProfiles", s.profile._id))!.paths);
      const firstA = firstPaths.find((path) => path.path === "/wt/a");
      expect(firstPaths.filter((path) => path.kind === "worktree")).toHaveLength(2);
      expect(firstA?.lastCommit).toEqual({ hash: "abc123", subject: "Add a", committedAt: 1_700_000_000_000 });

      // Re-sync: /wt/a survives with the same id, /wt/b was removed on disk.
      await s.t.mutation(api.cli.worktrees.sync, {
        ...syncArgs,
        scannedParentPaths: [s.repoPath.path],
        worktrees: [{ parentPath: s.repoPath.path, path: "/wt/a", branch: "feat/a" }],
      });

      const secondPaths = await s.t.run(async (runCtx) => (await runCtx.db.get("cliProfiles", s.profile._id))!.paths);
      const worktrees = secondPaths.filter((path) => path.kind === "worktree");
      expect(worktrees).toHaveLength(1);
      expect(worktrees[0]!.id).toBe(firstA!.id);
      expect(secondPaths.some((path) => path.id === s.repoPath.id)).toBe(true);
    });

    test("ignores unknown parents and main-checkout collisions", async () => {
      const s = await setup();

      await s.t.mutation(api.cli.worktrees.sync, {
        profileId: s.profile._id,
        sessionId: s.session._id,
        apiKey: s.apiKey,
        scannedParentPaths: [s.repoPath.path],
        worktrees: [
          { parentPath: "/unknown/repo", path: "/wt/x", branch: "feat/x" },
          // The main checkout must never become a worktree entry.
          { parentPath: s.repoPath.path, path: s.repoPath.path, branch: "main" },
        ],
      });

      const paths = await s.t.run(async (runCtx) => (await runCtx.db.get("cliProfiles", s.profile._id))!.paths);
      expect(paths.filter((path) => path.kind === "worktree")).toHaveLength(0);
    });

    /**
     * The CLI re-syncs on every connect and after every worktree op, usually with
     * an identical scan, and `sync` writes through `setProfilePathsIfChanged`
     * (OS-1721). Exercises that helper against a *stored* document, which is where
     * absent-vs-`undefined` fields decide whether the skip fires at all;
     * `patch.test.ts` covers the predicate over plain objects.
     */
    test("setProfilePathsIfChanged skips a stored path list it matches", async () => {
      const s = await setup();
      const syncArgs = {
        profileId: s.profile._id,
        sessionId: s.session._id,
        apiKey: s.apiKey,
      };

      await s.t.mutation(api.cli.worktrees.sync, {
        ...syncArgs,
        scannedParentPaths: [s.repoPath.path],
        worktrees: [{ parentPath: s.repoPath.path, path: "/wt/a", branch: "feat/a" }],
      });

      const { unchanged, changed } = await s.t.run(async (runCtx) => {
        const profile = (await runCtx.db.get("cliProfiles", s.profile._id))!;
        return {
          unchanged: await setProfilePathsIfChanged(runCtx, profile, [...profile.paths]),
          changed: await setProfilePathsIfChanged(runCtx, profile, profile.paths.slice(1)),
        };
      });

      expect(unchanged).toBe(false);
      expect(changed).toBe(true);
    });
  });

  describe("automatic cleanup", () => {
    const DAY = 24 * 60 * 60 * 1000;

    async function setupCleanup(scope: "team" | "user" = "team") {
      const s = await setup();
      const environmentId = await s.t.run((db) => db.db.insert("environments", scope === "team"
        ? { scope, organizationId: s.project.organizationId, projectIds: [s.project._id], connectedProjectIds: [s.project._id], createdBy: s.user._id, name: "Box", mode: "isolated", createdAt: 0, isDeleted: false }
        : { scope, userId: s.user._id, apiKeyId: s.session.apiKeyId, availability: "all", name: "Laptop", mode: "isolated", createdAt: 0, isDeleted: false }));
      await s.t.run((db) => db.db.patch("cliProfiles", s.profile._id, { environmentId }));
      return { ...s, environmentId };
    }

    async function worktreeWithThread(s: Awaited<ReturnType<typeof setup>>, branch: string, thread: Parameters<typeof s.ctx.cliThread>[3] = {}) {
      const entry = buildPathEntry({ path: `/home/dev/repo-worktrees/${branch}`, kind: "worktree", parentPathId: s.repoPath.id, branch });
      await s.t.run(async (db) => {
        const profile = await db.db.get("cliProfiles", s.profile._id);
        await db.db.patch("cliProfiles", s.profile._id, { paths: [...profile!.paths, entry] });
      });
      const created = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: entry.id, path: entry.path,
        git: { worktree: { parentPathId: s.repoPath.id, parentPath: s.repoPath.path, branch, baseRef: "main", startFromOrigin: true, status: "created" } },
        ...thread,
      });
      return { entry, thread: created };
    }

    const plan = (s: Awaited<ReturnType<typeof setup>>, freePercent = 50) =>
      s.t.mutation(api.cli.worktrees.planCleanup, { sessionId: s.session._id, apiKey: s.apiKey, freePercent });

    test("is off without an environment and on a user's own environment by default, and then clears the oversized flag", async () => {
      const s = await setup();
      await worktreeWithThread(s, "feat/old", { lastActivityAt: Date.now() - 30 * DAY });
      expect(await plan(s, 1)).toEqual({ enabled: false, worktrees: [] });

      const personal = await setupCleanup("user");
      await worktreeWithThread(personal, "feat/old", { lastActivityAt: Date.now() - 30 * DAY });
      await personal.t.run((db) => db.db.patch("cliProfiles", personal.profile._id, { oversizedWorktrees: [{ path: "/x", bytes: 9 }] }));
      expect(await plan(personal, 1)).toEqual({ enabled: false, worktrees: [] });
      expect((await personal.t.run((db) => db.db.get("cliProfiles", personal.profile._id)))?.oversizedWorktrees).toBeUndefined();
      await personal.asUser.mutation(api.cli.environments.setWorktreeCleanup, { environmentId: personal.environmentId, enabled: true, idleDays: 3 });
      expect((await plan(personal)).worktrees).toMatchObject([{ reason: "idle" }]);
    });

    test("picks done and idle worktrees, never a busy one, and under disk pressure every one unused for an hour", async () => {
      const s = await setupCleanup();
      const done = await worktreeWithThread(s, "feat/done", { doneAt: Date.now() - 2 * DAY, isMarkedDone: true, lastActivityAt: Date.now() - 2 * DAY });
      // An inline fork under a done thread doesn't hold its worktree.
      const fork = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: done.entry.id, path: done.entry.path, git: done.thread.git, inlineForkOf: done.thread._id, lastActivityAt: Date.now() - 2 * DAY,
      });
      const idle = await worktreeWithThread(s, "feat/idle", { lastActivityAt: Date.now() - 8 * DAY });
      const recent = await worktreeWithThread(s, "feat/recent", { lastActivityAt: Date.now() - DAY });
      const older = await worktreeWithThread(s, "feat/older", { lastActivityAt: Date.now() - 3 * DAY });
      await worktreeWithThread(s, "feat/just-used", { lastActivityAt: Date.now() - 30 * 60_000 });
      await worktreeWithThread(s, "feat/queued", { lastActivityAt: Date.now() - 9 * DAY, hasPendingUserMessages: true });
      await worktreeWithThread(s, "feat/running", { lastActivityAt: Date.now() - 9 * DAY, claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 60_000 });

      expect((await plan(s)).worktrees).toEqual([
        { pathId: done.entry.id, path: done.entry.path, parentPath: s.repoPath.path, branch: "feat/done", threadIds: [done.thread._id, fork._id], reason: "done" },
        expect.objectContaining({ pathId: idle.entry.id, reason: "idle" }),
      ]);
      expect((await plan(s, 10)).worktrees.map((worktree) => [worktree.pathId, worktree.reason])).toEqual([
        [done.entry.id, "done"], [idle.entry.id, "idle"], [older.entry.id, "disk"], [recent.entry.id, "disk"],
      ]);
    });

    test("deleted threads don't count toward a worktree's thread limit", async () => {
      const s = await setupCleanup();
      const { entry } = await worktreeWithThread(s, "feat/busy-history", { lastActivityAt: Date.now() - 8 * DAY });
      for (let index = 0; index < 51; index += 1) {
        await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { pathId: entry.id, path: entry.path, isDeleted: true });
      }
      expect((await plan(s)).worktrees).toMatchObject([{ pathId: entry.id, reason: "idle" }]);
    });

    test("over the project's cap, each profile removes its share of the excess, after its done and idle picks, oversized ones taking no slot", async () => {
      const s = await setupCleanup();
      const otherEntries = ["a", "b"].map((name) => buildPathEntry({ path: `/other/${name}`, kind: "worktree", parentPathId: s.repoPath.id, branch: `feat/${name}` }));
      await s.ctx.cliProfile(s.user._id, s.project._id, { paths: [s.repoPath, ...otherEntries], environmentId: s.environmentId });
      const own: Awaited<ReturnType<typeof worktreeWithThread>>[] = [];
      for (let index = 0; index < 30; index += 1) {
        own.push(await worktreeWithThread(s, `feat/w${index}`, { lastActivityAt: Date.now() - DAY + index }));
      }
      // A worktree made in a shell counts too: every profile is counted by its entries.
      const shell = buildPathEntry({ path: "/home/dev/repo-worktrees/shell", kind: "worktree", parentPathId: s.repoPath.id, branch: "shell" });
      await s.t.run(async (db) => {
        const profile = await db.db.get("cliProfiles", s.profile._id);
        await db.db.patch("cliProfiles", s.profile._id, {
          paths: [...profile!.paths, shell],
          oversizedWorktrees: [own[0]!, own[1]!].map(({ entry }) => ({ path: entry.path, bytes: 9_000_000 })),
        });
        await db.db.patch("cliThreads", own[0]!.thread._id, { isMarkedDone: true, doneAt: Date.now() - 2 * DAY, lastActivityAt: Date.now() - 2 * DAY });
        await db.db.patch("cliThreads", own[1]!.thread._id, { lastActivityAt: Date.now() - 5 * DAY });
        await db.db.patch("cliThreads", own[2]!.thread._id, { lastActivityAt: Date.now() - 4 * DAY });
        await db.db.patch("cliThreads", own[3]!.thread._id, { lastActivityAt: Date.now() - 3 * DAY });
      });
      // 31 own + 2 other = 33, 3 over: this profile's share is all 3. The done one and the oldest are too large to save,
      // so they are tried but take no slot.
      expect((await plan(s)).worktrees.map((worktree) => [worktree.pathId, worktree.reason])).toEqual([
        [own[0]!.entry.id, "done"], [own[1]!.entry.id, "cap"], [own[2]!.entry.id, "cap"], [own[3]!.entry.id, "cap"], [own[4]!.entry.id, "cap"],
      ]);
    });

    test("the cap's shares add up to the excess, so two profiles never both remove one", async () => {
      const s = await setupCleanup();
      const otherEntries = Array.from({ length: 16 }, (_, index) => buildPathEntry({ path: `/other/${index}`, kind: "worktree", parentPathId: s.repoPath.id, branch: `feat/o${index}` }));
      await s.ctx.cliProfile(s.user._id, s.project._id, { paths: [s.repoPath, ...otherEntries], environmentId: s.environmentId });
      const own: Awaited<ReturnType<typeof worktreeWithThread>>[] = [];
      for (let index = 0; index < 15; index += 1) own.push(await worktreeWithThread(s, `feat/w${index}`, { lastActivityAt: Date.now() - DAY }));
      // 31, one over: the profile with 16 takes it.
      expect((await plan(s)).worktrees).toEqual([]);
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, { sessionId: s.session._id, apiKey: s.apiKey, pathId: own[0]!.entry.id, reason: "cap" })).toBe(false);
    });

    test("removal points every thread of the worktree back at its parent with a spec that recreates it", async () => {
      const s = await setupCleanup();
      const { entry, thread } = await worktreeWithThread(s, "feat/idle", { lastActivityAt: Date.now() - 8 * DAY });
      const second = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, { pathId: entry.id, path: entry.path, lastActivityAt: Date.now() - 9 * DAY });

      // The plan said done; the rule that holds now is idle, and the notice says so.
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, { sessionId: s.session._id, apiKey: s.apiKey, pathId: entry.id, reason: "done" })).toBe(true);
      // No new thread can pick the folder while it is being deleted.
      expect((await s.t.run((db) => db.db.get("cliProfiles", s.profile._id)))?.paths.map((path) => path.id)).not.toContain(entry.id);
      for (const id of [thread._id, second._id]) {
        const stored = await s.t.run((db) => db.db.get("cliThreads", id));
        expect(stored).toMatchObject({ pathId: s.repoPath.id, path: s.repoPath.path, git: { worktree: {
          parentPathId: s.repoPath.id, parentPath: s.repoPath.path, branch: "feat/idle", baseRef: "main", startFromOrigin: true, status: "pending",
          restore: { reason: "idle", idleDays: 7, removedAt: expect.any(Number) },
        } } });
      }
    });

    test("removal refuses once a message is queued, the rule no longer holds, or cleanup was turned off", async () => {
      const s = await setupCleanup();
      const { entry, thread } = await worktreeWithThread(s, "feat/idle", { lastActivityAt: Date.now() - 8 * DAY });
      const args = { sessionId: s.session._id, apiKey: s.apiKey, pathId: entry.id, reason: "idle" as const };
      const kept = async () => expect(await s.t.run((db) => db.db.get("cliThreads", thread._id))).toMatchObject({ pathId: entry.id });

      await s.t.run((db) => db.db.patch("cliThreads", thread._id, { hasPendingUserMessages: true }));
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, args)).toBe(false);
      await s.t.run((db) => db.db.patch("cliThreads", thread._id, { hasPendingUserMessages: false, lastActivityAt: Date.now() - 60_000 }));
      // Used a minute ago, between the plan and its turn: no rule holds.
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, args)).toBe(false);
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, { ...args, reason: "disk" })).toBe(false);
      await s.t.run((db) => db.db.patch("cliThreads", thread._id, { lastActivityAt: Date.now() - 8 * DAY }));
      // A workflow lane on the same branch is being set up on the parent: it may be reusing this folder.
      const lane = await s.ctx.cliThread(s.user._id, s.project._id, s.profile._id, {
        pathId: s.repoPath.id, path: s.repoPath.path, claimedBySessionId: s.session._id, claimLeaseExpiresAt: Date.now() + 60_000,
        git: { worktree: { parentPathId: s.repoPath.id, parentPath: s.repoPath.path, branch: "feat/idle", status: "pending" } },
      });
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, args)).toBe(false);
      await s.t.run((db) => db.db.patch("cliThreads", lane._id, { claimedBySessionId: undefined }));
      await s.asUser.mutation(api.cli.environments.setWorktreeCleanup, { environmentId: s.environmentId, enabled: false, idleDays: 7 });
      expect(await s.t.mutation(api.cli.worktrees.removeForCleanup, args)).toBe(false);
      await kept();
    });

    test("resolving the recreated worktree drops its restore", async () => {
      const s = await setupCleanup();
      const { entry, thread } = await worktreeWithThread(s, "feat/idle", { lastActivityAt: Date.now() - 8 * DAY });
      await s.t.mutation(api.cli.worktrees.removeForCleanup, { sessionId: s.session._id, apiKey: s.apiKey, pathId: entry.id, reason: "idle" });
      await s.t.run(async (db) => {
        await db.db.patch("cliThreads", thread._id, { claimedBySessionId: s.session._id });
        await db.db.insert("cliThreadClaimLeases", { threadId: thread._id, expiresAt: Date.now() + 60_000 });
      });
      await s.t.mutation(api.cli.worktrees.resolveCreated, { threadId: thread._id, sessionId: s.session._id, apiKey: s.apiKey, path: entry.path, branch: "feat/idle" });
      const stored = await s.t.run((db) => db.db.get("cliThreads", thread._id));
      expect(stored?.git?.worktree).toMatchObject({ status: "created" });
      expect(stored?.git?.worktree).not.toHaveProperty("restore");
    });

    test("oversized worktrees are kept on the profile only while they are its worktrees, and only what a sweep checked changes", async () => {
      const s = await setupCleanup();
      const { entry } = await worktreeWithThread(s, "feat/big");
      const { entry: other } = await worktreeWithThread(s, "feat/other");
      const report = (checked: string[], worktrees: { path: string; bytes: number }[]) =>
        s.t.mutation(api.cli.worktrees.reportOversizedWorktrees, { sessionId: s.session._id, apiKey: s.apiKey, checked, worktrees });
      const flagged = async () => (await s.t.run((db) => db.db.get("cliProfiles", s.profile._id)))?.oversizedWorktrees;
      await report([entry.path, "/elsewhere"], [{ path: entry.path, bytes: 9_000_000 }, { path: "/elsewhere", bytes: 1 }]);
      expect(await flagged()).toEqual([{ path: entry.path, bytes: 9_000_000 }]);
      // A sweep that only reached the other worktree leaves this flag alone.
      await report([other.path], []);
      expect(await flagged()).toEqual([{ path: entry.path, bytes: 9_000_000 }]);
      await report([entry.path], []);
      expect(await flagged()).toBeUndefined();
    });

    test("a path whose checkout moved to another branch since its threads ran there is never planned", async () => {
      const s = await setupCleanup();
      const { entry } = await worktreeWithThread(s, "feat/a", { lastActivityAt: Date.now() - 8 * DAY });
      // A shell replaced the worktree with another one at the same path; the scan kept the path's ID.
      await s.t.run(async (db) => {
        const profile = await db.db.get("cliProfiles", s.profile._id);
        await db.db.patch("cliProfiles", s.profile._id, { paths: profile!.paths.map((path) => (path.id === entry.id ? { ...path, branch: "feat/b" } : path)) });
      });
      expect((await plan(s)).worktrees).toEqual([]);
    });
  });

  describe("path merge helpers", () => {
    test("mergeProfilePaths preserves worktrees of surviving parents", () => {
      const parent = buildPathEntry({ path: "/repo" });
      const otherParent = buildPathEntry({ path: "/other" });
      const worktree = buildPathEntry({
        path: "/wt/a",
        kind: "worktree",
        parentPathId: parent.id,
        branch: "feat/a",
      });
      const orphanWorktree = buildPathEntry({
        path: "/wt/b",
        kind: "worktree",
        parentPathId: otherParent.id,
        branch: "feat/b",
      });

      // Reconnect reports only /repo — /other and its worktree drop out.
      const merged = mergeProfilePaths([parent, otherParent, worktree, orphanWorktree], [{ path: "/repo" }]);

      expect(merged.map((path) => path.path).sort()).toEqual(["/repo", "/wt/a"]);
      expect(merged.find((path) => path.path === "/repo")!.id).toBe(parent.id);
    });

    test("mergeWorktreeEntries keeps worktrees under unscanned parents", () => {
      const parentA = buildPathEntry({ path: "/a" });
      const parentB = buildPathEntry({ path: "/b" });
      const worktreeB = buildPathEntry({
        path: "/wt/b",
        kind: "worktree",
        parentPathId: parentB.id,
        branch: "feat/b",
      });

      const merged = mergeWorktreeEntries([parentA, parentB, worktreeB], {
        scannedParentPaths: ["/a"],
        worktrees: [{ parentPath: "/a", path: "/wt/a", branch: "feat/a" }],
      });

      expect(merged.map((path) => path.path).sort()).toEqual(["/a", "/b", "/wt/a", "/wt/b"]);
    });
  });
});
