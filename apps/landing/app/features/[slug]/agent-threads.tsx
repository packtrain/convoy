import type { FeaturePageContent } from "@/components/feature-page";
import { CliLogoGrid } from "@/components/cli-logos";
import { crops } from "@/components/product-preview/agent-threads";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/using/ai-threads, scheduled-thread-messages.md and the cli-thread-* specs.
export const agentThreads: FeaturePageContent = {
  h1: "Run Claude Code, Codex and others from your browser",
  hero: <crops.PhoneThread />,
  sections: [
    {
      kind: "stage",
      label: "Threads",
      title: "See every command and every diff",
      body: "A thread is one conversation with a coding agent, streamed live from your machine. Each reply lists the commands it ran and the files it changed.",
      mock: <crops.ThreadStage />,
    },
    {
      kind: "split",
      side: "left",
      label: "Runtimes",
      title: "Pick the right agent for each job",
      body: "Choose the coding CLI, its model and how hard it thinks for each thread. Use the CLIs you already have, side by side in one project.",
      mock: <crops.Runtimes />,
      aside: <CliLogoGrid stacked />,
    },
    {
      kind: "cells",
      label: "Getting started",
      title: "Start a thread in three steps",
      body: "Convoy never runs your code. Your machine does, with the coding CLIs and logins already on it.",
      cells: [
        { title: "Connect your machine", body: "Run `convoy connect` on your machine, and a message you send in the browser reaches the coding CLIs installed there.", mock: <crops.Connect /> },
        { title: "Choose where it works", body: "Work in the repo as it is, or give the thread a new worktree: a separate checkout just for this thread.", mock: <crops.NewWorktree /> },
        { title: "Attach a task and send", body: "The agent picks up the task's description and plan, and the thread stays on the task with every other run on it.", mock: <crops.AttachAndSend /> },
      ],
    },
    {
      kind: "stage",
      label: "Steering",
      title: "Steer the agent while it works",
      body: "Messages you send mid-run wait in a queue, where you can still edit them. On Claude Code, Codex and Antigravity, Steer sends one into the run right away.",
      mock: <crops.SteerStage />,
      cells: [
        { title: "Approve commands before they run", body: "In Ask to approve mode, the agent waits for you before it runs a command or edits a file, on every runtime but Cursor.", mock: <crops.ApprovalCard /> },
        { title: "Undo a run you don't want", body: "Review each run's diff, then revert one file or undo the whole run.", mock: <crops.UndoCard /> },
      ],
    },
    {
      kind: "stage",
      label: "Annotations",
      title: "Mark up the agent's screenshot",
      body: "Open an image in the thread, drop numbered notes, arrows or freehand lines on it, and add it to your next message. On a full-page screenshot, only the parts around your marks are sent.",
      mock: <crops.AnnotateStage />,
      cells: [
        { title: "Your notes reach the agent as text", body: "The numbers are drawn on the image, and each comment goes in the text next to it, so the agent never has to read handwriting.", mock: <crops.AnnotationLabel /> },
        { title: "Teammates see what you asked for", body: "The sent message keeps the marked-up image with its numbered notes under it, for anyone reading the thread.", mock: <crops.AnnotatedMessage /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "Usage limits",
      title: "Keep threads moving while you're away",
      body: "When Claude Code or Codex stops at your plan's usage limit, Convoy can pick the thread back up once the limit resets, if you turn that on. An agent can also schedule a message that wakes a thread later.",
      mock: <crops.UsageLimitQueue />,
    },
    {
      kind: "cells",
      label: "Fork and handoff",
      title: "Try another approach without starting over",
      body: "Hand the thread off to another provider's model, and it carries on where the last one stopped. Or fork from a reply to try something else.",
      link: { href: "/features/multi-agent-work", label: "Multi-agent work" },
      plain: true,
      cells: [
        { title: "Plan in Claude Code, build in Codex", body: "Hand off from any reply and pick Codex for the new thread. It starts with the whole Claude Code conversation attached.", mock: <crops.HandoffMenu /> },
        { title: "Fork with the memory intact", body: "On Claude Code and Codex, a fork resumes the same session, so it remembers everything before that reply.", mock: <crops.ForkedThread /> },
        { title: "Put the other attempt away", body: "Mark the thread you won't keep done. Its tab moves to the Done menu, where you can still open it.", mock: <crops.DoneMenu /> },
      ],
    },
    {
      kind: "stage",
      label: "Sharing",
      title: "Let your team watch the run live",
      body: "Share a thread with your project, and teammates see the whole transcript as it streams, with no summary to write. They can read along, but only you can send to it.",
      mock: <crops.SharedStage />,
      cells: [
        { title: "Share from the thread's menu", body: "Share with project team copies a link that anyone on the project can open.", mock: <crops.ShareMenu /> },
        { title: "Share a whole group", body: "Teammates get every thread in it, from the plan to the review.", mock: <crops.GroupTabs /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Start threads from any shell",
      body: "You, a script or another agent can start a thread, message it and read its replies with `convoy threads`. Agents without a shell do the same over MCP.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Modes", items: ["Act", "Ask to approve", "Accept edits", "Auto", "Plan", "Sandboxed", "Guarded"] },
    { label: "In a thread", items: ["Tool calls", "Reasoning", "Context window meter", "Cost", "Changes per run"] },
    { label: "Start in", items: ["Work locally", "Existing worktree", "New worktree"] },
    { label: "Scheduling", items: ["`convoy threads send --in 7d`", "MCP `sendAt`", "Up to a year ahead", "Send now", "Delete"] },
  ],
  docs: { href: `${site.docsUrl}docs/using/ai-threads`, label: "AI threads" },
  start: { href: `${site.docsUrl}docs/cli`, label: "Install and connect" },
  neighbours: ["plans-and-artifacts", "environments"],
};
