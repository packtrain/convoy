import type { FeaturePageContent } from "@/components/feature-page";
import { crops, ProjectOrganizationPreview } from "@/components/product-preview/project-organization";
import { TaskAssignmentPreview } from "@/components/product-preview/task-assignment";
import { site } from "@/lib/copy";

// Copy is checked against apps/web, apps/cli, docs/using and the task-* specs; mocks name their apps/web sources.
const sections = [
  { name: "Retries", color: "#f59e0b", ids: ["NS-139", "NS-142", "NS-134", "NS-131", "NS-119"] },
  { name: "Dashboard", color: "#3b82f6", ids: ["NS-136", "NS-135", "NS-127"] },
];

export const tasksAndLists: FeaturePageContent = {
  h1: "Plan the work. Hand it to an agent.",
  hero: <crops.DelegatedRows />,
  sections: [
    {
      kind: "stage",
      label: "Agents",
      title: "Keep agent work organized",
      body: "Everything an agent needs is already on the task. Its threads stay there too, so you can open any task and see every run on it.",
      link: { href: "/features/agent-threads", label: "Agent threads" },
      mock: <crops.DelegationComposer />,
      cells: [
        { title: "See which tasks need you", body: "Every task shows whether its agent is working or waiting on you, so you don't have to check each thread.", mock: <crops.RunsPopover /> },
        { title: "Always know who did what", body: "An agent's comment is signed with its name and the person it works for.", mock: <crops.AgentUpdate /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Ownership",
      title: "Agents do the work, people own it",
      body: "Your team still tracks work by person. Each task shows the agent doing it and the teammate responsible for it.",
      mock: <TaskAssignmentPreview />,
    },
    {
      kind: "stage",
      label: "Lists",
      title: "Keep new requests out of the plan",
      body: "New requests land in Inbox and work that can wait goes to Backlog, so a milestone's List holds only the work that ships with it.",
      mock: <crops.ListsSidebar />,
      cells: [
        { title: "Park work for later", body: "A task you move to Backlog keeps its status, so it comes back where you left it.", mock: <crops.MoveToBacklogMenu /> },
      ],
    },
    {
      kind: "stage",
      label: "Sections",
      title: "Plan a milestone by area",
      body: "Split a milestone into sections such as Retries or Dashboard, so your team plans each part on its own and sees what's left.",
      mock: <ProjectOrganizationPreview sections={sections} compact />,
      caption: { title: "A subtask with its own agent", body: "Planner has the parent task, and Reviewer is checking one of its subtasks." },
    },
    {
      kind: "tabs",
      label: "Views",
      title: "See who's working on what",
      body: "See who has too much, agent or teammate, before you hand out more.",
      tabs: [
        { title: "Board by assignee", body: "Agents and teammates side by side, one column each.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="assignee" startAt="Implementer" /> },
        { title: "Board by owner", body: "Everything a teammate is responsible for, including tasks an agent is working on.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="owner" startAt="Alex Morgan" /> },
      ],
    },
    {
      kind: "split",
      side: "right",
      label: "CLI and MCP",
      title: "One tracker for you and your agents",
      body: "Agents keep the tracker up to date themselves. They file tasks, post updates and attach plans with the same `convoy` commands you use, or over MCP when they have no shell.",
      mock: <crops.Terminal />,
    },
    {
      kind: "cells",
      label: "Keyboard",
      title: "Plan at typing speed",
      body: "The fields you change most have one-key shortcuts, so you can triage a whole List without the mouse. Press `?` to see them all.",
      cells: [
        { title: "Outline a plan like a bulleted list", body: "`Tab` turns a row into a subtask and `Shift+Tab` pulls it back out.", mock: <crops.EditingSubtask /> },
        { title: "Jump to any task by its ref", body: "When an agent or teammate mentions NS‑142, `Ctrl/⌘+K` takes you straight there.", mock: <crops.FindTask /> },
      ],
    },
  ],
  details: [
    { label: "Lists", items: ["Inbox for new work", "Backlog for later", "A List per milestone", "Colored sections"] },
    { label: "Statuses", items: ["To Do", "Triage", "Planning", "Plan Review", "In Progress", "In Review", "Blocked", "Done", "Canceled"] },
    { label: "Task fields", items: ["Assignee (owner and agent)", "Priority", "Type", "Label", "Tags", "Due date"] },
    { label: "On the task", items: ["Description", "Subtasks", "Comments", "Attachments", "Artifacts", "Checks", "Threads", "Commit, branch and pull request links"] },
    { label: "Group by", items: ["Status", "Assignee", "Owner", "Priority", "Type", "Label", "Section"] },
    { label: "Filter by", items: ["Status (Active, Done, Canceled)", "My tasks", "Agent or teammate", "No assignee"] },
    { label: "Bulk edit", items: ["Status", "List", "Priority", "Assignee", "Label", "Due date", "Archive", "Delete"] },
    { label: "Shortcuts", items: ["`P` Priority", "`A` Assignee", "`L` Label", "`D` Due date", "`I` Assign to me", "`?` All shortcuts"] },
  ],
  docs: { href: `${site.docsUrl}docs/using`, label: "Working with projects and tasks" },
  start: { href: `${site.docsUrl}docs/cli`, label: "Install and connect" },
  neighbours: ["plans-and-artifacts", "agent-threads"],
};
