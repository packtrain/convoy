import type { Id } from "@/convex/_generated/dataModel";
import { createDefaultTask } from "@/lib/tasks/defaults";
import { Status } from "@/lib/tasks/status";
import { resolveTaskTypeSummary } from "@/lib/tasks/task-types";
import type { Priority, Task } from "@/lib/tasks/types";
import type { ThreadDisplayStatus } from "@/lib/threads/types";

export const projects = { OS: "Convoy", DOC: "Documentation" };
export type Project = keyof typeof projects;
export const people = { Avery: "Avery Lee", Ravi: "Ravi Patel", Mei: "Mei Chen", Andre: "Andre Ellis" };
export type Person = keyof typeof people;
export type Agent = "Codex" | "Claude Code";
export const labels = {
  Mobile: "var(--chart-4)",
  Platform: "var(--chart-1)",
  Design: "var(--chart-5)",
  Docs: "var(--chart-2)",
};
export type List = keyof typeof labels;
export const projectLists: Record<Project, List[]> = { OS: ["Mobile", "Platform", "Design"], DOC: ["Docs"] };
export type ListSelection = List | "All";

export function assignment(owner: Person) {
  return { type: "user" as const, userId: owner as Id<"users">, name: people[owner], avatarUrl: null };
}

export function sampleTask(
  project: Project,
  number: number,
  name: string,
  list: List,
  owner: Person = "Avery",
  status: Status = Status.TODO,
  priority: Priority = "Medium",
  type = "task",
  description = "",
  progress?: number,
  details?: { label: string; tags: string[]; createdAt: number }
) {
  const id = project + "-" + number;
  const task: Task = {
    _id: id as Id<"tasks">,
    clientId: id,
    ...createDefaultTask({
      refNumber: number,
      refId: id,
      name,
      description,
      createdByName: people[owner],
      tags: details?.tags ?? [],
      createdAt: details?.createdAt,
      status,
      priority,
      taskType: resolveTaskTypeSummary(type),
      assignee: assignment(owner),
    }),
  };
  return {
    project,
    id,
    task,
    owner,
    list,
    progress,
    label: details?.label ?? "No label",
    repeat: "Does not repeat",
    comments: [] as string[],
  };
}
export type SampleTask = ReturnType<typeof sampleTask>;

export const tasks = [
  sampleTask(
    "OS",
    3421,
    "Keep filters when switching views",
    "Mobile",
    "Avery",
    Status.IN_PROGRESS,
    "High",
    "feature",
    "Keep the selected assignee and status when someone switches between list and board. Clearing filters should reset both views.",
    3,
    { label: "Usability", tags: ["filters", "board"], createdAt: Date.now() - 3 * 86_400_000 }
  ),
  sampleTask(
    "OS",
    3417,
    "Fix duplicate push notifications",
    "Platform",
    "Ravi",
    Status.IN_PROGRESS,
    "High",
    "bug",
    "Opening the same project in two tabs sends two notifications for each mention. Send one per device."
  ),
  sampleTask(
    "OS",
    3412,
    "Refine the thread composer",
    "Design",
    "Mei",
    Status.IN_REVIEW,
    "Medium",
    "task",
    "Keep the send button within reach as the message grows. Check the spacing with the keyboard open."
  ),
  sampleTask(
    "OS",
    3409,
    "Restore scroll position on back",
    "Mobile",
    "Avery",
    Status.IN_REVIEW,
    "Medium",
    "bug",
    "Return to the same card after closing a task, even in a long list."
  ),
  sampleTask(
    "OS",
    3424,
    "Add a shortcut for pinned lists",
    "Mobile",
    "Andre",
    Status.TODO,
    "Low",
    "feature",
    "Let people jump to a pinned list from the project menu."
  ),
  sampleTask(
    "OS",
    3416,
    "Update project icons",
    "Design",
    "Avery",
    Status.TODO,
    "Low",
    "task",
    "Check contrast for the new project colors in both themes."
  ),
  sampleTask(
    "OS",
    3398,
    "Speed up task search",
    "Platform",
    "Andre",
    Status.DONE,
    "High",
    "task",
    "Index task titles and references to speed up large projects."
  ),
  sampleTask(
    "DOC",
    121,
    "Write the quickstart",
    "Docs",
    "Avery",
    Status.IN_PROGRESS,
    "High",
    "task",
    "Walk through the first task and agent conversation."
  ),
  sampleTask(
    "DOC",
    119,
    "Check install steps on Linux",
    "Docs",
    "Ravi",
    Status.TODO,
    "Medium",
    "task",
    "Try the instructions on a clean Linux machine."
  ),
];

