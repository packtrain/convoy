import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/pull-request";
import { site } from "@/lib/copy";

// Copy is checked against apps/web components/blocks/integrations/github and checks/task-evidence-card.tsx, apps/cli
// threads/{attach-pr,watch-pr,unwatch-pr,read-guide,submit-guide}.ts, github-integration.md and pull-request-watch.md.
export const pullRequests: FeaturePageContent = {
  h1: "Review pull requests with the work behind them",
  hero: <crops.GuideStep />,
  sections: [
    {
      kind: "stage",
      label: "Guides",
      title: "Read the change in order, not file by file",
      body: "A Guide is an agent's walkthrough of a pull request: a few steps in reading order, each beside its diffs, with a note where your judgment is needed.",
      mock: <crops.GuideStage />,
      caption: { title: "Get a Guide before a 40-file review", body: "Request a Guide before you open a big pull request, and read it a step at a time instead of in file order." },
      cells: [
        { title: "Read only what changed", body: "After a push, Update guide writes a Follow-up guide that marks each step Unchanged, Updated or New.", mock: <crops.FollowUp /> },
        { title: "Teach Guides your team's rules", body: "The project's Guide prompt tells every Guide what to put first, which skills to follow and what to skip.", mock: <crops.GuidePrompt /> },
      ],
    },
    {
      kind: "cells",
      label: "Tasks, threads and proof",
      title: "Open the task, threads and proof from the pull request",
      body: "Each pull request shows the task it ships, the agent threads that worked on it, and the proof those agents reported, next to GitHub's own checks.",
      link: { href: "/features/checks-and-evidence", label: "Checks and evidence" },
      cells: [
        { title: "Put the ref in the branch", body: "A task ref in the title, branch name or labels links the task, so `ns-142-webhook-retries` needs no extra step.", mock: <crops.LinkedTask /> },
        { title: "Every thread in one place", body: "Every thread attached to the pull request shows on it, from the one that wrote the code to the one that wrote the Guide.", mock: <crops.PullRequestThreads /> },
        { title: "Run your Checklist on every pull request", body: "Give every pull request the questions your reviewers ask, and an agent answers each one with proof.", mock: <crops.PrChecklist /> },
        { title: "Proof next to CI", body: "The task's Checks sit under GitHub's checks, so a failed Mobile layout shows up before you merge.", mock: <crops.Evidence /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      wide: true,
      label: "Pull request list",
      title: "See every pull request in the project",
      body: "Connect a GitHub repository and Convoy lists its open pull requests and drafts. Search covers closed and merged ones too, and filters narrow the list to yours.",
      mock: <crops.Browser />,
    },
    {
      kind: "stage",
      label: "Review and merge",
      title: "Review and merge without leaving Convoy",
      body: "Comment on diff lines, submit your review and merge, all as your own GitHub account. Merge status shows what still stands in the way.",
      mock: <crops.ReviewStage />,
      caption: { title: "Reviewed marks carry over", body: "Mark a file Reviewed in the Guide and it is marked in Diff too, until a push changes that file." },
      cells: [
        { title: "Work through a stack", body: "`Shift+K` and `Shift+J` open the pull request above or below, and merging one merges the open ones below it.", mock: <crops.StackMap /> },
      ],
    },
    {
      kind: "cells",
      label: "Fix",
      title: "Turn a red check into a fix",
      body: "Hand a failed check or a conflict to an agent without copying a single log line, and follow the fix beside the pull request.",
      cells: [
        { title: "Draft the fix in one click", body: "Fix on GitHub checks, the task's Checks or Conflicts drafts the agent's prompt, with the pull request attached.", mock: <crops.FixCards /> },
        { title: "Keep the pull request in view", body: "The fix runs beside the pull request. Any thread with a pull request attached opens it in its sidebar.", mock: <crops.ThreadSide /> },
      ],
    },
    {
      kind: "stage",
      label: "Pull request watch",
      title: "Let the agent babysit its pull request",
      body: "Tell the agent to babysit the PR, and it watches the pull request it opened. Failed checks, conflicts and review comments wake it until the pull request is ready.",
      mock: <crops.WatchStage />,
      caption: { title: "Nobody relays what CI said", body: "The watch posts the failing check and its link into the thread, and the agent starts a new run to fix it." },
      cells: [
        { title: "Review comments wake it too", body: "A reviewer's line comment reaches the agent the same way, and the fix lands without anyone passing it on.", mock: <crops.WatchComment /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Attach and watch from the shell",
      body: "An agent or a script attaches a pull request to a thread and watches it with `convoy threads`. The thread that writes a Guide submits it the same way, and agents without a shell do it over MCP.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Watch reports", items: ["Failed checks", "Passed checks", "Conflicts", "Comments", "Reviews"] },
    { label: "State actions", items: ["Close", "Reopen", "Convert to draft", "Ready for review", "Archive", "Unarchive", "Update branch"] },
    { label: "Merge methods", items: ["Create a merge commit", "Squash and merge", "Rebase and merge"] },
    { label: "List options", items: ["Repository", "Author", "Assignee", "Last updated", "Created on", "Compact layout"] },
  ],
  docs: { href: `${site.docsUrl}docs/deployment/github-integration`, label: "Set up the GitHub integration" },
  neighbours: ["checks-and-evidence", "agent-threads"],
};
