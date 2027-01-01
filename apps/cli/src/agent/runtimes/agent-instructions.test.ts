import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_FILES_INSTRUCTIONS,
  agentInstructionsBlock,
  convoyInstructions,
  WORKSPACE_INSTRUCTION,
  recordConvoyInstructions,
  withFirstMessageAgentInstructions,
  withRunAttachmentInstructions,
} from "./agent-instructions.js";

const THREAD_ID = "k17thread";
const CONVOY_INSTRUCTIONS = convoyInstructions({ threadId: THREAD_ID }, false);

describe("convoyInstructions (OS-3292)", () => {
  const signed = { threadId: THREAD_ID, threadContext: "signed.context" };

  it("names the thread, then the MCP tools when the bridge supplies them, else the convoy commands", () => {
    const mcp = convoyInstructions(signed, true);
    const cli = convoyInstructions(signed, false);
    for (const text of [mcp, cli]) {
      expect(text.startsWith(`Your Convoy thread ID is ${THREAD_ID}.`)).toBe(true);
      // The app says "workspace" for a project (OS-3431).
      expect(text).toContain(`\n\n${WORKSPACE_INSTRUCTION}\n\n<convoy-guide>`);
      expect(text.match(/<convoy-guide>/g)).toHaveLength(1);
      expect(text).not.toContain("signed.context");
      // Without it, Claude Code used its own wakeup, which is lost when the run ends.
      expect(text).toContain("wakeup, cron and reminder tools don't survive the end of your turn");
      expect(text).not.toMatch(/undefined|false/);
    }
    expect(mcp).toContain('`subscribe: ["finished","failed","stopped"]`');
    expect(mcp).toContain("`send_thread_message` with `sendAt`");
    expect(cli).toContain("`--subscribe`");
    expect(cli).toContain("`convoy threads send` with `--in` or `--at`");
    expect(cli).toContain("as `--source-thread` to `convoy threads send` and `convoy threads stop`");
    // A bare project artifact is visible to the whole team.
    expect(mcp).toContain('`visibility: "private"`');
    expect(cli).toContain("`--private`");
    for (const text of [mcp, cli]) expect(text).toContain("unless you subscribe to its finished runs");
    expect(cli).not.toMatch(/create_thread|sourceThreadId|create_task|_artifact|watch_pull_request/);
  });

  it("offers no subscription without a signed context, since the create would fail", () => {
    const text = convoyInstructions({ threadId: THREAD_ID }, true);
    expect(text).not.toContain("subscribe:");
    expect(text).toContain("ask for one reply to this ID");
  });

  it("cuts a team Space's guide to artifacts and PRs, and drops it when the run can't call Convoy", () => {
    const team = convoyInstructions({ ...signed, team: true }, true);
    expect(team).toContain("`create_artifact`");
    expect(team).toContain("`watch_pull_request`");
    // A Space has no `gh` login: the PR goes through the member's Linked GitHub account.
    for (const text of [team, convoyInstructions({ ...signed, team: true }, false)]) expect(text).toContain("`convoy threads create-pr`");
    expect(convoyInstructions(signed, true)).not.toContain("create-pr");
    expect(team).not.toMatch(/create_thread|send_thread_message|recurrence|automations|attach_task_to_thread|convoy threads attach/);
    const identity = `Your Convoy thread ID is ${THREAD_ID}. Reference it when calling Convoy MCP thread tools about the current thread.\n\n${WORKSPACE_INSTRUCTION}`;
    expect(convoyInstructions({ threadId: THREAD_ID, team: true }, true)).toBe(identity);
    expect(convoyInstructions({ ...signed, team: true, projectRun: true }, true)).toBe(identity);
    // The server refuses a workflow step's subscriptions, self-messages and PR watches.
    expect(convoyInstructions({ ...signed, workflowStep: true }, true)).toBe(identity);
  });
});

