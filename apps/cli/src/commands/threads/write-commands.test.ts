import { resolve } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import chalk from "chalk";
import type { Command } from "commander";
import { getFunctionName, type FunctionReference } from "convex/server";

const { getCurrentBranchMock, getGitRemoteUrlMock, countUnpushedCommitsMock, inspectWorktreeMoveTargetMock, oraMock, readFileMock, runOneShotCommandMock, statMock } = vi.hoisted(() => ({
  getCurrentBranchMock: vi.fn(),
  getGitRemoteUrlMock: vi.fn(),
  countUnpushedCommitsMock: vi.fn(),
  inspectWorktreeMoveTargetMock: vi.fn(),
  oraMock: vi.fn(),
  readFileMock: vi.fn(),
  runOneShotCommandMock: vi.fn(),
  statMock: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  readFile: readFileMock,
  stat: statMock,
}));

vi.mock("ora", () => ({ default: oraMock }));

vi.mock("../../lib/git/worktrees.js", () => ({ inspectWorktreeMoveTarget: inspectWorktreeMoveTargetMock }));

vi.mock("../../lib/git/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/git/index.js")>()),
  getCurrentBranch: getCurrentBranchMock,
  getGitRemoteUrl: getGitRemoteUrlMock,
  countUnpushedCommits: countUnpushedCommitsMock,
}));

vi.mock("../../lib/one-shot-command.js", () => ({
  runOneShotCommand: runOneShotCommandMock,
}));

vi.mock("../../cli.js", () => ({
  addGlobalOptions: <T extends { option: (...args: string[]) => T }>(cmd: T) =>
    cmd
      .option("--profile <name>", "Profile key (for profile lookup)")
      .option("--url <url>", "Convex backend URL (overrides config)")
      .option("--api-key <key>", "API key (overrides config)")
      .option("--project <id>", "Project ID (overrides config)"),
}));

import { api } from "../../convex/_generated/api.js";
import { resetCommandOptions } from "../test-helpers.js";
import { createThreadCommand } from "./create.js";
import { markThreadDoneCommand } from "./done.js";
import { renameThreadCommand } from "./rename.js";
import { stopThreadCommand } from "./stop.js";
import { sendThreadMessageCommand } from "./send.js";
import { attachToResponseCommand } from "./attach.js";
import { attachTaskToThreadCommand } from "./attach-task.js";
import { attachPullRequestToThreadCommand } from "./attach-pr.js";
import { attachIssueToThreadCommand } from "./attach-issue.js";
import { watchPullRequestCommand } from "./watch-pr.js";
import { unwatchPullRequestCommand } from "./unwatch-pr.js";
import { unsubscribeThreadCommand } from "./unsubscribe.js";
import { subscribeThreadCommand } from "./subscribe.js";
import { answerThreadCommand } from "./answer.js";
import { rerunChecksCommand } from "./rerun-checks.js";
import { createPullRequestCommand } from "./create-pr.js";
import { listScheduledMessagesCommand, unscheduleMessageCommand } from "./scheduled.js";
import { listThreadChecksCommand } from "./checks.js";
import { submitGuideCommand } from "./submit-guide.js";
import { readGuideCommand } from "./read-guide.js";
import { moveWorktreeCommand } from "./move-worktree.js";

const threadRow = {
  threadId: "thr_1",
  projectId: "proj_web_1",
  title: "Fix billing",
  isDone: false,
  createdAt: 1,
  lastActivityAt: 4,
  status: "streaming",
  profileId: "prof_1",
  pathId: "path_1",
  cliType: "claude-code",
};

const containerRow = {
  threadId: "thr_group",
  projectId: "proj_web_1",
  title: "Billing review",
  isDone: false,
  createdAt: 1,
  lastActivityAt: 5,
  kind: "group",
  childCount: 2,
  originThreadId: "thr_1",
};

function invoke(cmd: Command, args: unknown[]): Promise<void> {
  Reflect.set(cmd, "optsWithGlobals", () => ({ project: "WEB" }));
  return Reflect.get(cmd, "_actionHandler").call(cmd, args);
}

/** `api.x.y !== api.x.y` — each access is a fresh proxy, so compare by name. */
function isFunction(reference: unknown, expected: FunctionReference<"query" | "mutation">): boolean {
  return getFunctionName(reference as FunctionReference<"query" | "mutation">) === getFunctionName(expected);
}

