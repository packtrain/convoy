import { v, type Infer } from "convex/values";
import type { Doc } from "../../_generated/dataModel";
import {
  statusValidator,
  taskTableColumnValidator,
  projectViewModeValidator,
  boardGroupByValidator,
  listGroupByValidator,
  boardRowGroupByValidator,
  projectRoleValidator,
} from "../../lib/contracts/validators";
import { defaultListValidator, pinnedSystemTaskListValidator, type SystemTaskList } from "@/lib/task-lists/system-lists";

export const projectValidator = v.object({
  _id: v.id("projects"),
  _creationTime: v.number(),
  organizationId: v.id("organizations"),
  name: v.string(),
  alias: v.string(),
  description: v.optional(v.string()),
  color: v.optional(v.string()),
  disabledStatuses: v.optional(v.array(statusValidator)),
  hiddenTaskTableColumns: v.optional(v.array(taskTableColumnValidator)),
  defaultViewMode: v.optional(projectViewModeValidator),
  defaultBoardGroupBy: v.optional(boardGroupByValidator),
  defaultListGroupBy: v.optional(listGroupByValidator),
  defaultBoardRowGroupBy: v.optional(boardRowGroupByValidator),
  showArtifactsCount: v.optional(v.boolean()),
  publishPullRequestChecks: v.optional(v.boolean()),
  showIssues: v.optional(v.boolean()),
  defaultListId: v.optional(defaultListValidator),
  defaultViewListId: v.optional(defaultListValidator),
  pinnedSystemLists: v.optional(v.array(pinnedSystemTaskListValidator)),
  lastOpenedAt: v.optional(v.number()),
  automations: v.optional(v.object({ runsPerHour: v.number() })),
  serviceEnvironmentId: v.optional(v.id("environments")),
  serviceSpaceRequestedAt: v.optional(v.number()),
  autoArchiveDays: v.optional(v.number()),
  isArchived: v.boolean(),
  createdBy: v.id("users"),
  createdAt: v.number(),
  updatedAt: v.number(),
  isDeleted: v.boolean(),
  deletedAt: v.optional(v.number()),
  deletedBy: v.optional(v.id("users")),
});

export type Project = Infer<typeof projectValidator>;

export const projectWithRoleValidator = v.object({
  ...projectValidator.fields,
  myRole: v.union(projectRoleValidator, v.null()),
  /** Ref of the List the project opens on, so the page can ask for its tasks without loading the Lists first. */
  defaultViewListRef: v.optional(v.string()),
});

export type ProjectWithRole = Infer<typeof projectWithRoleValidator>;

/**
 * Sidebar/nav rows: the project doc, the caller's role in it, and its default
 * view list's own default-view override (OS-1566). Entry links that omit the `list`
 * param land on that List, so they must resolve its override before falling
 * back to the project default. Absent when that List inherits.
 * `defaultViewList` names it where the sidebar shows it unpinned.
 */
export const projectNavRowValidator = v.object({
  hasActiveRepository: v.boolean(),
  ...projectValidator.fields,
  myRole: projectRoleValidator,
  defaultViewList: v.optional(
    v.object({ type: v.union(v.literal("list"), v.literal("system")), ref: v.string(), name: v.string(), color: v.optional(v.string()) })
  ),
  defaultListView: v.optional(
    v.object({
      defaultViewMode: projectViewModeValidator,
      defaultBoardGroupBy: v.optional(boardGroupByValidator),
      defaultListGroupBy: v.optional(listGroupByValidator),
      defaultBoardRowGroupBy: v.optional(boardRowGroupByValidator),
    })
  ),
});

export type ProjectNavRow = Infer<typeof projectNavRowValidator>;

/** The default view list's own view for `defaultListView`; undefined when it inherits the project's. */
export function toDefaultListView(list: Doc<"taskLists"> | SystemTaskList | null): ProjectNavRow["defaultListView"] {
  if (!list || "key" in list || !list.defaultViewMode) return undefined;
  return {
    defaultViewMode: list.defaultViewMode,
    defaultBoardGroupBy: list.defaultBoardGroupBy,
    defaultListGroupBy: list.defaultListGroupBy,
    defaultBoardRowGroupBy: list.defaultBoardRowGroupBy,
  };
}

/**
 * Management metadata for the org-settings Projects surfaces (OS-1534).
 * Metadata only — listing a project there is a management handle, not an
 * access grant. Spec: docs/specs/permissions-system.md
 */
export const orgManagedProjectValidator = v.object({
  _id: v.id("projects"),
  name: v.string(),
  alias: v.string(),
  color: v.optional(v.string()),
  description: v.optional(v.string()),
  isArchived: v.boolean(),
  createdAt: v.number(),
  creator: v.union(
    v.object({
      _id: v.id("users"),
      name: v.string(),
      email: v.string(),
      avatarUrl: v.optional(v.string()),
    }),
    v.null()
  ),
});

export type OrgManagedProject = Infer<typeof orgManagedProjectValidator>;

/** Left-join projection for `orgManagedProjectValidator`: creator may be gone. */
export function toOrgManagedProject(
  project: Doc<"projects">,
  creator: Doc<"users"> | null
): OrgManagedProject {
  return {
    _id: project._id,
    name: project.name,
    alias: project.alias,
    color: project.color,
    description: project.description,
    isArchived: project.isArchived,
    createdAt: project.createdAt,
    creator: creator
      ? {
          _id: creator._id,
          name: creator.name,
          email: creator.email,
          avatarUrl: creator.avatarUrl,
        }
      : null,
  };
}
