import type { FunctionReference, FunctionReturnType } from "convex/server";
import { Bot, Circle, User, Workflow, Zap, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { TRIGGER_CATALOG } from "@/convex/lib/contracts/automations";
import type { ResourceMentionKind } from "@/lib/threads/mention-links";

interface ResourceRow {
  _id: string;
  name: string;
  createdAt?: number;
}

/** What a kind adds to a row's name. */
interface ResourceDetails {
  hint?: string;
  color?: string;
  avatarUrl?: string;
  paused?: boolean;
}

interface ResourceKind {
  name: string;
  plural: string;
  icon: LucideIcon;
  /** The pill's color: one per kind, so a mention says what it is. */
  pillClass: string;
  /** Kept subscribed for the current project, so its result should change only on an edit. A function, so showing a pill loads no `api`. */
  query: () => FunctionReference<"query", "public", { projectId: Id<"projects"> }, ResourceRow[]>;
  details: (row: ResourceRow) => ResourceDetails;
  /** The query's order is one people chose; other kinds sort by name. */
  keepsOrder?: true;
}

/** Types `details` by the query's own rows. */
function resourceKind<TQuery extends ReturnType<ResourceKind["query"]>>(kind: Omit<ResourceKind, "query" | "details"> & { query: () => TQuery; details: (row: FunctionReturnType<TQuery>[number]) => ResourceDetails }): ResourceKind {
  return kind as unknown as ResourceKind;
}

/** Everything the composer needs to know about a kind: its pill, its rows and its list. */
export const RESOURCE_KINDS: Record<ResourceMentionKind, ResourceKind> = {
  agent: resourceKind({
    name: "Agent",
    plural: "Agents",
    icon: Bot,
    pillClass: "text-teal-700 dark:text-teal-400",
    query: () => api.agents.projectAgents.listByProject,
    details: (row) => ({ hint: row.description, color: row.appearance.color }),
  }),
  person: resourceKind({
    name: "Person",
    plural: "People",
    icon: User,
    pillClass: "text-info",
    query: () => api.projects.members.listAssignable,
    details: (row) => ({ hint: row.email, avatarUrl: row.avatarUrl }),
  }),
  workflow: resourceKind({
    name: "Workflow",
    plural: "Workflows",
    icon: Workflow,
    pillClass: "text-pink-700 dark:text-pink-400",
    query: () => api.workflows.core.listByProject,
    details: (row) => ({ hint: row.description, color: row.color }),
  }),
  automation: resourceKind({
    name: "Automation",
    plural: "Automations",
    icon: Zap,
    pillClass: "text-yellow-700 dark:text-yellow-400",
    query: () => api.automations.core.listNames,
    details: (row) => ({ hint: TRIGGER_CATALOG[row.triggerKind].label, paused: row.paused }),
  }),
  list: resourceKind({
    name: "List",
    plural: "Lists",
    // A List is a circle everywhere; its rows and pills draw it with TaskListIcon.
    icon: Circle,
    pillClass: "text-foreground",
    query: () => api.tasks.lists.listNames,
    details: (row) => ("color" in row ? { color: row.color } : {}),
    keepsOrder: true,
  }),
};