describe("threads write commands", () => {
  const query = vi.fn();
  const mutation = vi.fn();
  const action = vi.fn();
  const spinner = { fail: vi.fn(), start: vi.fn(), succeed: vi.fn() };

  const queriedFunctions = () =>
    query.mock.calls.map(([reference]) => getFunctionName(reference as FunctionReference<"query">));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    resetCommandOptions(createThreadCommand);
    resetCommandOptions(sendThreadMessageCommand);
    resetCommandOptions(markThreadDoneCommand);
    resetCommandOptions(renameThreadCommand);
    resetCommandOptions(stopThreadCommand);
    resetCommandOptions(attachToResponseCommand);
    resetCommandOptions(attachTaskToThreadCommand);
    resetCommandOptions(listThreadChecksCommand);
    resetCommandOptions(submitGuideCommand);
    resetCommandOptions(readGuideCommand);

    spinner.start.mockReturnValue(spinner);
    oraMock.mockReturnValue(spinner);
    statMock.mockResolvedValue({ isFile: () => true, size: 5 });
    readFileMock.mockResolvedValue(Buffer.from("hello"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ storageId: "storage_1" }), text: async () => "" }))
    );

    runOneShotCommandMock.mockImplementation(async (_cmd: unknown, run: (ctx: unknown) => Promise<void>) => {
      await run({
        client: { query, mutation, action, subscribe: vi.fn(), close: vi.fn(), client: {} as never },
        config: { convexUrl: "https://example.convex.cloud", apiKey: "sk_user_test", projectId: "proj_web_1" },
      });
    });
  });

  describe("threads create", () => {
    it("creates a plain thread from an explicit target, resolving the project once", async () => {
      query.mockResolvedValueOnce([
        { _id: "proj_web_1", name: "Web", alias: "WEB", organizationId: "org_acme", organizationName: "Acme", organizationSlug: "acme", role: { name: "org-owner", permissions: ["*"] } },
      ]);
      mutation.mockResolvedValueOnce("thr_new");
      createThreadCommand.setOptionValue("profileId", "prof_1");
      createThreadCommand.setOptionValue("pathId", "path_1");
      createThreadCommand.setOptionValue("cliType", "claude-code");
      createThreadCommand.setOptionValue("content", "Review the invoice rounding");

      await invoke(createThreadCommand, []);

      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.create, {
        profileId: "prof_1",
        pathId: "path_1",
        cliType: "claude-code",
        content: "Review the invoice rounding",
      });
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("thr_new");
    });

    it("passes --cli-model and --cli-effort and prints the stored selection (OS-2569)", async () => {
      query
        .mockResolvedValueOnce([
          { _id: "proj_web_1", name: "Web", alias: "WEB", organizationId: "org_acme", organizationName: "Acme", organizationSlug: "acme", role: { name: "org-owner", permissions: ["*"] } },
        ])
        .mockResolvedValueOnce({ ...threadRow, threadId: "thr_new", cliModel: "opus-5-5", cliEffort: "high" });
      mutation.mockResolvedValueOnce("thr_new");
      createThreadCommand.setOptionValue("profileId", "prof_1");
      createThreadCommand.setOptionValue("pathId", "path_1");
      createThreadCommand.setOptionValue("cliType", "claude-code");
      createThreadCommand.setOptionValue("cliModel", "opus-5-5");
      createThreadCommand.setOptionValue("cliEffort", "high");
      createThreadCommand.setOptionValue("content", "Review the invoice rounding");

      await invoke(createThreadCommand, []);

      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.create, expect.objectContaining({
        cliModel: "opus-5-5",
        cliEffort: "high",
      }));
      expect(query).toHaveBeenLastCalledWith(api.cli.threads.summaries.getSummary, { threadId: "thr_new" });
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Model: opus-5-5 (effort: high)");
    });

    it("passes --cli-model and --cli-effort to a Group child, not inherited from --source", async () => {
      query
        .mockResolvedValueOnce({ ...threadRow, cliModel: "opus-5-5", cliEffort: "high" })
        .mockResolvedValueOnce({ ...threadRow, threadId: "thr_new", cliModel: null, cliEffort: null });
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("cliType", "codex");
      createThreadCommand.setOptionValue("cliModel", "gpt-6-astra");
      createThreadCommand.setOptionValue("content", "Review my work");

      await invoke(createThreadCommand, []);

      const args = mutation.mock.calls[0]?.[1] as Record<string, unknown>;
      expect(args).toMatchObject({ cliType: "codex", cliModel: "gpt-6-astra" });
      expect(args).not.toHaveProperty("cliEffort");
      // The server dropped or never got a selection: say so rather than echo the flag.
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Model: machine default (effort: machine default)");
    });

    it("still reports the created thread when the selection read fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      query.mockResolvedValueOnce(threadRow).mockRejectedValueOnce(new Error("network down"));
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Review my work");

      await invoke(createThreadCommand, []);

      // The thread is already queued: failing here would invite a duplicate retry.
      const output = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(output).toContain("thr_new");
      expect(output).toContain("Model: unknown");
      expect(output).not.toContain("machine default");
      expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("network down");
    });

    it("starts the thread in a new worktree of its path", async () => {
      query.mockResolvedValueOnce([
        { _id: "proj_web_1", name: "Web", alias: "WEB", organizationId: "org_acme", organizationName: "Acme", organizationSlug: "acme", role: { name: "org-owner", permissions: ["*"] } },
      ]);
      mutation.mockResolvedValueOnce("thr_new");
      createThreadCommand.setOptionValue("profileId", "prof_1");
      createThreadCommand.setOptionValue("pathId", "path_1");
      createThreadCommand.setOptionValue("cliType", "claude-code");
      createThreadCommand.setOptionValue("content", "Fix login");
      createThreadCommand.setOptionValue("worktreeBranch", "feat/fix-login");
      createThreadCommand.setOptionValue("baseRef", "main");
      createThreadCommand.setOptionValue("fromOrigin", true);

      await invoke(createThreadCommand, []);

      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.create, expect.objectContaining({
        pathId: "path_1",
        worktree: { parentPathId: "path_1", branch: "feat/fix-login", baseRef: "main", startFromOrigin: true },
      }));
    });

    it("passes the worktree spec to a Group child, parented on the inherited path", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Try another approach");
      createThreadCommand.setOptionValue("worktreeBranch", "feat/alt");

      await invoke(createThreadCommand, []);

      expect(mutation).toHaveBeenCalledWith(api.cli.threads.groups.addThreadToGroup, expect.objectContaining({
        worktree: { parentPathId: "path_1", branch: "feat/alt" },
      }));
    });

    it.each([
      ["baseRef", "main"],
      ["fromOrigin", true],
    ] as const)("rejects --%s without --worktree-branch", async (key, value) => {
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Fix login");
      createThreadCommand.setOptionValue(key, value);

      await expect(invoke(createThreadCommand, [])).rejects.toThrow("--worktree-branch");
      expect(mutation).not.toHaveBeenCalled();
    });

    it("adds a Group child from --source, inheriting the target", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Review my work");

      await invoke(createThreadCommand, []);

      // No project resolution: the source thread's own project is authoritative.
      expect(queriedFunctions()).not.toContain("projects/core:listAccessible");
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.groups.addThreadToGroup, {
        profileId: "prof_1",
        pathId: "path_1",
        cliType: "claude-code",
        content: "Review my work",
        sourceThreadId: "thr_1",
        spawnedByThreadId: "thr_1",
      });
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("thr_group");
    });

    it("--subscribe sends every event, or the named ones, with the run's thread context; the server names the subscriber (OS-3031)", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "ctx.sig");
      onTestFinished(() => vi.unstubAllEnvs());
      query.mockResolvedValue(threadRow);
      mutation.mockResolvedValue({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Review my work");
      createThreadCommand.setOptionValue("subscribe", true);
      await invoke(createThreadCommand, []);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.threads.groups.addThreadToGroup, expect.objectContaining({
        sourceThreadId: "thr_1", spawnedByThreadId: "thr_1", subscribe: ["finished", "failed", "stopped", "question"], attributionToken: "ctx.sig",
      }));
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Subscribed: finished, failed, stopped, question");

      createThreadCommand.setOptionValue("subscribe", "failed, stopped");
      await invoke(createThreadCommand, []);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.threads.groups.addThreadToGroup, expect.objectContaining({ subscribe: ["failed", "stopped"] }));
    });

    it("--subscribe refuses an unknown event before any call", async () => {
      createThreadCommand.setOptionValue("content", "Review my work");
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("subscribe", "started");
      await expect(invoke(createThreadCommand, [])).rejects.toThrow("--subscribe takes finished, failed, stopped, question");
      expect(query).not.toHaveBeenCalled();
      expect(mutation).not.toHaveBeenCalled();
    });

    it("joins an existing group when --source names a container", async () => {
      query.mockResolvedValueOnce(containerRow).mockResolvedValueOnce([threadRow]);
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_group");
      createThreadCommand.setOptionValue("content", "Another angle");

      await invoke(createThreadCommand, []);

      expect(query).toHaveBeenCalledWith(api.cli.threads.summaries.listGroupSummaries, {
        parentThreadId: "thr_group",
        includeDone: true,
      });
      // The container is `expectedContainerId`; `addThreadToGroup` needs a child.
      expect(mutation).toHaveBeenCalledWith(
        api.cli.threads.groups.addThreadToGroup,
        expect.objectContaining({
          sourceThreadId: "thr_1",
          spawnedByThreadId: "thr_group",
          expectedContainerId: "thr_group",
        })
      );
    });

    it("creates in an empty workflow container with an explicit target", async () => {
      query.mockResolvedValueOnce({ ...containerRow, workflowRunId: "run_1", childCount: 0 }).mockResolvedValueOnce([]);
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_group");
      createThreadCommand.setOptionValue("profileId", "prof_1");
      createThreadCommand.setOptionValue("pathId", "path_1");
      createThreadCommand.setOptionValue("cliType", "codex");
      createThreadCommand.setOptionValue("content", "Investigate independently");
      await invoke(createThreadCommand, []);
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.groups.addThreadToGroup, expect.objectContaining({
        sourceThreadId: "thr_group", expectedContainerId: "thr_group", spawnedByThreadId: "thr_group",
        profileId: "prof_1", pathId: "path_1", cliType: "codex",
      }));
    });

    it("creates from --attach alone, with no content", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" })
        .mockResolvedValueOnce(null);
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("attach", ["note.txt"]);

      await invoke(createThreadCommand, []);

      // An attachment carries the message; requiring --content would reject it.
      expect(mutation).toHaveBeenCalledWith(
        api.cli.threads.groups.addThreadToGroup,
        expect.objectContaining({
          content: "",
          attachments: [
            { storageId: "storage_1", fileName: "note.txt", fileSize: 5, contentType: "text/plain" },
          ],
        })
      );
    });

    it("resolves a bare --task ref against the source's project, not the default", async () => {
      query
        .mockResolvedValueOnce(threadRow) // getSummary for --source
        .mockResolvedValueOnce({ results: [{ task: { _id: "task_9" } }] });
      mutation.mockResolvedValueOnce({ threadId: "thr_new", containerId: "thr_group" });
      createThreadCommand.setOptionValue("source", "thr_1");
      createThreadCommand.setOptionValue("content", "Look at this");
      createThreadCommand.setOptionValue("task", "OS-1634");

      await invoke(createThreadCommand, []);

      // Never `listAccessible`: the source thread's project is authoritative, so a
      // bare ref needs no configured default and cannot hit a different project.
      expect(queriedFunctions()).not.toContain("projects/core:listAccessible");
      expect(query).toHaveBeenCalledWith(api.tasks.core.getByRefs, {
        refs: ["OS-1634"],
        projectId: "proj_web_1",
      });
      expect(mutation).toHaveBeenCalledWith(
        api.cli.threads.groups.addThreadToGroup,
        expect.objectContaining({ taskId: "task_9" })
      );
    });

    it("rejects an unknown --cli-type by naming the valid runtimes", async () => {
      createThreadCommand.setOptionValue("cliType", "claude");
      createThreadCommand.setOptionValue("content", "hi");

      await expect(invoke(createThreadCommand, [])).rejects.toThrow("claude-code");
      expect(mutation).not.toHaveBeenCalled();
    });
  });

  describe("threads send", () => {
    it("queues a message into an existing thread", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce("msg_1");

      await invoke(sendThreadMessageCommand, ["thr_1", "Ship it"]);

      expect(mutation).toHaveBeenCalledWith(api.cli.messages.send, {
        threadId: "thr_1",
        content: "Ship it",
      });
    });

    // Closest are the plain send above and the --in test below; each pins a call with no sender.
    it("names the sending thread with --source-thread, on a send and a scheduled self-message (OS-3292)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValue("msg_1");
      sendThreadMessageCommand.setOptionValue("sourceThread", "thr_me");
      await invoke(sendThreadMessageCommand, ["thr_1", "Verdict?"]);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.messages.send, {
        threadId: "thr_1", content: "Verdict?", sentBy: { kind: "thread", threadId: "thr_me" },
      });

      sendThreadMessageCommand.setOptionValue("at", "2030-01-02T03:04:05Z");
      await invoke(sendThreadMessageCommand, ["thr_me", "Check the build"]);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.scheduledMessages.schedule, {
        threadId: "thr_me", content: "Check the build", sendAt: Date.parse("2030-01-02T03:04:05Z"), sentBy: { kind: "thread", threadId: "thr_me" },
      });
    });

    it("passes --cli-model, --cli-effort and --cli-mode trimmed, as a strict selection (OS-2964)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce("msg_1");
      sendThreadMessageCommand.setOptionValue("cliModel", "sonnet-5-5");
      sendThreadMessageCommand.setOptionValue("cliEffort", "low");
      sendThreadMessageCommand.setOptionValue("cliMode", " plan ");

      await invoke(sendThreadMessageCommand, ["thr_1", "Rename the file"]);

      // Strict: `send` rejects what the runtime would drop, so no read-back is needed.
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.send, {
        threadId: "thr_1",
        content: "Rename the file",
        cliModel: "sonnet-5-5",
        cliEffort: "low",
        cliMode: "plan",
        strictSelection: true,
      });
      expect(query).toHaveBeenCalledTimes(1);
    });

    it("schedules with --in instead of sending, without reading the thread (OS-2661)", async () => {
      vi.spyOn(Date, "now").mockReturnValueOnce(1_000_000);
      mutation.mockResolvedValueOnce("sched_1");
      sendThreadMessageCommand.setOptionValue("in", "2m");

      await invoke(sendThreadMessageCommand, ["thr_1", "check usage"]);

      expect(mutation).toHaveBeenCalledWith(api.cli.scheduledMessages.schedule, {
        threadId: "thr_1",
        content: "check usage",
        sendAt: 1_000_000 + 2 * 60_000,
      });
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(query).not.toHaveBeenCalled();
    });

    it("schedules with --at, and rejects --at with --in, a bad duration, attachments, and a selection", async () => {
      mutation.mockResolvedValue("sched_1");
      sendThreadMessageCommand.setOptionValue("at", "2030-01-02T03:04:05Z");
      await invoke(sendThreadMessageCommand, ["thr_1", "later"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.scheduledMessages.schedule, {
        threadId: "thr_1",
        content: "later",
        sendAt: Date.parse("2030-01-02T03:04:05Z"),
      });

      sendThreadMessageCommand.setOptionValue("in", "7d");
      await expect(invoke(sendThreadMessageCommand, ["thr_1", "later"])).rejects.toThrow("Use --at or --in, not both");

      sendThreadMessageCommand.setOptionValue("at", undefined);
      sendThreadMessageCommand.setOptionValue("in", "7 days");
      await expect(invoke(sendThreadMessageCommand, ["thr_1", "later"])).rejects.toThrow('Invalid --in "7 days"');

      // `Date.parse` reads "2027" as Jan 1, "Dec 6" as 2001, Feb 30 as March 2, and a bare date as UTC midnight.
      sendThreadMessageCommand.setOptionValue("in", undefined);
      for (const at of ["2027", "Dec 6", "2027-02-30T09:00:00Z", "2027-01-02"]) {
        sendThreadMessageCommand.setOptionValue("at", at);
        await expect(invoke(sendThreadMessageCommand, ["thr_1", "later"])).rejects.toThrow(`Invalid --at "${at}"`);
      }
      sendThreadMessageCommand.setOptionValue("at", undefined);

      sendThreadMessageCommand.setOptionValue("in", "7d");
      sendThreadMessageCommand.setOptionValue("attach", ["note.txt"]);
      await expect(invoke(sendThreadMessageCommand, ["thr_1", "later"])).rejects.toThrow("cannot have attachments");

      // A scheduled message stores no selection (OS-2964).
      sendThreadMessageCommand.setOptionValue("attach", undefined);
      for (const option of ["cliModel", "cliEffort", "cliMode"]) {
        sendThreadMessageCommand.setOptionValue(option, "x");
        await expect(invoke(sendThreadMessageCommand, ["thr_1", "later"])).rejects.toThrow(
          "A scheduled message cannot set --cli-model, --cli-effort or --cli-mode"
        );
        sendThreadMessageCommand.setOptionValue(option, undefined);
      }
      expect(mutation).toHaveBeenCalledTimes(1);
    });

    it("uploads --attach files and passes the metadata to send", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example") // generate URL
        .mockResolvedValueOnce(null) // register pending
        .mockResolvedValueOnce("msg_1") // send
        .mockResolvedValueOnce(null); // discard pending
      sendThreadMessageCommand.setOptionValue("attach", ["note.txt"]);

      await invoke(sendThreadMessageCommand, ["thr_1", "See attached"]);

      expect(mutation).toHaveBeenCalledWith(api.cli.messages.generateMessageAttachmentUploadUrl, {
        projectId: "proj_web_1",
      });
      expect(fetch).toHaveBeenCalledWith("https://upload.example", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: Buffer.from("hello"),
      });
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.registerPendingUploadedAttachment, {
        projectId: "proj_web_1",
        storageId: "storage_1",
      });
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.send, {
        threadId: "thr_1",
        content: "See attached",
        attachments: [
          { storageId: "storage_1", fileName: "note.txt", fileSize: 5, contentType: "text/plain" },
        ],
      });
    });

    it("discards the pending upload when send fails, so the blob has a reclaimer", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example")
        .mockResolvedValueOnce(null)
        .mockRejectedValueOnce(new Error("Thread not found"))
        .mockResolvedValueOnce(null);
      sendThreadMessageCommand.setOptionValue("attach", ["note.txt"]);

      await expect(invoke(sendThreadMessageCommand, ["thr_1", "See attached"])).rejects.toThrow(
        "Thread not found"
      );

      // The leak this command's `finally` exists to prevent: there is no cron sweep.
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.deletePendingUploadedAttachment, {
        projectId: "proj_web_1",
        storageId: "storage_1",
      });
    });

    it("discards every pending upload even when one discard fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      query.mockResolvedValueOnce(threadRow);
      let storageCounter = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => ({
          ok: true,
          json: async () => ({ storageId: `storage_${(storageCounter += 1)}` }),
          text: async () => "",
        }))
      );
      mutation.mockImplementation(async (fn: unknown, args: { storageId?: string }) => {
        if (isFunction(fn, api.cli.messages.generateMessageAttachmentUploadUrl)) return "https://upload.example";
        if (isFunction(fn, api.cli.messages.send)) return "msg_1";
        if (isFunction(fn, api.cli.messages.deletePendingUploadedAttachment) && args.storageId === "storage_1") {
          throw new Error("network blip");
        }
        return null;
      });
      sendThreadMessageCommand.setOptionValue("attach", ["a.txt", "b.txt"]);

      const result = await invoke(sendThreadMessageCommand, ["thr_1", "Two files"]);

      // The second blob is still reclaimed, and the committed send is not reported
      // as a failure — a retry would queue a duplicate message.
      expect(result).toBeUndefined();
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.deletePendingUploadedAttachment, {
        projectId: "proj_web_1",
        storageId: "storage_2",
      });
      expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("storage_1");
    });

    it("rejects an oversized file before reading it into memory", async () => {
      query.mockResolvedValueOnce(threadRow);
      statMock.mockResolvedValue({ isFile: () => true, size: 51 * 1024 * 1024 });
      sendThreadMessageCommand.setOptionValue("attach", ["huge.bin"]);

      await expect(invoke(sendThreadMessageCommand, ["thr_1", "Big one"])).rejects.toThrow("50 MB");
      expect(readFileMock).not.toHaveBeenCalled();
      expect(mutation).not.toHaveBeenCalledWith(api.cli.messages.send, expect.anything());
    });

    it("requires content or an attachment", async () => {
      await expect(invoke(sendThreadMessageCommand, ["thr_1", "   "])).rejects.toThrow("--attach");
      expect(query).not.toHaveBeenCalled();
    });
  });

  describe("threads attach (OS-2091)", () => {
    it("uploads to the thread's project and commits the batch to the named reply", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ messageId: "msg_reply", storageIds: ["storage_1"], files: [{ fileName: "shot.png", ref: "msg_reply:storage_1" }] })
        .mockResolvedValueOnce(null);
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");

      await invoke(attachToResponseCommand, ["thr_1", ["shot.png"]]);

      expect(mutation).toHaveBeenCalledWith(api.cli.messages.generateMessageAttachmentUploadUrl, { projectId: "proj_web_1" });
      expect(mutation).toHaveBeenCalledWith(api.cli.messages.attachToResponse, {
        threadId: "thr_1",
        messageId: "msg_reply",
        sessionId: "ses_1",
        attachments: [{ storageId: "storage_1", fileName: "shot.png", fileSize: 5, contentType: "image/png" }],
      });
      expect(mutation).toHaveBeenLastCalledWith(api.cli.messages.deletePendingUploadedAttachment, {
        projectId: "proj_web_1",
        storageId: "storage_1",
      });
      const output = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(output).toContain("Attached 1 file");
      expect(output).toContain("--reuse msg_reply:storage_1");
    });

    it("reuses files by reference with one mutation and no upload (OS-3466)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce({ messageId: "msg_reply", storageIds: ["storage_1", "storage_2"], files: [] });
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("reuse", ["msg_a:storage_1", "msg_b:storage_2"]);
      attachToResponseCommand.setOptionValue("caption", ["", " Totals "]);

      await invoke(attachToResponseCommand, ["thr_1", []]);

      expect(mutation.mock.calls).toEqual([
        [
          api.cli.messages.attachToResponse,
          {
            threadId: "thr_1",
            messageId: "msg_reply",
            sessionId: "ses_1",
            attachments: [],
            reuse: [{ ref: "msg_a:storage_1" }, { ref: "msg_b:storage_2", caption: "Totals" }],
          },
        ],
      ]);
    });

    it("captions reused files after the uploaded ones (OS-3466)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockImplementation(async (reference: unknown) => {
        if (isFunction(reference, api.cli.messages.generateMessageAttachmentUploadUrl)) return "https://upload.example";
        // As an older backend answers, with no `files`.
        if (isFunction(reference, api.cli.messages.attachToResponse)) return { messageId: "msg_reply", storageIds: [] };
        return null;
      });
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("reuse", ["msg_a:storage_9"]);
      attachToResponseCommand.setOptionValue("caption", ["Mine", "Theirs"]);

      await invoke(attachToResponseCommand, ["thr_1", ["a.png"]]);

      const call = mutation.mock.calls.find(([reference]) => isFunction(reference, api.cli.messages.attachToResponse));
      expect(call?.[1]).toMatchObject({
        attachments: [{ fileName: "a.png", caption: "Mine" }],
        reuse: [{ ref: "msg_a:storage_9", caption: "Theirs" }],
      });
    });

    it("counts reused files toward the ten-file limit before uploading anything (OS-3466)", async () => {
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("reuse", Array.from({ length: 10 }, (_, index) => `msg_a:storage_${index}`));

      await expect(invoke(attachToResponseCommand, ["thr_1", ["a.png"]])).rejects.toThrow("at most 10 attachments");
      expect(mutation).not.toHaveBeenCalled();
    });

    it("marks every file inline with --inline (OS-2220)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ messageId: "msg_reply", storageIds: ["storage_1"] })
        .mockResolvedValueOnce(null);
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("inline", true);

      await invoke(attachToResponseCommand, ["thr_1", ["chart.html"]]);

      expect(mutation).toHaveBeenCalledWith(api.cli.messages.attachToResponse, {
        threadId: "thr_1",
        messageId: "msg_reply",
        sessionId: "ses_1",
        attachments: [{ storageId: "storage_1", fileName: "chart.html", fileSize: 5, contentType: "text/html", display: "inline" }],
      });
    });

    it("rejects --inline on a non-html file before uploading anything (OS-2220)", async () => {
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("inline", true);

      await expect(invoke(attachToResponseCommand, ["thr_1", ["chart.html", "run.log"]])).rejects.toThrow(
        "--inline works only on .html files: run.log"
      );
      expect(mutation).not.toHaveBeenCalled();
    });

    it("gives the nth --caption to the nth file, trimmed; an empty one skips its file (OS-2587)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockImplementation(async (reference: unknown) => {
        if (isFunction(reference, api.cli.messages.generateMessageAttachmentUploadUrl)) return "https://upload.example";
        if (isFunction(reference, api.cli.messages.attachToResponse)) return { messageId: "msg_reply", storageIds: [] };
        return null;
      });
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("caption", ["", "  The red badge  "]);

      await invoke(attachToResponseCommand, ["thr_1", ["a.png", "b.png", "c.png"]]);

      const call = mutation.mock.calls.find(([reference]) => isFunction(reference, api.cli.messages.attachToResponse));
      expect((call?.[1] as { attachments: Array<{ fileName: string; caption?: string }> }).attachments.map(
        ({ fileName, caption }) => [fileName, caption]
      )).toEqual([
        ["a.png", undefined],
        ["b.png", "The red badge"],
        ["c.png", undefined],
      ]);
    });

    it("rejects more captions than files before uploading anything (OS-2587)", async () => {
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
      attachToResponseCommand.setOptionValue("caption", ["one", "two"]);

      await expect(invoke(attachToResponseCommand, ["thr_1", ["a.png"]])).rejects.toThrow(
        "Got 2 --caption values for 1 file. Pass at most one per file, in file order."
      );
      expect(mutation).not.toHaveBeenCalled();
    });

    it("rejects when the thread is not accessible, before uploading anything", async () => {
      query.mockResolvedValueOnce(null);
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");

      await expect(invoke(attachToResponseCommand, ["thr_1", ["shot.png"]])).rejects.toThrow("Thread not found");
      expect(mutation).not.toHaveBeenCalled();
    });
  });

  describe("threads attach --check (OS-2291)", () => {
    const setRun = () => {
      attachToResponseCommand.setOptionValue("messageId", "msg_reply");
      attachToResponseCommand.setOptionValue("sessionId", "ses_1");
    };

    it("reports a check with no files", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce({ messageId: "msg_reply", storageIds: [], checkResultId: "res_1" });
      setRun();
      attachToResponseCommand.setOptionValue("check", "spec");
      attachToResponseCommand.setOptionValue("notPerformed", true);
      attachToResponseCommand.setOptionValue("note", "User asked to skip");

      await invoke(attachToResponseCommand, ["thr_1", []]);

      expect(mutation).toHaveBeenCalledWith(api.cli.messages.attachToResponse, {
        threadId: "thr_1",
        messageId: "msg_reply",
        sessionId: "ses_1",
        attachments: [],
        check: { key: "spec", status: "not_performed", note: "User asked to skip" },
      });
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Reported check spec: not performed");
    });

    it("passes files and a label for a key outside the catalog", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation
        .mockResolvedValueOnce("https://upload.example")
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ messageId: "msg_reply", storageIds: ["storage_1"], checkResultId: "res_1" })
        .mockResolvedValueOnce(null);
      setRun();
      attachToResponseCommand.setOptionValue("check", "mobile");
      attachToResponseCommand.setOptionValue("passed", true);
      attachToResponseCommand.setOptionValue("label", "Mobile layout");

      await invoke(attachToResponseCommand, ["thr_1", ["mobile.png"]]);

      expect(mutation).toHaveBeenCalledWith(
        api.cli.messages.attachToResponse,
        expect.objectContaining({ check: { key: "mobile", status: "passed", label: "Mobile layout" } })
      );
    });

    it("passes a trimmed value and an artifact ID with no files (OS-2385)", async () => {
      query.mockResolvedValueOnce(threadRow);
      mutation.mockResolvedValueOnce({ messageId: "msg_reply", storageIds: [], checkResultId: "res_1" });
      setRun();
      attachToResponseCommand.setOptionValue("check", "test-cases");
      attachToResponseCommand.setOptionValue("passed", true);
      attachToResponseCommand.setOptionValue("value", " 12 cases ");
      attachToResponseCommand.setOptionValue("artifact", "art_1");

      await invoke(attachToResponseCommand, ["thr_1", []]);

      expect(mutation).toHaveBeenCalledWith(
        api.cli.messages.attachToResponse,
        expect.objectContaining({ attachments: [], check: { key: "test-cases", status: "passed", value: "12 cases", artifactId: "art_1" } })
      );
    });

    it.each([
      [{ value: "High" }, ["shot.png"], "--value needs --check"],
      [{ artifact: "art_1" }, [], "--artifact needs --check"],
      [{ check: "ui" }, ["shot.png"], "--check needs exactly one of --passed, --warning, --failed, --not-performed."],
      [{ check: "ui", passed: true, failed: true }, ["shot.png"], "--check needs exactly one of"],
      [{ check: "ui", failed: true }, ["shot.png"], "--failed needs --note with the reason."],
      [{ check: "ui", warning: true, note: "  " }, [], "--warning needs --note with the reason."],
      [{ passed: true }, ["shot.png"], "need --check <key>"],
      [{}, [], "Pass at least one file or --reuse <ref>, or --check <key> to report a check."],
    ])("rejects %o before uploading anything", async (flags, files, message) => {
      setRun();
      for (const [name, value] of Object.entries(flags)) attachToResponseCommand.setOptionValue(name, value);

      await expect(invoke(attachToResponseCommand, ["thr_1", files])).rejects.toThrow(message);
      expect(mutation).not.toHaveBeenCalled();
    });
  });

  describe("threads checks (OS-2291)", () => {
    it("lists the task's checks with their current status", async () => {
      query.mockResolvedValueOnce({ ...threadRow, associatedTaskId: "task_1" }).mockResolvedValueOnce({
        checklists: [],
        checklistId: null,
        checks: [
          { key: "tests", label: "All tests pass", instruction: "Run pnpm test", added: false, results: [] },
          { key: "ui", label: "UI verified", instruction: "", added: false, results: [{ status: "failed", note: "Overlap", value: "High" }] },
        ],
      });

      await invoke(listThreadChecksCommand, ["thr_1"]);

      expect(query).toHaveBeenLastCalledWith(api.checks.checklists.getForThread, { threadId: "thr_1" });
      const output = vi.mocked(console.log).mock.calls.flat().join("\n");
      expect(output).toContain("tests");
      expect(output).toContain("Run pnpm test");
      expect(output).toContain("[pending]");
      expect(output).toContain("[failed]");
      expect(output).toContain("Note: Overlap");
      expect(output).toContain("Value: High");
    });

    it("lists a thread's own checks when it has no task (OS-2293)", async () => {
      query.mockResolvedValueOnce(threadRow).mockResolvedValueOnce({
        checklists: [],
        checklistId: null,
        checks: [{ key: "tests", label: "All tests pass", instruction: "", added: false, results: [{ status: "passed" }] }],
      });

      await invoke(listThreadChecksCommand, ["thr_1"]);

      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("[passed]");
    });
  });

  describe("threads attach-task (OS-1713)", () => {
    it("resolves a bare ref against the thread's project and attaches it", async () => {
      query
        .mockResolvedValueOnce(threadRow) // getSummary for the thread's project
        .mockResolvedValueOnce({ results: [{ task: { _id: "task_9" } }] });
      mutation.mockResolvedValueOnce(null);

      await invoke(attachTaskToThreadCommand, ["thr_1", "OS-1713"]);

      expect(query).toHaveBeenCalledWith(api.tasks.core.getByRefs, { refs: ["OS-1713"], projectId: "proj_web_1" });
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.attachTask, { threadId: "thr_1", taskId: "task_9" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Task attached to thread");
    });

    it("rejects an org-scoped ref before any request", async () => {
      await expect(invoke(attachTaskToThreadCommand, ["thr_1", "acme/OS-5"])).rejects.toThrow("bare ref like OS-5");
      expect(query).not.toHaveBeenCalled();
      expect(mutation).not.toHaveBeenCalled();
    });

    it("propagates attach errors without printing success", async () => {
      query.mockResolvedValueOnce(threadRow).mockResolvedValueOnce({ results: [{ task: { _id: "task_9" } }] });
      mutation.mockRejectedValueOnce(new Error("This thread already has an attached task"));
      await expect(invoke(attachTaskToThreadCommand, ["thr_1", "OS-1713"])).rejects.toThrow("already has an attached task");
      expect(console.log).not.toHaveBeenCalled();
    });
  });

  describe("threads attach-pr", () => {
    it("attaches the PR to the thread and prints the link to send in messages", async () => {
      const url = "https://app.convoy.build/o/acme/OS/pull-requests?repo=contoso%2Fconvoy&pr=482";
      mutation.mockResolvedValueOnce({ url });
      await invoke(attachPullRequestToThreadCommand, ["thr_1", "contoso/convoy#482"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.attachPullRequest, { threadId: "thr_1", pullRequest: "contoso/convoy#482" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Pull request attached to thread");
      expect(console.log).toHaveBeenCalledWith(`  Link it in messages as [PR title](${url} "state=open")`);
    });
  });

  describe("threads attach-issue", () => {
    it("attaches the issue to the thread and prints its Convoy link", async () => {
      const url = "https://app.convoy.build/o/acme/OS/issues?repo=contoso%2Fconvoy&issue=412";
      mutation.mockResolvedValueOnce({ url });
      await invoke(attachIssueToThreadCommand, ["thr_1", "contoso/convoy#412"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.core.attachIssue, { threadId: "thr_1", issue: "contoso/convoy#412" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Issue attached to thread");
      expect(console.log).toHaveBeenCalledWith(`  ${url}`);
    });
  });

  describe("threads watch-pr", () => {
    const started = {
      pullRequest: "contoso/convoy#482",
      url: "https://github.com/contoso/convoy/pull/482",
      alreadyWatching: false,
      headSha: "1a2b3c4d5e",
      baseRef: "main",
      conflicts: false,
      failingChecks: [{ name: "test", url: "https://github.com/runs/1" }],
      runningChecks: [{ name: "build", url: null }],
    };

    it("starts the watch and prints what already fails", async () => {
      action.mockResolvedValueOnce(started);
      await invoke(watchPullRequestCommand, ["thr_1", "contoso/convoy#482"]);
      expect(action).toHaveBeenCalledWith(api.integrations.github.pullRequestWatches.watch, { threadId: "thr_1", pullRequest: "contoso/convoy#482" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + ` Watching contoso/convoy#482 ${chalk.dim(started.url)}`);
      expect(console.log).toHaveBeenCalledWith(`  - test ${chalk.dim("https://github.com/runs/1")}`);
      expect(console.log).toHaveBeenCalledWith("  - build");
      expect(console.log).toHaveBeenCalledWith("Convoy reports only what changes from now on: fix what already fails, then end your turn.");
    });

    it("--auto-merge turns on auto-merge with --method, squash by default, and --method alone is refused", async () => {
      const parse = (argv: string[]) => {
        Reflect.set(watchPullRequestCommand, "optsWithGlobals", () => ({ project: "WEB" }));
        return watchPullRequestCommand.parseAsync(argv, { from: "user" });
      };
      action.mockResolvedValueOnce({ ...started, autoMerge: "rebase" }).mockResolvedValueOnce({ ...started, autoMerge: "squash" });
      await parse(["thr_1", "--auto-merge", "--method", "rebase"]);
      expect(action).toHaveBeenLastCalledWith(api.integrations.github.pullRequestWatches.watch, { threadId: "thr_1", autoMerge: "rebase" });
      expect(console.log).toHaveBeenCalledWith("Auto-merge is on (rebase): GitHub merges it once its required checks and reviews are in.");
      await parse(["thr_1", "--auto-merge"]);
      expect(action).toHaveBeenLastCalledWith(api.integrations.github.pullRequestWatches.watch, { threadId: "thr_1", autoMerge: "squash" });
      watchPullRequestCommand.exitOverride().configureOutput({ writeErr: () => {} });
      await expect(parse(["thr_1", "--method", "fast-forward"])).rejects.toThrow("Allowed choices are squash, merge, rebase");
      await expect(parse(["thr_1", "--method", "merge"])).rejects.toThrow("--method needs --auto-merge");
      expect(action).toHaveBeenCalledTimes(2);
      // A clean parse resets the shared command's options for the tests after this one.
      action.mockResolvedValueOnce(started);
      await parse(["thr_1"]);
    });

    it("watches the attached PR when none is named", async () => {
      action.mockResolvedValueOnce({ ...started, failingChecks: [], runningChecks: [] });
      await invoke(watchPullRequestCommand, ["thr_1", undefined]);
      expect(action).toHaveBeenCalledWith(api.integrations.github.pullRequestWatches.watch, { threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith("Convoy messages this thread when checks fail or pass, the branch conflicts, or someone else comments or reviews. End your turn now.");
    });
  });

  describe("threads unwatch-pr", () => {
    it("stops the watch", async () => {
      mutation.mockResolvedValueOnce(null);
      await invoke(unwatchPullRequestCommand, ["thr_1"]);
      expect(mutation).toHaveBeenCalledWith(api.integrations.github.pullRequestWatches.unwatch, { threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Stopped watching the pull request");
    });
  });

  describe("threads unsubscribe", () => {
    it("stops the subscriptions on the named thread, and says when there was none", async () => {
      mutation.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await invoke(unsubscribeThreadCommand, ["thr_1"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.threads.subscriptions.unsubscribe, { threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Unsubscribed");
      await invoke(unsubscribeThreadCommand, ["thr_1"]);
      expect(console.log).toHaveBeenCalledWith("No subscription to stop");
    });
  });

  describe("threads subscribe", () => {
    it("subscribes the run's own thread to every event, or the named ones", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "ctx.sig");
      onTestFinished(() => vi.unstubAllEnvs());
      mutation.mockResolvedValue(null);
      await invoke(subscribeThreadCommand, ["thr_1"]);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.threads.subscriptions.subscribe, {
        threadId: "thr_1", events: ["finished", "failed", "stopped", "question"], attributionToken: "ctx.sig",
      });
      subscribeThreadCommand.setOptionValue("events", "question");
      await invoke(subscribeThreadCommand, ["thr_1"]);
      expect(mutation).toHaveBeenLastCalledWith(api.cli.threads.subscriptions.subscribe, { threadId: "thr_1", events: ["question"], attributionToken: "ctx.sig" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Subscribed: question");
    });
  });

  describe("threads answer", () => {
    it("sends one answer per --answer, in order, with the run's thread context", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "ctx.sig");
      onTestFinished(() => vi.unstubAllEnvs());
      mutation.mockResolvedValueOnce(null);
      answerThreadCommand.parseOptions(["--request", "req-1", "--answer", "Postgres", "--answer", "Redis, Memcached"]);
      await invoke(answerThreadCommand, ["thr_1"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.interactionRequests.answer, {
        threadId: "thr_1", requestId: "req-1", answers: ["Postgres", "Redis, Memcached"], attributionToken: "ctx.sig",
      });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Answered");
    });
  });

  describe("threads rerun-checks", () => {
    const result = {
      pullRequest: "contoso/convoy#482",
      url: "https://github.com/contoso/convoy/pull/482",
      headSha: "1a2b3c4d5e",
      rerun: [{ name: "CI", url: "https://github.com/actions/runs/11", attempt: 2 }],
      capped: [{ name: "Lint", url: null }],
      notRerun: [{ name: "Deploy", url: null }],
      watched: true,
    };

    it("prints the re-runs, the runs at the limit, and that the watch reports", async () => {
      action.mockResolvedValueOnce(result);
      await invoke(rerunChecksCommand, ["thr_1"]);
      expect(action).toHaveBeenCalledWith(api.integrations.github.pullRequestWatches.rerunFailedChecks, { threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + ` Re-running failed jobs on contoso/convoy#482 (1a2b3c4) ${chalk.dim(result.url)}`);
      expect(console.log).toHaveBeenCalledWith(`  - CI, attempt 2 ${chalk.dim("https://github.com/actions/runs/11")}`);
      expect(console.log).toHaveBeenCalledWith("  - Lint");
      expect(console.log).toHaveBeenCalledWith("GitHub refused these, or stopped answering before them:");
      expect(console.log).toHaveBeenCalledWith("  - Deploy");
      expect(console.log).toHaveBeenCalledWith("The watch reports the results. End your turn now.");
    });

    it("says when nothing can be re-run", async () => {
      action.mockResolvedValueOnce({ ...result, rerun: [], capped: [], notRerun: [], watched: false });
      await invoke(rerunChecksCommand, ["thr_1"]);
      expect(console.log).toHaveBeenCalledWith("No GitHub Actions run failed on contoso/convoy#482 (1a2b3c4). Checks from other CI systems can't be re-run from Convoy.");
    });
  });

  describe("threads create-pr (OS-2689)", () => {
    const result = {
      pullRequest: "contoso/convoy#483",
      number: 483,
      url: "https://app.convoy.build/o/contoso/WEB/pull-requests?repo=r&pr=483",
      githubUrl: "https://github.com/contoso/convoy/pull/483",
      base: "main",
      draft: false,
      attached: true,
      watchable: true,
    };
    const createPr = (options: Record<string, string | boolean>) => {
      resetCommandOptions(createPullRequestCommand);
      for (const [name, value] of Object.entries(options)) createPullRequestCommand.setOptionValue(name, value);
      return invoke(createPullRequestCommand, ["thr_1"]);
    };

    it("reads the branch and origin, warns about unpushed commits, opens the PR with the description file, and prints its Convoy link", async () => {
      getCurrentBranchMock.mockResolvedValueOnce("fix/billing");
      // Fetching over SSH and pushing over HTTPS to the same repository is fine (CR round 3 #1).
      getGitRemoteUrlMock.mockResolvedValueOnce("git@github.com:contoso/convoy.git").mockResolvedValueOnce("https://github.com/Contoso/convoy");
      // Two commits still local (CR round 1 #13); the head stays the branch's own name, whatever it tracks (round 2 #1).
      countUnpushedCommitsMock.mockResolvedValueOnce(2);
      readFileMock.mockResolvedValueOnce("Closes #12");
      action.mockResolvedValueOnce(result);
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await createPr({ title: "Fix billing", bodyFile: "body.md", base: "release" });
      expect(readFileMock).toHaveBeenCalledWith("body.md", "utf8");
      expect(action).toHaveBeenCalledWith(api.integrations.github.pullRequestCreation.create, {
        threadId: "thr_1", owner: "contoso", name: "convoy", head: "fix/billing", title: "Fix billing", body: "Closes #12", base: "release",
      });
      expect(error).toHaveBeenCalledWith(chalk.yellow("Warning: 2 local commits aren't pushed, so the pull request won't have them until you push."));
      expect(countUnpushedCommitsMock).toHaveBeenCalledWith(process.cwd(), "fix/billing");
      expect(getGitRemoteUrlMock).toHaveBeenCalledWith(process.cwd(), { push: true });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Opened contoso/convoy#483: fix/billing into main");
      expect(console.log).toHaveBeenCalledWith(`  Link it in messages as [Fix billing](${result.url} "state=open")`);
      // The watch takes the attached PR without the Convoy link, which it can't read (CR round 2 #3).
      expect(console.log).toHaveBeenCalledWith("  Watch it with: convoy threads watch-pr thr_1");
    });

    it("says when the PR isn't attached, and offers no watch the thread would refuse", async () => {
      const opened = async (outcome: { attached: boolean; watchable: boolean }) => {
        getCurrentBranchMock.mockResolvedValueOnce("topic");
        getGitRemoteUrlMock.mockResolvedValueOnce("https://github.com/contoso/convoy").mockResolvedValueOnce("https://github.com/contoso/convoy");
        countUnpushedCommitsMock.mockResolvedValueOnce(null);
        action.mockResolvedValueOnce({ ...result, ...outcome });
        vi.mocked(console.log).mockClear();
        await createPr({ title: "x" });
      };
      // No push URL of its own: Git prints the one it fetches from.
      await opened({ attached: false, watchable: false });
      expect(console.log).toHaveBeenCalledWith(`  It isn't attached to the thread: the thread has another pull request, or the attach failed. ${chalk.dim(result.githubUrl)}`);
      // A workflow lane or a Done thread (CR round 3 #4).
      await opened({ attached: true, watchable: false });
      expect(vi.mocked(console.log).mock.calls.flat().join("\n")).not.toMatch(/watch-pr|isn't attached/);
    });

    it("refuses a detached HEAD and an origin off github.com before calling Convoy, naming only the host", async () => {
      getCurrentBranchMock.mockResolvedValueOnce(null);
      await expect(createPr({ title: "x" })).rejects.toThrow("Check out the branch");
      getCurrentBranchMock.mockResolvedValueOnce("topic");
      // The remote's token never reaches the transcript (CR round 1 #5).
      getGitRemoteUrlMock.mockResolvedValueOnce("https://me:s3cret@gitlab.com/contoso/convoy.git?private_token=abc").mockResolvedValueOnce(null);
      const refused = createPr({ title: "x" });
      await expect(refused).rejects.toThrow("origin must be a github.com repository; this checkout's is on gitlab.com.");
      await expect(refused).rejects.not.toThrow(/s3cret|abc/);
      // `git push` would send the branch elsewhere than the PR's repository (CR round 3 #1).
      for (const pushUrl of ["git@github.com:maya/convoy.git", "https://me:s3cret@gitlab.com/contoso/convoy.git"]) {
        getCurrentBranchMock.mockResolvedValueOnce("topic");
        getGitRemoteUrlMock.mockResolvedValueOnce("https://github.com/contoso/convoy").mockResolvedValueOnce(pushUrl);
        const elsewhere = createPr({ title: "x" });
        await expect(elsewhere).rejects.toThrow("origin pushes to another repository than contoso/convoy, where the pull request opens. Point its push URL there: git remote set-url --push origin <url>");
        await expect(elsewhere).rejects.not.toThrow(/s3cret|maya/);
      }
      // Git gave no address, which says nothing about where it pushes (CR OS-3156 #4).
      getCurrentBranchMock.mockResolvedValueOnce("topic");
      getGitRemoteUrlMock.mockResolvedValueOnce("https://github.com/contoso/convoy").mockResolvedValueOnce(null);
      await expect(createPr({ title: "x" })).rejects.toThrow("Convoy can't read where origin pushes. Check it with: git remote get-url --push origin");
      expect(action).not.toHaveBeenCalled();
    });

    it("refuses --body with --body-file", async () => {
      resetCommandOptions(createPullRequestCommand);
      createPullRequestCommand.exitOverride();
      vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      await expect(createPullRequestCommand.parseAsync(["thr_1", "--title", "x", "--body", "a", "--body-file", "b"], { from: "user" })).rejects.toThrow(/cannot be used with option '--body/);
      expect(action).not.toHaveBeenCalled();
    });
  });

  describe("threads scheduled / unschedule (OS-2661)", () => {
    it("lists pending scheduled messages and deletes one", async () => {
      query.mockResolvedValueOnce([{ _id: "sched_1", content: "check usage", sendAt: Date.parse("2030-01-02T03:04:05Z"), createdAt: 1 }]);
      listScheduledMessagesCommand.setOptionValue("json", true);
      await invoke(listScheduledMessagesCommand, ["thr_1"]);
      expect(query).toHaveBeenCalledWith(api.cli.scheduledMessages.listPending, { threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('"sendAt": "2030-01-02T03:04:05.000Z"'));

      mutation.mockResolvedValueOnce(null);
      await invoke(unscheduleMessageCommand, ["sched_1"]);
      expect(mutation).toHaveBeenCalledWith(api.cli.scheduledMessages.remove, { scheduledMessageId: "sched_1" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Scheduled message deleted");
    });
  });

  describe("threads move-worktree (OS-2622)", () => {
    const target = { path: "/repo-worktrees/feat-x", repositoryId: "repo-1", worktreeId: "wt-1", branch: "feat/x" };

    it("verifies the worktree against the thread's checkout, then repoints the thread", async () => {
      query.mockResolvedValueOnce({ ...threadRow, path: "/repo" });
      inspectWorktreeMoveTargetMock.mockResolvedValueOnce(target);
      mutation.mockResolvedValueOnce(null);
      await invoke(moveWorktreeCommand, ["thr_1", "/repo-worktrees/feat-x/src"]);
      expect(inspectWorktreeMoveTargetMock).toHaveBeenCalledWith("/repo", resolve("/repo-worktrees/feat-x/src"));
      expect(mutation).toHaveBeenCalledWith(api.cli.worktrees.moveThread, { threadId: "thr_1", ...target });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " The thread's next run starts in /repo-worktrees/feat-x on feat/x");
    });

    it("rejects a group before touching Git", async () => {
      query.mockResolvedValueOnce(containerRow);
      await expect(invoke(moveWorktreeCommand, ["thr_group", "/repo-worktrees/feat-x"]))
        .rejects.toThrow("Groups and workflow runs have no working directory.");
      expect(inspectWorktreeMoveTargetMock).not.toHaveBeenCalled();
      expect(mutation).not.toHaveBeenCalled();
    });
  });

  describe("threads submit-guide", () => {
    const guide = { headSha: "head-1", steps: [{ title: "Schema", explanation: "Adds the table.", files: [{ path: "convex/schema.ts" }] }] };

    it("submits the guide file", async () => {
      readFileMock.mockResolvedValueOnce(JSON.stringify(guide));
      action.mockResolvedValueOnce({ status: "accepted", guideId: "guide_1" });
      await invoke(submitGuideCommand, ["thr_1", "guide.json"]);
      expect(readFileMock).toHaveBeenCalledWith("guide.json", "utf8");
      expect(action).toHaveBeenCalledWith(api.integrations.github.guides.submit, { threadId: "thr_1", ...guide });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Guide submitted");
    });

    it("prints every error Convoy returns", async () => {
      readFileMock.mockResolvedValueOnce(JSON.stringify(guide));
      action.mockResolvedValueOnce({ status: "rejected", errors: ["src/a.ts is not in any step.", "Step 1 has no files."] });
      await expect(invoke(submitGuideCommand, ["thr_1", "guide.json"])).rejects.toThrow(
        "Convoy did not accept the guide. Fix these and submit again:\n- src/a.ts is not in any step.\n- Step 1 has no files."
      );
    });

    it("reports why the guide could not be written", async () => {
      action.mockResolvedValueOnce({ status: "accepted", guideId: "guide_1" });
      submitGuideCommand.setOptionValue("failed", true);
      submitGuideCommand.setOptionValue("note", "Not a clone of acme/web");
      await invoke(submitGuideCommand, ["thr_1", undefined]);
      expect(readFileMock).not.toHaveBeenCalled();
      expect(action).toHaveBeenCalledWith(api.integrations.github.guides.submit, { threadId: "thr_1", failure: "Not a clone of acme/web" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Guide marked failed");
    });

    it("asks for a note with --failed, and a file without it", async () => {
      submitGuideCommand.setOptionValue("failed", true);
      await expect(invoke(submitGuideCommand, ["thr_1", undefined])).rejects.toThrow("--failed needs --note <why>");
      submitGuideCommand.setOptionValue("failed", undefined);
      await expect(invoke(submitGuideCommand, ["thr_1", undefined])).rejects.toThrow("Pass the guide file, or --failed --note <why>");
      expect(action).not.toHaveBeenCalled();
    });

    it("rejects a file that is not a guide before calling Convoy", async () => {
      readFileMock.mockResolvedValueOnce("{ nope");
      await expect(invoke(submitGuideCommand, ["thr_1", "guide.json"])).rejects.toThrow("guide.json is not valid JSON");
      readFileMock.mockResolvedValueOnce(JSON.stringify({ steps: [] }));
      await expect(invoke(submitGuideCommand, ["thr_1", "guide.json"])).rejects.toThrow('"headSha"');
      expect(action).not.toHaveBeenCalled();
    });
  });

  describe("threads read-guide", () => {
    const base = {
      _id: "guide_0",
      status: "ready",
      headSha: "head-1",
      steps: [
        {
          title: "Schema",
          explanation: "Adds the table.",
          attention: { kind: "risk", note: "Backfill needed." },
          files: [{ path: "convex/schema.ts", note: "The table", sha: "blob-1" }],
          questions: ["Why a new table?"],
          whatChanged: "Adds an index.",
        },
      ],
    };

    it("prints the base guide's steps numbered, without blob SHAs (OS-2431)", async () => {
      query.mockResolvedValueOnce(base);
      readGuideCommand.setOptionValue("base", true);
      await invoke(readGuideCommand, ["thr_1"]);
      expect(query).toHaveBeenCalledWith(api.integrations.github.guides.readForRun, { threadId: "thr_1", base: true });
      const printed = JSON.parse(vi.mocked(console.log).mock.calls[0][0] as string);
      expect(printed).toEqual({
        guideId: "guide_0",
        status: "ready",
        headSha: "head-1",
        steps: [{ number: 1, ...base.steps[0], files: [{ path: "convex/schema.ts", note: "The table" }] }],
      });
    });

    it("says to write a plain guide when the base is gone", async () => {
      query.mockResolvedValueOnce(null);
      readGuideCommand.setOptionValue("base", true);
      await invoke(readGuideCommand, ["thr_1"]);
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining("Write a plain guide"));
    });
  });

  describe("threads stop (OS-2875)", () => {
    it("stops the whole thread with no run selection and prints the success marker", async () => {
      mutation.mockResolvedValue(null);
      await invoke(stopThreadCommand, ["thr_1"]);
      expect(isFunction(mutation.mock.calls[0][0], api.cli.threads.runControl.cancelProcessing)).toBe(true);
      expect(mutation.mock.calls[0][1]).toEqual({ threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Stop requested");
      expect(query).not.toHaveBeenCalled();
    });

    it("sends the run's thread context, so a subscriber's own stop is known (OS-3031)", async () => {
      vi.stubEnv("CONVOY_THREAD_CONTEXT", "ctx.sig");
      mutation.mockResolvedValue(null);
      await invoke(stopThreadCommand, ["thr_1"]);
      vi.unstubAllEnvs();
      expect(mutation.mock.calls[0][1]).toEqual({ threadId: "thr_1", attributionToken: "ctx.sig" });
    });

    it("passes --source-thread as the stopping thread", async () => {
      mutation.mockResolvedValue(null);
      stopThreadCommand.setOptionValue("sourceThread", "thr_2");
      await invoke(stopThreadCommand, ["thr_1"]);
      expect(mutation.mock.calls[0][1]).toEqual({ threadId: "thr_1", stoppedBy: { kind: "thread", threadId: "thr_2" } });
    });

    it("prints JSON after success", async () => {
      mutation.mockResolvedValue(null);
      stopThreadCommand.setOptionValue("json", true);
      await invoke(stopThreadCommand, ["thr_1"]);
      expect(console.log).toHaveBeenCalledWith(JSON.stringify({ threadId: "thr_1" }, null, 2));
    });

    it("propagates stop errors without printing success", async () => {
      mutation.mockRejectedValueOnce(new Error("Groups and workflow runs cannot be stopped"));
      await expect(invoke(stopThreadCommand, ["thr_1"])).rejects.toThrow("cannot be stopped");
      expect(console.log).not.toHaveBeenCalled();
    });
  });

  // Closest: "threads done" below, whose mutation takes no title.
  describe("threads rename (OS-3414)", () => {
    it("sends the title and prints the success marker", async () => {
      mutation.mockResolvedValue(null);
      await invoke(renameThreadCommand, ["thr_1", "Fix invoice rounding"]);
      expect(isFunction(mutation.mock.calls[0][0], api.cli.threads.core.updateTitle)).toBe(true);
      expect(mutation.mock.calls[0][1]).toEqual({ threadId: "thr_1", title: "Fix invoice rounding" });
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Thread renamed");
    });

    it("prints JSON after success", async () => {
      mutation.mockResolvedValue(null);
      renameThreadCommand.setOptionValue("json", true);
      await invoke(renameThreadCommand, ["thr_1", "Fix invoice rounding"]);
      expect(console.log).toHaveBeenCalledWith(JSON.stringify({ threadId: "thr_1" }, null, 2));
    });

    it("propagates rename errors without printing success", async () => {
      mutation.mockRejectedValueOnce(new Error("Title is required"));
      await expect(invoke(renameThreadCommand, ["thr_1", " "])).rejects.toThrow("Title is required");
      expect(console.log).not.toHaveBeenCalled();
    });
  });

  describe("threads done", () => {
    it("prints the standard success marker and blank line for threads done", async () => {
      mutation.mockResolvedValue(null);
      await invoke(markThreadDoneCommand, ["thr_1"]);
      expect(console.log).toHaveBeenCalledWith(chalk.green("✓") + " Thread marked done");
      expect(console.log).toHaveBeenLastCalledWith();
    });

    it("marks a thread done and prints JSON after success", async () => {
      mutation.mockResolvedValue(null);
      markThreadDoneCommand.setOptionValue("json", true);
      await invoke(markThreadDoneCommand, ["thr_1"]);
      expect(isFunction(mutation.mock.calls[0][0], api.cli.threads.core.markDone)).toBe(true);
      expect(mutation.mock.calls[0][1]).toEqual({ threadId: "thr_1" });
      expect(console.log).toHaveBeenCalledWith(JSON.stringify({ threadId: "thr_1" }, null, 2));
      expect(query).not.toHaveBeenCalled();
    });

    it("propagates mark-done errors without printing success", async () => {
      mutation.mockRejectedValueOnce(new Error("Not authorized"));
      await expect(invoke(markThreadDoneCommand, ["thr_1"])).rejects.toThrow("Not authorized");
      expect(console.log).not.toHaveBeenCalled();
    });
  });
});