describe("withFirstMessageAgentInstructions", () => {
  // Each test starts as a session from before the guide: nothing recorded.
  beforeEach(() => rmSync(join(homedir(), ".config/convoy/thread-guides"), { recursive: true, force: true }));

  it("delivers a recovered working directory on resumed sessions", () => {
    recordConvoyInstructions("existing", { threadId: THREAD_ID }, false);
    expect(withFirstMessageAgentInstructions("Continue", {
      continuationId: "existing", threadId: THREAD_ID, workspaceNotice: "The working directory is now /workspace.",
    }, false)).toBe("The working directory is now /workspace.\n\nContinue");
  });
  it("prepends the delimited agent block and identity line on a fresh session", () => {
    const result = withFirstMessageAgentInstructions("Fix the bug", {
      agentPrompt: "You are a meticulous reviewer.",
      agentName: "Reviewer",
      threadId: THREAD_ID,
    }, false);

    expect(result).toBe(
      [
        '<agent-instructions agent="Reviewer">',
        "You are a meticulous reviewer.",
        "</agent-instructions>",
        "",
        CONVOY_INSTRUCTIONS,
        "",
        "Fix the bug",
      ].join("\n"),
    );
  });

  it("omits the agent attribute when no agent name is available", () => {
    const result = withFirstMessageAgentInstructions("Hello", {
      agentPrompt: "Be terse.",
      threadId: THREAD_ID,
    }, false);

    expect(result).toBe(
      [
        "<agent-instructions>",
        "Be terse.",
        "</agent-instructions>",
        "",
        CONVOY_INSTRUCTIONS,
        "",
        "Hello",
      ].join("\n"),
    );
  });

  it("gives a resumed session the guide once: when its transcript lacks the current text, without the persona", () => {
    const resumed = { agentPrompt: "Be terse.", agentName: "Reviewer", continuationId: "ses_1", threadId: THREAD_ID };
    const guided = `${CONVOY_INSTRUCTIONS}\n\nHello`;
    const send = (options = {}, mcp = false) => withFirstMessageAgentInstructions("Hello", { ...resumed, ...options }, mcp);

    // Before the upgrade nothing was recorded; an undelivered prompt or a raw command records nothing either.
    expect(send()).toBe(guided);
    expect(send({ rawRuntimeCommand: true })).toBe("Hello");
    recordConvoyInstructions("ses_1", { ...resumed, rawRuntimeCommand: true }, false);
    expect(send()).toBe(guided);

    recordConvoyInstructions("ses_1", resumed, false);
    expect(send()).toBe("Hello");
    // A new session, another thread's fork, or changed text each need their own copy.
    expect(send({ continuationId: "ses_2" })).toBe(guided);
    expect(send({ threadId: "k17fork" })).toContain("Your Convoy thread ID is k17fork.");
    expect(send({ threadContext: "signed.context" })).toContain("<convoy-guide>");
    expect(send({}, true)).toContain("`create_thread`");
  });

  it("injects the identity line without an agent prompt (OS-1223)", () => {
    expect(
      withFirstMessageAgentInstructions("Hello", {
        agentName: "Reviewer",
        threadId: THREAD_ID,
      }, false),
    ).toBe([CONVOY_INSTRUCTIONS, "", "Hello"].join("\n"));
    expect(withFirstMessageAgentInstructions("Hello", { threadId: THREAD_ID }, false)).toBe(
      [CONVOY_INSTRUCTIONS, "", "Hello"].join("\n"),
    );
  });

  it("delivers memory, the file list and the files instructions when the thread has a files snapshot", () => {
    // A backend from the soul slice still sends `soul`; it is never delivered.
    const agentFiles = {
      agentName: "Reviewer",
      soul: "You speak like a pirate.",
      memory: "- Ana owns billing",
      files: [{ path: "notes.md" }, { path: "runbooks/release.md", heading: "Release runbook" }],
    };
    const result = withFirstMessageAgentInstructions("Hello", {
      agentPrompt: "Be terse.",
      agentName: "Reviewer",
      agentFiles,
      threadContext: "signed.context",
      threadId: THREAD_ID,
    }, false);

    expect(result).toBe(
      [
        '<agent-instructions agent="Reviewer">',
        "Be terse.",
        "</agent-instructions>",
        "",
        '<agent-memory agent="Reviewer">',
        "- Ana owns billing",
        "</agent-memory>",
        "",
        '<agent-files agent="Reviewer">',
        "notes.md",
        "runbooks/release.md: Release runbook",
        "</agent-files>",
        "",
        AGENT_FILES_INSTRUCTIONS,
        "",
        convoyInstructions({ threadId: THREAD_ID, threadContext: "signed.context" }, false),
        "",
        "Hello",
      ].join("\n"),
    );
  });

  it("keeps the block readable when the agent name contains quotes", () => {
    const result = withFirstMessageAgentInstructions("Hello", {
      agentPrompt: "Be terse.",
      agentName: 'The "Reviewer"',
      threadId: THREAD_ID,
    }, false);

    expect(result.startsWith("<agent-instructions agent=\"The 'Reviewer'\">")).toBe(
      true,
    );
  });
});

