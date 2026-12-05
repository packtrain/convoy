import type { FeaturePageContent } from "@/components/feature-page";
import { crops } from "@/components/product-preview/artifact-review";
import { TaskArtifactsPreview } from "@/components/product-preview/task-artifacts";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/using#artifacts, task-artifacts.md and artifact-comments.md.
export const plansAndArtifacts: FeaturePageContent = {
  h1: "Keep artifacts on the task, where agents can find them",
  sections: [
    {
      kind: "tabs",
      label: "Artifacts",
      title: "Keep plans and reports on the task",
      body: "An artifact is a Markdown or HTML document saved on a task. You, your team and every agent on the task open the same copy.",
      tabs: [
        { title: "Markdown", body: "Edit it in place like a doc, and comment on any passage.", mock: <TaskArtifactsPreview compact /> },
        { title: "HTML", body: "Renders as a web page, so a report can bring its own charts and tables.", mock: <TaskArtifactsPreview initial="report" compact /> },
      ],
    },
    {
      kind: "cells",
      label: "Adding artifacts",
      title: "Add an artifact from the task or the terminal",
      body: "Drop a file on the task, start a blank document, or let the agent save its own.",
      cells: [
        { title: "Drop a file or start a blank one", body: "Drop any file to attach it to the task. A .md or .html file becomes an artifact, and the + in Resources opens a blank one.", mock: <crops.ResourcesDrop /> },
        { title: "Or let the agent save it", body: "An agent saves its plan or report with one `convoy` command, or over MCP.", mock: <crops.SaveCommand /> },
      ],
    },
    {
      kind: "stage",
      label: "Comments",
      title: "Comment on any passage",
      body: "Select text in a Markdown artifact and click Comment, as you would in a shared doc. The comment quotes the passage, and your team replies under it.",
      mock: <crops.CommentStage />,
    },
    {
      kind: "stage",
      label: "Agent threads",
      title: "Send your comments to an agent",
      body: "Send every open comment to one of the task's threads in a single message. The agent works through them, edits the plan and resolves each comment it addressed.",
      link: { href: "/features/agent-threads", label: "Agent threads" },
      mock: <crops.SendStage />,
      caption: { title: "Pick the thread that wrote the plan", body: "Or start a new thread on the task." },
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "Agents can do everything you can",
      body: "Convoy is CLI first. Every action on this page has a `convoy` command, so an agent creates artifacts, reads your comments, edits the passage and resolves the comment from its shell, or over MCP when it has no shell.",
      mock: <crops.CliCommands />,
    },
  ],
  details: [
    { label: "Documents", items: ["Markdown", "HTML", "Mermaid diagrams", "Table of contents", "Full page view", "Download"] },
    { label: "Comments", items: ["On a passage", "On the whole document", "Replies", "Resolve and reopen", "Hide resolved", "Document order or by time"] },
    { label: "Add from", items: ["A dropped .md or .html file", "A blank document", "CLI", "MCP"] },
    { label: "Move", items: ["Drag onto another task", "CLI and MCP"] },
  ],
  docs: { href: `${site.docsUrl}docs/using#comments-attachments-and-artifacts`, label: "Comments, attachments, and artifacts" },
  start: { href: `${site.docsUrl}docs/cli`, label: "Install and connect" },
  neighbours: ["tasks-and-lists", "agent-threads"],
};
