import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/watch-tower";
import { site } from "@/lib/copy";

// Copy is checked against apps/web components/blocks/watch-tower, notification-toasts.tsx, project-usage-dashboard.tsx,
// cost-indicators.tsx, apps/cli threads/{list,get,send,done}.ts, watch-tower.md, notifications.md and cost-tracking.md.
export const watchTower: FeaturePageContent = {
  h1: "See where every agent on your team stands",
  hero: <crops.TeamRows />,
  sections: [
    {
      kind: "stage",
      label: "Project Watch Tower",
      title: "Spot the blocked agent, and whose it is",
      body: "A teammate's row shows the thread's title, owner and state, while the conversation stays with its owner. A thread moves to its new section the moment its agent's state changes.",
      mock: <crops.TeamStage />,
      caption: { title: "Know who to nudge", body: "A teammate's row names its owner, so Waiting for input tells you whose answer the agent needs." },
    },
    {
      kind: "split",
      side: "left",
      label: "Only mine",
      title: "Never be the reason an agent waits",
      body: "Switch Watch Tower to Only mine to list just your threads in the project. When each teammate clears their own, the whole team's agents keep moving.",
      caption: { title: "The question comes to you", body: "When an agent in the project asks you something, a toast quotes its question on whatever page you have open." },
      mock: <crops.MineWithToast />,
    },
    {
      kind: "cells",
      label: "Sections",
      title: "Clear the queue in order",
      body: "Start the morning with what your agents did overnight. Unblock the ones waiting on you first, then fix what failed, then review what's finished.",
      cells: [
        { title: "Answer what's waiting", body: "Reply to the agent's question, and its thread moves back to Running.", mock: <crops.Waiting /> },
        { title: "Fix what failed", body: "A failed thread stays in Failed after you open it, and leaves only when you reply or mark it read.", mock: <crops.FailedRun /> },
        { title: "Review the finished work", body: "Finished work stays in Needs your review until you mark it done, so nothing an agent delivers gets lost.", mock: <crops.AwaitingReview /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "Batch actions",
      title: "Close out the morning in one pass",
      body: "Once you've read the finished work, select it and mark it all done, up to 50 threads at a time. A running thread can't be selected, so no agent is closed mid-run.",
      mock: <crops.CloseOut />,
    },
    {
      kind: "cells",
      label: "Usage",
      title: "Know what the team spends on agents",
      body: "A project's Usage page adds up what its agents cost by teammate, model, coding tool and task, priced at each model's API rate.",
      cells: [
        { title: "Spend by teammate", body: "See what each teammate's agents cost over the last 30, 90 or 180 days.", mock: <crops.SpendByMember /> },
        { title: "Compare the models", body: "See each model's share of the tokens beside what it cost, and spot work a cheaper model could do.", mock: <crops.TokensByModel /> },
        { title: "Review the costliest tasks", body: "After a milestone, open the tasks that cost the most and rework the prompts behind them.", mock: <crops.ExpensiveTasks /> },
        { title: "See the cost on the thread", body: "The chip in the composer shows what this task and this thread have cost so far, by model.", mock: <crops.CostChip /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "CLI and MCP",
      title: "Work your queue from the terminal",
      body: "List your open threads in a project with `convoy threads list`, answer one, check where it stands and mark finished work done. Agents without a shell do the same over MCP.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "View settings", items: ["List or Board", "All threads or Only mine", "Hide any section"] },
    { label: "Batch actions", items: ["Mark as read", "Mark as done", "Move to review", "Delete"] },
    { label: "Toasts when", items: ["An agent asks you", "A run fails", "A run finishes"] },
    { label: "Usage page", items: ["Daily spend", "Spend by CLI", "Cache efficiency", "Agent runs"] },
  ],
  docs: { href: `${site.docsUrl}docs/using/ai-threads`, label: "AI threads" },
  neighbours: ["agent-threads", "multi-agent-work"],
};
