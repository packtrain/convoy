import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/multi-agent-work";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/using/{workflows,ai-threads} and the workflows, thread-groups,
// cli-thread-agent-sent-messages, scheduled-thread-messages, cli-runtime-commands and mcp-server specs.
export const multiAgentWork: FeaturePageContent = {
  h1: "Let one agent run the team",
  sections: [
    {
      kind: "diagram",
      label: "Thread groups",
      title: "See the whole team from one thread",
      body: "Each agent gets its own thread: one conversation, one model, one job. They report back to the thread you started, the coordinator. Open any of them to read its work or step in.",
      diagram: <crops.TeamDiagram />,
      cells: [
        { title: "Every agent gets a tab", body: "Threads the coordinator starts open as tabs beside it, so you switch between agents without leaving the group.", mock: <crops.GroupTabs /> },
        { title: "Know what an agent sent", body: "A message from another thread is tinted and badged, and the badge opens the thread that sent it.", mock: <crops.AgentMessage /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Built-in tools",
      title: "Ask for a team in plain words",
      body: "Convoy's thread tools come with every thread, so there is nothing to install or connect. You write the brief, and the coordinator starts the threads.",
      caption: { title: "Give each job a model and a next stop", body: "Say what each thread does, which model runs it, and who reads its answer. Here the review goes to the implementer, not back to you." },
      mock: <crops.NewThread />,
    },
    {
      kind: "diagram",
      label: "Review loops",
      title: "Pair an implementer with a reviewer",
      body: "Tell the reviewer to send its findings straight to the implementer, and the implementer to ask for another look once it has fixed them. They go back and forth until a review comes back clean.",
      link: { href: "/features/agent-threads", label: "Agent threads" },
      diagram: <crops.ReviewLoop />,
      captions: [
        { title: "Review on a different model", body: "A model reviewing its own code tends to agree with it. If Opus 5.5 wrote it, ask for the reviewer on Fable 5.2." },
        { title: "Compact before a long review", body: "Tell the reviewer to check the implementer's context window and send `/compact` first when it is nearly full." },
      ],
    },
    {
      kind: "stage",
      label: "Workflows",
      title: "Save the routine as a workflow",
      body: "A workflow writes the team down once. Stages run one after another, lanes run side by side, and every run follows the same steps.",
      mock: <crops.WorkflowStage />,
      caption: { title: "The builder remembers the plan", body: "A Single lane keeps one thread for the whole run, so the thread that wrote the plan also builds it." },
      cells: [
        { title: "Start a run with a task attached", body: "Pick the workflow in the composer, edit its first prompt for this run, and send. Its threads collect under one row.", mock: <crops.StartRun /> },
        { title: "See your workflow's progress", body: "Every run thread shows where the run stands: finished steps get a check, the current one spins, and later stages wait. Here the plan is approved and the build is running.", mock: <crops.RunMidway /> },
      ],
    },
    {
      kind: "tabs",
      label: "Gates",
      title: "Gate each stage before the next",
      body: "The next stage waits until every step in this one has finished. Put a test run, an approval or a second opinion at the gate.",
      tabs: [
        { title: "Bash step", body: "Run the tests after the build. A failing script goes back to the agent to fix before the run moves on.", mock: <crops.BashStep /> },
        { title: "Wait for human", body: "Read the plan before any code is written, then Approve to start the build.", mock: <crops.WaitStep /> },
        { title: "Parallel lane", body: "Start several reviewers at once, each in a fresh thread. Lanes share one checkout, so give each reviewer its own area.", mock: <crops.ParallelLane /> },
      ],
    },
    {
      kind: "cells",
      label: "Run view",
      title: "Recover a run without starting over",
      body: "A failed step stops only its own lane. The other lanes finish the stage, then the run waits for you.",
      cells: [
        { title: "Retry once you fix the cause", body: "Retry runs the failed step again, or Skip moves the run on without it.", mock: <crops.RetryStep /> },
        { title: "Cancel what you no longer need", body: "Cancel stops the running and queued steps. The run's threads stay, with everything they did.", mock: <crops.CancelDialog /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Run the whole team from a shell",
      body: "Start threads, message them, run workflows and approve steps with `convoy` commands. Agents without a shell get the thread tools over MCP.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Step types", items: ["Prompt", "Wait for human", "Bash script"] },
    { label: "Bash results", items: ["Report on failures", "Always report to the agent", "Stop on failure"] },
    { label: "Run controls", items: ["Approve", "Retry", "Skip", "Resume", "Cancel"] },
  ],
  docs: { href: `${site.docsUrl}docs/using/workflows`, label: "Workflows" },
  start: { href: `${site.docsUrl}docs/using/ai-threads`, label: "AI threads" },
  neighbours: ["agents-and-skills", "agent-threads"],
};
