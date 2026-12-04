import type { FeaturePageContent } from "@/components/feature-page";
import { BulkSelection, EditingSubtask, FindTaskPreview, MoveToBacklogMenu, ProjectOrganizationPreview, TaskFieldsRows } from "@/components/product-preview/project-organization";
import { TaskAssignmentPreview } from "@/components/product-preview/task-assignment";
import { site } from "@/lib/copy";

// Copy is checked against docs/using and the task-* specs; mocks name their apps/web sources.
const sections = [
  { name: "Retries", color: "#f59e0b", ids: ["NS-139", "NS-142", "NS-134", "NS-131", "NS-119"] },
  { name: "Delivery list", color: "#3b82f6", ids: ["NS-136", "NS-135", "NS-127"] },
];

export const tasksAndLists: FeaturePageContent = {
  h1: "Plan the work. Hand it to an agent.",
  sections: [
    {
      kind: "stage",
      label: "Lists",
      title: "Keep each stream of work in its own List",
      body: "Give each release or milestone a List, and park deferred work in the Backlog. Sections split a List into named parts.",
      mock: <ProjectOrganizationPreview sections={sections} />,
      caption: { title: "Subtasks with their own refs", body: "Each subtask has a ref, a status and an assignee, and moves with its parent when the parent changes List." },
      cells: [
        { title: "Backlog is a List, not a status", body: "Move to backlog parks a task there. Moving it in or out leaves its status alone.", mock: <MoveToBacklogMenu /> },
        { title: "Priorities, types and labels", body: "Give each task a priority, a type and a label, then group the Table or the Board by any of them.", mock: <TaskFieldsRows /> },
      ],
    },
    {
      kind: "tabs",
      label: "Views",
      title: "See the same tasks as a Table or a Board",
      body: "Edit and rank rows in the Table, and see top-level tasks in columns on the Board. Switching views never changes a task.",
      tabs: [
        { title: "Table", body: "Rows in the order you rank them, with subtasks under their parent.", mock: <ProjectOrganizationPreview /> },
        { title: "Board by status", body: "A column for each status. Drag a card to change its status.", mock: <ProjectOrganizationPreview initialMode="board" /> },
        { title: "Board by assignee", body: "A column for each teammate and project agent, after No assignee.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="assignee" /> },
        { title: "Board by priority", body: "Columns from Critical to None, so the most urgent work sits on the left.", mock: <ProjectOrganizationPreview initialMode="board" groupBy="priority" /> },
      ],
    },
    {
      kind: "stage",
      label: "Keyboard",
      title: "Edit the List from the keyboard",
      body: "Press `C` to add a task at the top of the List. `Space` marks the selected task done, and `Ctrl/⌘+↑` and `Ctrl/⌘+↓` move it up and down.",
      mock: <FindTaskPreview />,
      caption: { title: "Open any task by its ref", body: "`Ctrl/⌘+K` opens Find task. Type a ref such as NS‑142 or a few words of the title." },
      cells: [
        { title: "Type, then nest", body: "`Enter` in a title adds a row below it, and `Tab` makes that row a subtask of the one above.", mock: <EditingSubtask /> },
        { title: "Bulk edits with undo", body: "Select rows with `Shift+↑` and `Shift+↓`, then set their status, priority or assignee at once. Archive and delete offer Undo.", mock: <BulkSelection /> },
      ],
    },
    {
      kind: "split",
      side: "left",
      label: "Agents",
      title: "Hand a task to a project agent",
      body: "Assign a task to a project agent and start a thread with the task attached. The Runs column shows each thread as Working, Waiting, Done or Failed.",
      link: { href: "/features/agent-threads", label: "Agent threads" },
      mock: <TaskAssignmentPreview />,
    },
  ],
  details: [
    { label: "Views", items: ["Table", "Board"] },
    { label: "Group by", items: ["Status", "Assignee", "Owner", "Priority", "Type", "Label", "Section"] },
    { label: "Table columns", items: ["Task", "Status", "Runs", "Priority", "Assignee", "Label", "Due date", "Tags"] },
    { label: "From the terminal", items: ["`convoy tasks`", "`convoy lists`", "MCP tools for tasks and Lists"] },
  ],
  docs: { href: `${site.docsUrl}docs/using`, label: "Working with projects and tasks" },
  neighbours: ["plans-and-artifacts", "agent-threads"],
};
