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
      title: "Hand a task to a project agent",
      body: "A project agent, such as Implementer or Reviewer, is a name with instructions you reuse. Pick one in a task's Assignee menu to delegate the task. The work happens in a thread, a session of Claude Code, Codex or another runtime on a machine you connect.",
      link: { href: "/features/agent-threads", label: "Agent threads" },
      mock: <crops.DelegationComposer />,
      caption: { title: "The composer opens with the task attached", body: "Tick Enable automation in an agent's settings, and picking that agent opens the composer with the task, the agent and a first message filled in. Switch Ask each time to Auto-start next time before you send, and later hand-offs skip the composer." },
      cells: [
        { title: "Read the thread from the row", body: "The Runs column shows a task's latest threads as runtime icons: a spinner while one works, an amber dot when it waits on you. Click it to read your latest thread or to start one.", mock: <crops.RunsPopover /> },
        { title: "Agents report back on the task", body: "Agents can comment on a task and link their pull request to it with the `convoy` CLI or the MCP tools. Comments name the agent and the person it acted for.", mock: <crops.AgentUpdate /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Ownership",
      title: "Keep the owner when you delegate",
      body: "Delegating leaves the owner in place, and a task with no owner becomes yours. The Assignee field shows the agent in front and the owner behind.",
      mock: <TaskAssignmentPreview />,
    },
    {
      kind: "stage",
      label: "Lists",
      title: "Plan each release in a List",
      body: "A project starts with an Inbox and a Backlog, and you add a List for each release. A top-level task created without a List, from the CLI for example, goes to the default List, Inbox at first.",
      mock: <ProjectOrganizationPreview sections={sections} compact />,
      caption: { title: "Subtasks with their own assignee", body: "Give a subtask its own assignee, so Reviewer checks one part while Planner holds the parent. Subtasks move with their parent when it changes List." },
      cells: [
        { title: "Backlog is a List, not a status", body: "Move a task to the Backlog without changing its status. An In Review task stays In Review.", mock: <crops.MoveToBacklogMenu /> },
        { title: "Split a List into sections", body: "Group a List by Section and type a name into Add section at its end. Give each section a color and drag it into place.", mock: <crops.AddSection /> },
      ],
    },
    {
      kind: "tabs",
      label: "Views",
      title: "Hand tasks out on the Board",
      body: "The Board shows top-level tasks, with subtask progress on the parent card. Add rows to cross two fields, such as columns by Assignee and rows by Status. Each List can open in its own default view.",
      tabs: [
        { title: "Board by assignee", body: "A column for each project agent, then each teammate. Drag a card onto an agent's column to hand the task over.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="assignee" startAt="Implementer" /> },
        { title: "Board by owner", body: "A column for each teammate, holding the tasks they answer for, even ones an agent is doing. Drag a card to change its owner. The agent stays.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="owner" startAt="Alex Morgan" /> },
      ],
    },
    {
      kind: "cells",
      label: "Keyboard",
      title: "Set fields and nest tasks from the keyboard",
      body: "On a selected task, `P`, `A`, `L` and `D` open the priority, assignee, label and due date pickers, and `I` assigns it to you. `?` lists every shortcut.",
      cells: [
        { title: "Nest as you type", body: "`Enter` in a title adds a row below it. `Tab` nests that row under the previous task at its level, and `Shift+Tab` brings it back out.", mock: <crops.EditingSubtask /> },
        { title: "Find or fetch a task by its ref", body: "Every task gets a ref such as NS‑142. `Ctrl/⌘+K` finds it in the app, and `convoy tasks get NS-142` reads it in a terminal.", mock: <crops.FindTask /> },
      ],
    },
  ],
  details: [
    { label: "Statuses", items: ["To Do", "Triage", "Planning", "Plan Review", "In Progress", "In Review", "Blocked", "Done", "Canceled", "A project can turn off all but To Do and Done"] },
    { label: "Task fields", items: ["Assignee (owner and agent)", "Priority", "Type", "Label (one per task)", "Tags (several per task)", "Due date"] },
    { label: "On the task", items: ["Description", "Subtasks", "Comments", "Attachments", "Artifacts, such as a plan", "Checks, with results and evidence", "Threads", "Commit, branch and pull request links"] },
    { label: "Group by", items: ["Status", "Assignee", "Owner", "Priority", "Type", "Label", "Section"] },
    { label: "Filter by", items: ["Active, Done or Canceled", "My tasks, delegated ones included", "An agent or teammate", "No assignee"] },
    { label: "Bulk edit", items: ["Status", "List", "Priority", "Assignee", "Label", "Due date", "Archive or delete, with Undo"] },
    { label: "CLI and MCP", items: ["`convoy tasks create` and `update`", "`convoy tasks comments add`", "`convoy tasks links upsert`", "`convoy tasks move-to-list`", "The same actions as MCP tools"] },
  ],
  docs: { href: `${site.docsUrl}docs/using`, label: "Working with projects and tasks" },
  start: { href: `${site.docsUrl}docs/cli`, label: "Install and connect" },
  neighbours: ["plans-and-artifacts", "agent-threads"],
};