export interface Conversation {
  project: Project;
  id: string;
  task?: string;
  agent: Agent;
  title: string;
  prompt: string;
  response: string;
  isPinned?: boolean;
  isDone?: boolean;
  status: ThreadDisplayStatus;
  time: string;
  replies: string[];
}

export const threads: Conversation[] = [
  {
    project: "OS",
    id: "filters",
    isPinned: true,
    task: "OS-3421",
    title: "Preserve task filters",
    agent: "Codex",
    prompt: "Keep my filters when I switch between list and board. Add a regression test too.",
    response:
      "Both views now share the same filters. I checked that switching views keeps the assignee and status, and that Clear resets both.",
    status: "waiting_input",
    time: "2m",
    replies: [],
  },
  {
    project: "OS",
    id: "push",
    task: "OS-3417",
    title: "Duplicate notifications",
    agent: "Claude Code",
    prompt: "Find out why I get the same notification twice.",
    response: "I reproduced it with two tabs open. I'm checking where we register each listener.",
    status: "streaming",
    time: "12m",
    replies: [],
  },
  {
    project: "OS",
    id: "composer",
    task: "OS-3412",
    title: "Composer review",
    agent: "Codex",
    prompt: "Review the new composer on a phone.",
    response: "The send button stays visible at 320 px. The attachment row scrolls when it fills up.",
    status: "completed",
    time: "36m",
    replies: [],
  },
  {
    project: "OS",
    id: "scroll",
    task: "OS-3409",
    title: "Restore scroll position",
    agent: "Claude Code",
    prompt: "Check what happens when I close a task near the bottom of a long list.",
    response: "The list jumps back to the first task. I'm checking whether the list remounts when the drawer closes.",
    status: "streaming",
    time: "1h",
    replies: [],
  },
  {
    project: "OS",
    id: "search",
    isDone: true,
    task: "OS-3398",
    title: "Search performance",
    agent: "Claude Code",
    prompt: "Measure task search with 10,000 tasks.",
    response: "Search now takes 85 ms on average, down from 420 ms. All 18 checks passed.",
    status: "completed",
    time: "1d",
    replies: [],
  },
  {
    project: "DOC",
    id: "guide",
    task: "DOC-121",
    title: "Quickstart outline",
    agent: "Codex",
    prompt: "Draft an outline for the quickstart.",
    response: "Start with a sample project, add a task, then open its first thread.",
    status: "completed",
    time: "5m",
    replies: [],
  },
];

export type Detail = { kind: "Task" | "Thread"; id: string };
export interface Update extends Detail {
  project: Project;
  author: Person | Agent;
  action: string;
  message: string;
  time: string;
  unread: boolean;
}

export const updates: Update[] = [
  {
    project: "OS",
    kind: "Thread",
    id: "filters",
    author: "Codex",
    action: "needs your input",
    message: "Should I open a pull request?",
    time: "2m",
    unread: true,
  },
  {
    project: "OS",
    kind: "Task",
    id: "OS-3412",
    author: "Mei",
    action: "mentioned you",
    message: "Can you check the new spacing on iOS?",
    time: "8m",
    unread: true,
  },
  {
    project: "OS",
    kind: "Task",
    id: "OS-3409",
    author: "Ravi",
    action: "assigned you a task",
    message: "Ready for a final pass on mobile.",
    time: "24m",
    unread: true,
  },
  {
    project: "OS",
    kind: "Thread",
    id: "composer",
    author: "Codex",
    action: "finished a review",
    message: "The send button stays visible at 320 px.",
    time: "36m",
    unread: false,
  },
  {
    project: "OS",
    kind: "Task",
    id: "OS-3416",
    author: "Andre",
    action: "commented",
    message: "The dark icons are ready to try.",
    time: "2h",
    unread: false,
  },
  {
    project: "OS",
    kind: "Thread",
    id: "search",
    author: "Claude Code",
    action: "finished a task",
    message: "Search now takes 85 ms on average.",
    time: "1d",
    unread: false,
  },
  {
    project: "DOC",
    kind: "Thread",
    id: "guide",
    author: "Codex",
    action: "finished a draft",
    message: "The outline is ready to review.",
    time: "5m",
    unread: true,
  },
];