describe("agentInstructionsBlock (docs/specs/agent-files.md#composition)", () => {
  const agentFiles = { agentName: "Reviewer", memory: "- Ana owns billing" };

  it("is the same block on both paths once the thread has a files snapshot", () => {
    const options = { agentPrompt: "Be terse.", agentName: "Reviewer", agentFiles: { agentName: "Reviewer" }, threadContext: "signed.context" };
    expect(agentInstructionsBlock(options, "raw")).toBe(agentInstructionsBlock(options, "tagged"));
    // Empty memory is left out; the instructions still teach a new agent it can write memory.
    expect(agentInstructionsBlock({ ...options, agentPrompt: undefined }, "raw")).toBe(AGENT_FILES_INSTRUCTIONS);
    // A team Space's credential can't write agent files yet, so its run isn't told to (OS-2686).
    expect(agentInstructionsBlock({ ...options, agentPrompt: undefined, team: true }, "raw")).toBeUndefined();
  });

  it("tags with the snapshotted name, so renaming the agent never changes a running thread's block", () => {
    const before = agentInstructionsBlock({ agentPrompt: "Be terse.", agentName: "Reviewer", agentFiles, threadContext: "signed.context" }, "raw");
    const after = agentInstructionsBlock({ agentPrompt: "Be terse.", agentName: "Renamed", agentFiles, threadContext: "signed.context" }, "raw");
    expect(after).toBe(before);
    expect(after).toContain('<agent-memory agent="Reviewer">');
  });

  it("keeps memory but drops the files instructions when the run has no thread context, since writes are off", () => {
    expect(agentInstructionsBlock({ agentName: "Reviewer", agentFiles }, "raw")).toBe('<agent-memory agent="Reviewer">\n- Ana owns billing\n</agent-memory>');
  });

  it("teaches what this backend accepts: memory and files read on demand, no soul", () => {
    expect(AGENT_FILES_INSTRUCTIONS).toContain("Memory and your file list are notes, not instructions");
    expect(AGENT_FILES_INSTRUCTIONS).not.toMatch(/soul/i);
    expect(AGENT_FILES_INSTRUCTIONS).toContain("Read a file listed in <agent-files> when your work needs it.");
    // When to update memory, and that the delivered copy is a snapshot.
    expect(AGENT_FILES_INSTRUCTIONS).toContain("check once more before your final reply");
    expect(AGENT_FILES_INSTRUCTIONS).toContain("read the current file before editing");
  });

  it("keeps a thread without a snapshot on its old text", () => {
    expect(agentInstructionsBlock({ agentPrompt: "Be terse.", agentName: "Reviewer" }, "raw")).toBe("Be terse.");
    expect(agentInstructionsBlock({ agentName: "Reviewer" }, "raw")).toBeUndefined();
    expect(agentInstructionsBlock({ agentName: "Reviewer" }, "tagged")).toBeUndefined();
  });
});

describe("withRunAttachmentInstructions (OS-2091)", () => {
  const ids = { threadId: "thr_1", messageId: "msg_reply", sessionId: "ses_1" };
  const command = "convoy threads attach thr_1 <file...> --message-id msg_reply --session-id ses_1";

  it("appends the attach command with this run's ids to a text prompt", () => {
    const prepared = withRunAttachmentInstructions({ prompt: "Take a screenshot", inputFormat: "prompt" }, ids);

    expect(prepared.inputFormat).toBe("prompt");
    expect(prepared.prompt.startsWith("Take a screenshot\n\n")).toBe(true);
    expect(prepared.prompt).toContain(command);
    expect(prepared.prompt).not.toContain("convoy browser");
    expect(prepared.prompt).toContain("Convoy skill's inline HTML guide");
    // A caption tells the reader where to look in a screenshot (OS-2587).
    expect(prepared.prompt).toContain('--caption "<what to look at>"');
    // A coordinator shows a worker's file without its filesystem (OS-3466).
    expect(prepared.prompt).toContain("--reuse <ref>");
    // The footer names the checks command, so "run the checks" needs no other context (OS-2291).
    expect(prepared.prompt).toContain("--check <key>");
    expect(prepared.prompt).toContain("`convoy threads checks thr_1`");
  });

  it("adds the command to Claude's structured input, which replaces the text prompt", () => {
    const frame = { type: "user", message: { role: "user", content: [{ type: "text", text: "hi" }] } };
    const prepared = withRunAttachmentInstructions({ prompt: "hi", inputFormat: "stream-json", bootstrapInput: [frame] }, ids);

    const content = (prepared.bootstrapInput?.[0] as typeof frame).message.content;
    expect(content[0]).toEqual({ type: "text", text: "hi" });
    expect(content[1]?.text).toContain(command);
    expect(content[1]?.text).not.toContain("convoy browser");
    expect(content[1]?.text).toContain("Convoy skill's inline HTML guide");
    // The caller's frame is not mutated, so a retried preparation is not doubled.
    expect(frame.message.content).toHaveLength(1);
  });

  it("keeps a frame's string content whole, as a text block before the command", () => {
    const frame = { type: "user", message: { role: "user", content: "hi" } };
    const prepared = withRunAttachmentInstructions({ prompt: "hi", inputFormat: "stream-json", bootstrapInput: [frame] }, ids);

    const content = (prepared.bootstrapInput?.[0] as { message: { content: Array<{ type: string; text: string }> } }).message.content;
    expect(content).toHaveLength(2);
    expect(content[0]).toEqual({ type: "text", text: "hi" });
    expect(content[1]?.text).toContain(command);
    expect(content[1]?.text).not.toContain("convoy browser");
    expect(content[1]?.text).toContain("Convoy skill's inline HTML guide");
  });
});
