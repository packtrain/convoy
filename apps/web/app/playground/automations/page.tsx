"use client";

import { useState, type ReactNode } from "react";
import {
  AlignLeft,
  ArrowLeft,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  CircleCheck,
  CircleDot,
  CircleSlash,
  CircleX,
  GitBranch,
  Github,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  List,
  LogIn,
  LogOut,
  MessageSquarePlus,
  MoreHorizontal,
  Plus,
  Settings,
  Shapes,
  SquarePlus,
  Tag,
  Tags,
  TriangleAlert,
  Type,
  User,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { TaskListIdentity } from "@/components/blocks/project/task-lists/task-list-identity";
import { TaskListPicker } from "@/components/blocks/project/task-lists/task-list-management";
import { matchesTaskListMenuQuery } from "@/components/blocks/project/task-lists/task-list-menu-model";
import type { TaskListItem } from "@/components/blocks/project/task-lists/task-list-types";
import type { TaskListResultsController } from "@/components/blocks/project/task-lists/use-task-list-results";
import { SettingsCatalogListFrame } from "@/components/blocks/settings-catalog/settings-catalog-list-frame";
import { TaskLabelChip } from "@/components/blocks/tasks/task-label-picker";
import { TaskType, TaskTypeSelector } from "@/components/blocks/tasks/task-ref-with-type";
import { StatusBadge } from "@/components/blocks/tasks/task-table/badges";
import { ThreadAgentSelector, type ThreadAgentSelectorAgent } from "@/components/blocks/thread/thread-agent-selector";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import { WorkingDirectorySelector, type WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import { EmptyState } from "@/components/custom/empty-state";
import { SearchablePicker, SearchablePickerItem } from "@/components/custom/searchable-picker";
import {
  SettingsActions,
  SettingsFormGrid,
  SettingsPageContainer,
  SettingsPageHeader,
  SettingsTwoColumnSection,
} from "@/components/custom/settings-layout";
import { TooltipExt } from "@/components/custom/tooltip-ext";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { Id } from "@/convex/_generated/dataModel";
import { AppLink, routeTarget } from "@/lib/navigation";
import { BACKLOG_SYSTEM_LIST } from "@/lib/task-lists/system-lists";
import { STATUS_OPTIONS } from "@/lib/tasks/constants";
import { BUILT_IN_TASK_TYPES } from "@/lib/tasks/task-types";
import { useComposerRuntimeOverrides, type ComposerRuntimeOverrides } from "@/lib/threads/hooks/use-composer-runtime-overrides";
import { cn } from "@/lib/utils";
import { AGENTS, CLI_PROFILES, LIST_KEYS, LISTS, ME, PATHS, WORKSPACE_LABEL, WORKSPACES, type ListKey, type Workspace } from "../recurring-tasks/fixtures";

// Mockup of docs/specs/automations.md#ui. Fixtures and local state only.

type About = "pull request" | "issue" | "task" | "commit";
type Option = { value: string; label: string; render?: ReactNode };

const iconOption = (Icon: LucideIcon) => (value: string): Option => ({
  value,
  label: value,
  render: (
    <span className="flex min-w-0 items-center gap-1.5">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="truncate">{value}</span>
    </span>
  ),
});
const REPOSITORIES = ["contoso/convoy", "contoso/convoy-infra", "contoso/docs"].map(iconOption(Github));
const BRANCHES = ["main", "release", "develop"].map(iconOption(GitBranch));
const AUTHORS = ["alice", "bob", "carol", "dependabot[bot]"].map((login): Option => ({
  value: login,
  label: login,
  render: (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-muted text-[9px] font-medium uppercase">{login[0]}</span>
      <span className="truncate">{login}</span>
    </span>
  ),
}));
const GITHUB_LABELS = [
  { name: "bug", color: "d73a4a" },
  { name: "needs-review", color: "fbca04" },
  { name: "enhancement", color: "a2eeef" },
  { name: "question", color: "d876e3" },
  { name: "good first issue", color: "7057ff" },
].map(({ name, color }): Option => ({
  value: name,
  label: name,
  render: (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: `#${color}` }} />
      <span className="truncate">{name}</span>
    </span>
  ),
}));
const STATUSES = STATUS_OPTIONS.map((status): Option => ({ value: status, label: status, render: <StatusBadge status={status} /> }));
const TASK_TYPES = BUILT_IN_TASK_TYPES.map((type): Option => ({ value: type.key, label: type.name, render: <TaskType taskType={type} /> }));
const TASK_LABELS = [
  { name: "Ready", color: "#22c55e" },
  { name: "Blocked", color: "#ef4444" },
  { name: "Needs design", color: "#a855f7" },
].map((label): Option => ({ value: label.name, label: label.name, render: <TaskLabelChip label={label} /> }));
const LIST_OPTIONS = LIST_KEYS.map((key): Option => ({ value: key, label: LISTS[key].name, render: <TaskListIdentity list={LISTS[key]} size="compact" className="text-sm" /> }));

/** `pick`: any of several values. `one`: a single value. `labels`: several, with Any of or All of. `text`: contains. */
type Field = { key: string; label: string; icon: LucideIcon } & ({ kind: "pick" | "one" | "labels"; options: Option[] } | { kind: "text"; placeholder: string });
const pick = (key: string, label: string, icon: LucideIcon, options: Option[]): Field => ({ key, label, icon, kind: "pick", options });
const TEXT_FIELDS: Field[] = [
  { key: "title", label: "Title", icon: Type, kind: "text", placeholder: "login" },
  { key: "description", label: "Description", icon: AlignLeft, kind: "text", placeholder: "regression" },
];
const REPOSITORY = pick("repository", "Repository", Github, REPOSITORIES);
const LABELS: Field = { key: "labels", label: "Labels", icon: Tags, kind: "labels", options: GITHUB_LABELS };
const AUTHOR = pick("author", "Author", User, AUTHORS);
const PR_FIELDS = [REPOSITORY, pick("targetBranch", "Target branch", GitBranch, BRANCHES), LABELS, AUTHOR, ...TEXT_FIELDS];
const ISSUE_FIELDS = [REPOSITORY, LABELS, AUTHOR, ...TEXT_FIELDS];
const TASK_FIELDS = [pick("list", "List", List, LIST_OPTIONS), pick("taskType", "Task type", Shapes, TASK_TYPES), pick("label", "Label", Tag, TASK_LABELS), ...TEXT_FIELDS];

const TRIGGERS = {
  "pr-opened": { label: "Pull request opened", group: "Pull requests", about: "pull request", icon: GitPullRequest, when: "a pull request opens", fields: PR_FIELDS },
  "pr-merged": { label: "Pull request merged", group: "Pull requests", about: "pull request", icon: GitMerge, when: "a pull request is merged", fields: PR_FIELDS },
  "pr-closed": { label: "Pull request closed", group: "Pull requests", about: "pull request", icon: GitPullRequestClosed, when: "a pull request is closed", fields: PR_FIELDS },
  "issue-opened": { label: "Issue opened", group: "Issues", about: "issue", icon: CircleDot, when: "an issue opens", fields: ISSUE_FIELDS },
  "issue-closed": { label: "Issue closed", group: "Issues", about: "issue", icon: CircleCheck, when: "an issue is closed", fields: ISSUE_FIELDS },
  "issue-labeled": {
    label: "Label added to an issue",
    group: "Issues",
    about: "issue",
    icon: Tag,
    when: "a label is added to an issue",
    fields: [REPOSITORY, { key: "addedLabel", label: "Added label", icon: Tag, kind: "one", options: GITHUB_LABELS }, ...TEXT_FIELDS],
  },
  "task-created": { label: "Task created", group: "Tasks", about: "task", icon: SquarePlus, when: "a task is created", fields: TASK_FIELDS },
  "task-status-changed": {
    label: "Task status changed",
    group: "Tasks",
    about: "task",
    icon: Workflow,
    when: "a task changes status",
    fields: [pick("newStatus", "New status", LogIn, STATUSES), pick("oldStatus", "Old status", LogOut, STATUSES), ...TASK_FIELDS],
  },
  "checks-failed": {
    label: "Checks failed on a branch",
    group: "Checks",
    about: "commit",
    icon: CircleX,
    when: "checks fail on a branch",
    fields: [REPOSITORY, pick("branch", "Branch", GitBranch, BRANCHES)],
  },
} satisfies Record<string, { label: string; group: string; about: About; icon: LucideIcon; when: string; fields: Field[] }>;
type TriggerKind = keyof typeof TRIGGERS;
const TRIGGER_KINDS = Object.keys(TRIGGERS) as TriggerKind[];
const fieldsOf = (trigger: TriggerKind): Field[] => TRIGGERS[trigger].fields;

// The fit rule: an Action is offered only for a Trigger whose event gives it what it needs.
const ACTIONS = {
  thread: { label: "Start a thread", icon: MessageSquarePlus, needs: null },
  task: { label: "Create a task", icon: SquarePlus, needs: ["pull request", "issue", "commit"] },
  guide: { label: "Generate a PR guide", icon: BookOpen, needs: ["pull request"] },
} satisfies Record<string, { label: string; icon: LucideIcon; needs: About[] | null }>;
type ActionKind = keyof typeof ACTIONS;
const ACTION_KINDS = Object.keys(ACTIONS) as ActionKind[];
const fits = (action: ActionKind, trigger: TriggerKind) => {
  const needs: About[] | null = ACTIONS[action].needs;
  return needs === null || needs.includes(TRIGGERS[trigger].about);
};

type Condition = { field: string; values: string[]; mode?: "any" | "all" };
type Run = { id: string; subject: string; result: "started" | "round_limit" | "unavailable"; outcome: string; when: string };
type Automation = {
  id: string;
  name: string;
  trigger: TriggerKind;
  conditions: Condition[];
  action: ActionKind;
  /** Create a task only: also start a thread on the new task. */
  startThread: boolean;
  background: boolean;
  /** Issue Triggers only: also run for issues from people outside the repository. */
  outsideAuthors?: boolean;
  prompt: string;
  profile: string;
  path: string;
  workspace: Workspace;
  agent: string | null;
  runtime: ComposerRuntimeOverrides;
  list: ListKey;
  taskType: string;
  paused: boolean;
  pausedBy?: "run_limit";
  /** "Ran 2 hours ago", or the problem when `problem` is set. */
  lastResult: string;
  problem?: boolean;
  runs: Run[];
};

const REVIEW_PROMPT =
  "A pull request was opened in this repository. The details are below this prompt.\n\n1. Read the pull request and its diff with `gh pr view` and `gh pr diff`.\n2. Review the change for bugs and for breaks of this repository's rules.\n3. Post what you find as one review with `gh pr review --comment`.";

const BLANK: Automation = {
  id: "",
  name: "",
  trigger: "pr-opened",
  conditions: [],
  action: "thread",
  startThread: false,
  background: true,
  prompt: REVIEW_PROMPT,
  profile: CLI_PROFILES[0],
  path: PATHS[0],
  workspace: "worktree",
  agent: null,
  runtime: {},
  list: "inbox",
  taskType: "task",
  paused: false,
  lastResult: "Never ran",
  runs: [],
};

const PR_TITLES = ["Fix the login redirect", "Bump the CLI to 2.14", "Stack the guide header", "Trim the thread list query", "Add a board CSV export"];
const SEED: Automation[] = [
  {
    ...BLANK,
    id: "a1",
    name: "Review PRs",
    conditions: [
      { field: "repository", values: ["contoso/convoy"] },
      { field: "targetBranch", values: ["main"] },
      { field: "labels", values: ["needs-review", "bug"], mode: "any" },
    ],
    lastResult: "Ran 2 hours ago",
    runs: Array.from({ length: 23 }, (_, i) => ({
      id: `r${i}`,
      subject: `#${482 - i} ${PR_TITLES[i % PR_TITLES.length]}`,
      result: "started" as const,
      outcome: "Started a thread",
      when: i === 0 ? "2 hours ago" : i < 4 ? `${i * 3 + 2} hours ago` : i < 8 ? "yesterday" : `${Math.ceil(i / 4)} days ago`,
    })),
  },
  {
    ...BLANK,
    id: "a2",
    name: "Triage bugs",
    trigger: "issue-labeled",
    conditions: [{ field: "addedLabel", values: ["bug"] }],
    action: "task",
    startThread: true,
    list: "m2",
    taskType: "bug",
    prompt: "A bug report came in as a GitHub issue. Reproduce it, find the cause, and write what you found on the task.",
    lastResult: "Ran yesterday",
    runs: [{ id: "r1", subject: "#1204 Board jumps when a card is dropped", result: "started", outcome: "Created OS-3021 and started a thread", when: "yesterday" }],
  },
  {
    ...BLANK,
    id: "a3",
    name: "Develop tasks",
    trigger: "task-status-changed",
    conditions: [{ field: "newStatus", values: ["In Progress"] }],
    background: false,
    prompt: "This task is ready for development. Implement it, open a pull request, and move the task to In Review.",
    lastResult: "Round limit reached 10 minutes ago. The automation ran 3 times in a row on its own work.",
    problem: true,
    runs: [
      { id: "r1", subject: "OS-2990 Export a board as CSV", result: "round_limit", outcome: "Skipped, round limit reached", when: "10 minutes ago" },
      { id: "r2", subject: "OS-2990 Export a board as CSV", result: "started", outcome: "Started a thread", when: "25 minutes ago" },
      { id: "r3", subject: "OS-2990 Export a board as CSV", result: "started", outcome: "Started a thread", when: "1 hour ago" },
      { id: "r4", subject: "OS-2990 Export a board as CSV", result: "started", outcome: "Started a thread", when: "2 hours ago" },
    ],
  },
  {
    ...BLANK,
    id: "a4",
    name: "Guide every PR",
    action: "guide",
    paused: true,
    pausedBy: "run_limit",
    lastResult: "Paused after 100 runs in an hour",
    problem: true,
    runs: [{ id: "r1", subject: "#455 Regenerate the lockfile", result: "started", outcome: "Started a guide run", when: "3 days ago" }],
  },
];

const labelOf = (field: Field, value: string) => (field.kind === "text" ? value : (field.options.find((option) => option.value === value)?.label ?? value));

/** The rule in words: "When a pull request opens in contoso/convoy into main, start a thread". */
function ruleInWords(a: Automation) {
  const set = a.conditions.filter((c) => c.values.some((value) => value.trim()));
  const added = set.find((c) => c.field === "addedLabel");
  const when = added ? `the label ${added.values[0]} is added to an issue` : TRIGGERS[a.trigger].when;
  const conditions = set
    .filter((c) => c !== added)
    .map((c) => {
      const field = fieldsOf(a.trigger).find((candidate) => candidate.key === c.field);
      if (!field) return "";
      const values = c.values.map((value) => labelOf(field, value)).join(c.mode === "all" ? " and " : " or ");
      if (c.field === "repository") return `in ${values}`;
      if (c.field === "targetBranch") return `into ${values}`;
      if (field.kind === "labels") return `labeled ${values}`;
      return `where ${field.label.toLowerCase()} ${field.kind === "text" ? "contains" : "is"} ${values}`;
    })
    .join(" ");
  const action =
    a.action === "thread"
      ? "start a thread"
      : a.action === "guide"
        ? "generate a PR guide"
        : `create a task in ${LISTS[a.list].name}${a.startThread ? " and start a thread on it" : ""}`;
  return `When ${when}${conditions ? ` ${conditions}` : ""}, ${action}`;
}

function AutomationRow({ a, onOpen, onToggle, onDelete }: { a: Automation; onOpen: () => void; onToggle: () => void; onDelete: () => void }) {
  const Icon = TRIGGERS[a.trigger].icon;
  return (
    <div className="flex w-full items-stretch transition-colors hover:bg-muted/50">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{a.name}</span>
            {a.problem ? (
              <TooltipExt content={a.lastResult}>
                <span className="inline-flex shrink-0">
                  <TriangleAlert className="size-4 text-warning" aria-hidden="true" />
                  <span className="sr-only">{a.lastResult}</span>
                </span>
              </TooltipExt>
            ) : null}
            {a.paused && !a.problem ? <Badge variant="outline">Paused</Badge> : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {ruleInWords(a)}
            {a.problem ? "" : ` · ${a.lastResult.toLowerCase()}`}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-2 pr-4">
        <Switch aria-label={a.paused ? `Resume ${a.name}` : `Pause ${a.name}`} checked={!a.paused} onCheckedChange={onToggle} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="secondary" size="icon-sm" aria-label={`${a.name} actions`}>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={onOpen}>Edit</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" onSelect={onDelete}>
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

const TRIGGER_CLASS = "h-auto min-h-8 w-full min-w-0 cursor-pointer justify-between gap-1.5 py-1 font-normal";

/** A searchable dropdown over fixtures, single or multi: the shape the real pickers have. */
function Picker({
  label,
  options,
  values,
  onChange,
  multiple = false,
}: {
  label: string;
  options: Option[];
  values: string[];
  onChange: (values: string[]) => void;
  multiple?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const shown = options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()));
  const picked = options.filter((option) => values.includes(option.value));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" aria-label={label} className={TRIGGER_CLASS}>
          <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            {picked.length ? picked.map((option) => <span key={option.value}>{option.render ?? option.label}</span>) : <span className="text-muted-foreground">Any</span>}
          </span>
          <ChevronDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-0">
        <SearchablePicker query={query} onQueryChange={setQuery} placeholder={`Search ${label.toLowerCase()}...`} listClassName="max-h-64">
          {shown.map((option) => (
            <SearchablePickerItem
              key={option.value}
              checked={values.includes(option.value)}
              onClick={() => {
                if (!multiple) {
                  onChange([option.value]);
                  setOpen(false);
                } else onChange(values.includes(option.value) ? values.filter((value) => value !== option.value) : [...values, option.value]);
              }}
            >
              {option.render ?? option.label}
            </SearchablePickerItem>
          ))}
          {shown.length ? null : <div className="px-2 py-2.5 text-sm text-muted-foreground">Nothing found.</div>}
        </SearchablePicker>
      </PopoverContent>
    </Popover>
  );
}

const WithIcon = ({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Icon className="size-4 shrink-0 text-muted-foreground" />
    <span className="truncate">{children}</span>
  </span>
);

type CatalogItem<T extends string> = { value: T; label: string; icon: LucideIcon; group?: string };

/** The Trigger and Action lists grow with every integration: searchable, with icons, like the task type selector. */
function CatalogPicker<T extends string>({ id, noun, items, value, onChange }: { id: string; noun: string; items: CatalogItem<T>[]; value: T; onChange: (value: T) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const matches = items.filter((item) => `${item.group ?? ""} ${item.label}`.toLowerCase().includes(needle));
  const groups = [...new Set(matches.map((item) => item.group))];
  const current = items.find((item) => item.value === value);
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" className={TRIGGER_CLASS}>
          {current ? <WithIcon icon={current.icon}>{current.label}</WithIcon> : null}
          <ChevronDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <SearchablePicker query={query} onQueryChange={setQuery} placeholder={`Search ${noun}...`} listClassName="max-h-80">
          {groups.map((group) => (
            <div key={group ?? ""}>
              {group ? <div className="px-2 pb-1 pt-2 text-xs text-muted-foreground">{group}</div> : null}
              {matches
                .filter((item) => item.group === group)
                .map((item) => (
                  <SearchablePickerItem
                    key={item.value}
                    checked={item.value === value}
                    onClick={() => {
                      onChange(item.value);
                      setOpen(false);
                    }}
                  >
                    <WithIcon icon={item.icon}>{item.label}</WithIcon>
                  </SearchablePickerItem>
                ))}
            </div>
          ))}
          {matches.length ? null : <div className="px-2 py-2.5 text-sm text-muted-foreground">No {noun} found.</div>}
        </SearchablePicker>
      </PopoverContent>
    </Popover>
  );
}
const TRIGGER_ITEMS = TRIGGER_KINDS.map((kind): CatalogItem<TriggerKind> => ({ value: kind, label: TRIGGERS[kind].label, icon: TRIGGERS[kind].icon, group: TRIGGERS[kind].group }));

function ConditionRows({ draft, onChange }: { draft: Automation; onChange: (conditions: Condition[]) => void }) {
  const fields = fieldsOf(draft.trigger);
  const unused = fields.filter((field) => !draft.conditions.some((c) => c.field === field.key));
  const patch = (index: number, fieldsToSet: Partial<Condition>) => onChange(draft.conditions.map((c, i) => (i === index ? { ...c, ...fieldsToSet } : c)));
  return (
    <div className="col-span-full space-y-2">
      <Label>Conditions</Label>
      {draft.conditions.length === 0 ? <p className="text-sm text-muted-foreground">None. Every event of this kind runs the automation.</p> : null}
      {draft.conditions.map((condition, index) => {
        const field = fields.find((candidate) => candidate.key === condition.field);
        if (!field) return null;
        return (
          <div key={condition.field} className="flex items-start gap-2">
            <span className="w-28 shrink-0 pt-1.5 text-sm">{field.label}</span>
            {field.kind === "labels" ? (
              <Select value={condition.mode ?? "any"} onValueChange={(mode) => patch(index, { mode: mode as Condition["mode"] })}>
                <SelectTrigger aria-label="Labels match" className="w-24 shrink-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="any">Any of</SelectItem>
                  <SelectItem value="all">All of</SelectItem>
                </SelectContent>
              </Select>
            ) : (
              <span className="w-24 shrink-0 pt-1.5 text-sm text-muted-foreground">{field.kind === "text" ? "contains" : field.kind === "one" ? "is" : "is any of"}</span>
            )}
            <div className="min-w-0 flex-1">
              {field.kind === "text" ? (
                <Input
                  aria-label={`${field.label} contains`}
                  value={condition.values[0] ?? ""}
                  placeholder={field.placeholder}
                  onChange={(event) => patch(index, { values: [event.target.value] })}
                />
              ) : (
                <Picker label={field.label} options={field.options} values={condition.values} multiple={field.kind !== "one"} onChange={(values) => patch(index, { values })} />
              )}
            </div>
            <Button variant="ghost" size="icon-sm" className="mt-0.5" aria-label={`Remove ${field.label} condition`} onClick={() => onChange(draft.conditions.filter((_, i) => i !== index))}>
              <X />
            </Button>
          </div>
        );
      })}
      {unused.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm">
              <Plus /> Add condition
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {unused.map((field) => (
              <DropdownMenuItem key={field.key} onSelect={() => onChange([...draft.conditions, { field: field.key, values: [] }])}>
                <field.icon className="text-muted-foreground" />
                {field.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {draft.conditions.length > 1 ? <p className="text-xs text-muted-foreground">All conditions must pass.</p> : null}
    </div>
  );
}

// The real List selector's rows. Keys double as ids and, upper-cased, as refs. Backlog is the selector's own row.
const LIST_ITEMS = LIST_KEYS.flatMap((key): TaskListItem[] => {
  const list = LISTS[key];
  if (list.type !== "list") return [];
  const user = ME as Id<"users">;
  return [
    {
      ...list,
      _id: key as Id<"taskLists">,
      _creationTime: 0,
      projectId: "playground" as Id<"projects">,
      ref: key.toUpperCase(),
      isArchived: false,
      isDefault: key === "inbox",
      isDefaultView: key === "inbox",
      isPinned: false,
      createdBy: user,
      updatedBy: user,
      createdAt: 0,
      updatedAt: 0,
    },
  ];
});

/** The real List selector, set up like the task sidebar's List field. */
function ListField({ value, onChange }: { value: ListKey; onChange: (value: ListKey) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const results: TaskListResultsController = {
    query,
    setQuery,
    resetQuery: () => setQuery(""),
    results: LIST_ITEMS.filter((list) => matchesTaskListMenuQuery(list, query.trim().toLocaleLowerCase())),
    isLoading: false,
    isLoadingMore: false,
    activeListLimitReached: false,
    hasMore: false,
    loadMore: () => {},
  };
  const choose = (next: ListKey) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <DropdownMenu
      modal={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" aria-label="List" className={TRIGGER_CLASS}>
          <TaskListIdentity list={LISTS[value]} size="compact" className="text-sm" />
          <ChevronDown className="size-3.5 shrink-0 opacity-50" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56 p-2">
        <TaskListPicker
          resultsController={results}
          selectedListRef={value.toUpperCase()}
          isBacklogSelected={value === "backlog"}
          showRowActions={false}
          disabledRows={{ system: (key) => key !== BACKLOG_SYSTEM_LIST.key, create: true }}
          onSelectBacklog={() => choose("backlog")}
          onSelectList={(list) => choose(LIST_KEYS.find((key) => key === list._id) ?? value)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NOOP_SUBMIT = () => {};
const AGENT_OPTIONS: ThreadAgentSelectorAgent[] = AGENTS.map((name, index) => ({ _id: name, name, appearance: { color: ["#6366f1", "#0ea5e9", "#f59e0b"][index % 3] } }));
// Profile names and paths double as ids here. No git remote: the worktree picker calls the CLI, so fixtures leave it out.
const PROFILE_OPTIONS: WorkingDirectorySelectorProfile[] = CLI_PROFILES.map((name, index) => ({
  _id: name as Id<"cliProfiles">,
  name,
  hostname: `${name}.local`,
  isOnline: index === 0,
  paths: PATHS.map((path) => ({ id: path, path, label: path.split("/").at(-1) ?? path })),
}));

/** The composer bar's selectors: real directory and agent pickers, a stand-in for the worktree picker (it needs a live CLI). */
function ContextSelectors({ draft, set }: { draft: Automation; set: (patch: Partial<Automation>) => void }) {
  return (
    <>
      <WorkingDirectorySelector profiles={PROFILE_OPTIONS} profileId={draft.profile} pathId={draft.path} onChange={(profile, path) => set({ profile, path })} />
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="sm" aria-label={`Workspace: ${WORKSPACE_LABEL[draft.workspace]}`} className="min-w-0 shrink cursor-pointer gap-1.5">
            <GitBranch className={cn("size-3.5 shrink-0", draft.workspace === "worktree" ? "text-info" : "opacity-70")} />
            <span className={cn("truncate", draft.workspace !== "worktree" && "text-muted-foreground")}>{WORKSPACE_LABEL[draft.workspace]}</span>
            <ChevronDown className="size-3 shrink-0 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuRadioGroup value={draft.workspace} onValueChange={(workspace) => set({ workspace: workspace as Workspace })}>
            {WORKSPACES.map((workspace) => (
              <DropdownMenuRadioItem key={workspace} value={workspace}>
                {WORKSPACE_LABEL[workspace]}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <ThreadAgentSelector agents={AGENT_OPTIONS} value={draft.agent ?? undefined} onChange={(agent) => set({ agent: agent ?? null })} />
    </>
  );
}

const RUN_ICON: Record<Run["result"], { icon: LucideIcon; className: string }> = {
  started: { icon: CircleCheck, className: "text-success" },
  round_limit: { icon: CircleSlash, className: "text-warning" },
  unavailable: { icon: CircleSlash, className: "text-warning" },
};
const RUNS_PAGE = 5;

function RunList({ runs }: { runs: Run[] }) {
  const [shown, setShown] = useState(RUNS_PAGE);
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  return (
    <div className="space-y-3">
      <SettingsCatalogListFrame>
        {runs.slice(0, shown).map((run) => {
          const { icon: Icon, className } = RUN_ICON[run.result];
          return (
            <div key={run.id} className="flex items-start gap-3 px-4 py-3">
              <Icon className={cn("mt-0.5 size-4 shrink-0", className)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{run.subject}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {run.outcome}, {run.when}
                </span>
              </span>
              {run.result === "started" ? (
                <Button variant="ghost" size="sm" className="shrink-0">
                  Open thread
                </Button>
              ) : null}
            </div>
          );
        })}
      </SettingsCatalogListFrame>
      {shown < runs.length ? (
        <Button variant="outline" size="sm" onClick={() => setShown((count) => count + RUNS_PAGE * 2)}>
          Load more
        </Button>
      ) : null}
    </div>
  );
}

function AutomationForm({
  initial,
  onBack,
  onSave,
  onDelete,
}: {
  initial: Automation;
  onBack: () => void;
  onSave: (a: Automation) => void;
  onDelete: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const set = (patch: Partial<Automation>) => setDraft((current) => ({ ...current, ...patch }));
  const runtimeSelectors = useComposerRuntimeOverrides(draft.runtime, (fields) => setDraft((current) => ({ ...current, runtime: { ...current.runtime, ...fields } })));
  const isNew = initial.id === "";
  const startsThread = draft.action === "thread" || (draft.action === "task" && draft.startThread);
  const about = TRIGGERS[draft.trigger].about;
  const taskType = BUILT_IN_TASK_TYPES.find((type) => type.key === draft.taskType) ?? BUILT_IN_TASK_TYPES[0];

  const setTrigger = (trigger: TriggerKind) =>
    set({
      trigger,
      // Conditions of fields the new Trigger lacks go, and so does an Action that no longer fits.
      conditions: draft.conditions.filter((c) => fieldsOf(trigger).some((field) => field.key === c.field)),
      action: fits(draft.action, trigger) ? draft.action : "thread",
    });

  return (
    <SettingsPageContainer className="flex flex-col gap-6">
      <div className="space-y-1">
        <button type="button" onClick={onBack} className="-ml-1 inline-flex w-fit cursor-pointer items-center gap-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground">
          <ChevronLeft aria-hidden="true" className="size-4" /> Back to automations
        </button>
        <h1 className="text-2xl font-semibold tracking-tight">{isNew ? "New automation" : initial.name}</h1>
        <p className="text-sm text-muted-foreground">{ruleInWords(draft)}.</p>
      </div>

      {draft.pausedBy === "run_limit" ? (
        <div className="rounded-lg border border-warning/40 bg-warning-soft p-4 text-sm text-warning-foreground">
          <p>Paused after 100 runs in an hour. Events that arrive while it is paused are not kept.</p>
          <div className="mt-3 flex justify-end">
            <Button variant="outline" size="sm" onClick={() => set({ paused: false, pausedBy: undefined, problem: undefined, lastResult: "Resumed just now" })}>
              Resume
            </Button>
          </div>
        </div>
      ) : null}

      <SettingsTwoColumnSection title="Details">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-name">Name</Label>
            <Input id="automation-name" value={draft.name} placeholder="Review PRs" onChange={(event) => set({ name: event.target.value })} />
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="When" description="The event that sets the automation off, and the conditions it must pass.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-trigger">Trigger</Label>
            <CatalogPicker id="automation-trigger" noun="triggers" items={TRIGGER_ITEMS} value={draft.trigger} onChange={setTrigger} />
          </div>
          <ConditionRows draft={draft} onChange={(conditions) => set({ conditions })} />
          {about === "issue" ? (
            <div className="col-span-full flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Also run for issues from people outside the repository</Label>
                <p className="text-sm text-muted-foreground">
                  Anyone can open an issue in a public repository. A thread started from one reads what a stranger wrote, and a task created from one can set off other automations.
                </p>
              </div>
              <Switch
                aria-label="Also run for issues from people outside the repository"
                className="shrink-0"
                checked={draft.outsideAuthors ?? false}
                onCheckedChange={(outsideAuthors) => set({ outsideAuthors })}
              />
            </div>
          ) : null}
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="Do" description={`What Convoy does with the ${about}. Only the actions that fit this trigger are listed.`}>
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-action">Action</Label>
            <CatalogPicker
              id="automation-action"
              noun="actions"
              items={ACTION_KINDS.filter((kind) => fits(kind, draft.trigger)).map((kind) => ({ value: kind, label: ACTIONS[kind].label, icon: ACTIONS[kind].icon }))}
              value={draft.action}
              onChange={(action) => set({ action })}
            />
          </div>

          {draft.action === "task" ? (
            <>
              <div className="space-y-2 sm:col-span-3">
                <Label>List</Label>
                <ListField value={draft.list} onChange={(list) => set({ list })} />
              </div>
              <div className="space-y-2 sm:col-span-3">
                <Label>Task type</Label>
                <TaskTypeSelector
                  taskType={taskType}
                  taskTypes={BUILT_IN_TASK_TYPES}
                  onTaskTypeChange={(type) => set({ taskType: type.key })}
                  trigger={
                    <Button type="button" variant="outline" aria-label="Task type" className={TRIGGER_CLASS}>
                      <TaskType taskType={taskType} />
                      <ChevronDown className="size-3.5 shrink-0 opacity-50" />
                    </Button>
                  }
                />
              </div>
              <p className="col-span-full -mt-4 text-xs text-muted-foreground">
                {about === "issue" ? "The issue becomes the task, as when it is imported from the Issues page." : `The task is named after the ${about} and links to it.`}
              </p>
              <label className="col-span-full flex cursor-pointer items-start gap-3">
                <Checkbox aria-label="Start a thread on the new task" checked={draft.startThread} onCheckedChange={(checked) => set({ startThread: checked === true })} />
                <span className="grid gap-1">
                  <span className="text-sm font-medium leading-none">Start a thread on the new task</span>
                  <span className="text-sm leading-6 text-muted-foreground">The thread starts with the task attached.</span>
                </span>
              </label>
            </>
          ) : null}

          {startsThread ? (
            <div className="col-span-full space-y-2">
              <Label>Thread</Label>
              <ThreadComposer
                onSubmit={NOOP_SUBMIT}
                textareaPlaceholder="Prompt for every thread"
                textareaClassName="min-h-28"
                containerClassName="p-0"
                contentClassName="max-w-none"
                initialInput={draft.prompt}
                onInputChange={(prompt) => set({ prompt })}
                hideAttachmentTools
                hideSubmit
                workspaceSelector={<ContextSelectors draft={draft} set={set} />}
                selectorsProps={{ hideWorkingDirectory: true, profiles: PROFILE_OPTIONS, profileId: draft.profile, pathId: "", ...runtimeSelectors }}
              />
              <p className="text-xs text-muted-foreground">
                The {about}&apos;s details are added below the prompt, and the {draft.action === "task" ? "new task" : about} is attached to the thread.
              </p>
            </div>
          ) : null}

          {draft.action === "guide" ? (
            <div className="col-span-full space-y-2">
              <Label>Guide run</Label>
              <div className="rounded-lg border">
                <p className="p-3 text-sm text-muted-foreground">
                  Uses the project&apos;s guide prompt. Edit it in <span className="underline underline-offset-4">Settings → Pull requests</span>.
                </p>
                <div className="flex flex-wrap items-center gap-1 border-t p-1.5">
                  <ContextSelectors draft={draft} set={set} />
                </div>
              </div>
            </div>
          ) : null}

          {startsThread ? (
            <div className="col-span-full flex items-start justify-between gap-4">
              <div className="space-y-1">
                <Label>Background thread</Label>
                <p className="text-sm text-muted-foreground">Keeps the thread out of the project&apos;s thread list. It still shows in Watch Tower and in Background threads.</p>
              </div>
              <Switch aria-label="Background thread" className="shrink-0" checked={draft.background} onCheckedChange={(background) => set({ background })} />
            </div>
          ) : null}
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      <SettingsTwoColumnSection title="Run as" description="Who the automation acts as when it starts a thread or creates a task.">
        <SettingsFormGrid>
          <div className="space-y-2 sm:col-span-4">
            <Label htmlFor="automation-run-as">Run as</Label>
            <Select value="me">
              <SelectTrigger id="automation-run-as" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="me">Me (Alice)</SelectItem>
                <SelectItem value="project" disabled>
                  Project, available with team environments
                </SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Saving makes you the member it runs as, on the CLI profile picked above.</p>
          </div>
        </SettingsFormGrid>
      </SettingsTwoColumnSection>

      {isNew ? null : (
        <SettingsTwoColumnSection title="Runs" description="Newest first. A skipped run says why.">
          <RunList runs={draft.runs} />
        </SettingsTwoColumnSection>
      )}

      <SettingsActions
        start={
          isNew ? null : (
            <Button variant="destructive" onClick={onDelete}>
              Delete
            </Button>
          )
        }
      >
        <Button variant="outline" onClick={onBack}>
          Cancel
        </Button>
        <Button disabled={!draft.name.trim()} onClick={() => onSave(draft)}>
          {isNew ? "Create automation" : "Save"}
        </Button>
      </SettingsActions>
    </SettingsPageContainer>
  );
}

/** The section's settings: one number today. */
function SettingsDialog({ open, onOpenChange, value, onSave }: { open: boolean; onOpenChange: (open: boolean) => void; value: string; onSave: (value: string) => void }) {
  const [runsPerHour, setRunsPerHour] = useState(value);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Automation settings</DialogTitle>
          <DialogDescription>These apply to every automation in this project.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="runs-per-hour">Runs per hour</Label>
          <Input id="runs-per-hour" type="number" min={1} className="w-24" value={runsPerHour} onChange={(event) => setRunsPerHour(event.target.value)} />
          <p className="text-sm text-muted-foreground">An automation that runs this many times in an hour is paused, and the member it runs as is notified.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={Number(runsPerHour) < 1}
            onClick={() => {
              onSave(runsPerHour);
              onOpenChange(false);
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AutomationsPlaygroundPage() {
  const [automations, setAutomations] = useState(SEED);
  const [editing, setEditing] = useState<Automation | null>(null);
  const [runsPerHour, setRunsPerHour] = useState("100");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [empty, setEmpty] = useState(false);
  const shown = empty ? [] : automations;
  const newButton = (variant: "outline" | "secondary") => (
    <Button variant={variant} size="settings" onClick={() => setEditing(BLANK)}>
      <Plus /> New automation
    </Button>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="space-y-2 border-b pb-4">
        <AppLink href={routeTarget("/playground")} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Playground
        </AppLink>
        <p className="text-sm text-muted-foreground">
          Mockup of Project settings → Automations (OS-2801). Open a row to edit it. In the form, change the trigger and see the conditions and the actions follow.
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch checked={empty} onCheckedChange={setEmpty} /> No automations yet
        </label>
      </div>

      {editing ? (
        <AutomationForm
          key={editing.id}
          initial={editing}
          onBack={() => setEditing(null)}
          onDelete={() => {
            setAutomations((all) => all.filter((a) => a.id !== editing.id));
            setEditing(null);
          }}
          onSave={(saved) => {
            setAutomations((all) => (saved.id ? all.map((a) => (a.id === saved.id ? saved : a)) : [...all, { ...saved, id: `a${all.length + 1}-new` }]));
            setEmpty(false);
            setEditing(null);
          }}
        />
      ) : (
        <SettingsPageContainer className="flex flex-col gap-6">
          <SettingsPageHeader title="Automations" description="When something happens in this project, Convoy does something: starts a thread, creates a task, or generates a PR guide." />
          {shown.length === 0 ? (
            <EmptyState
              icon={Zap}
              title="No automations yet"
              description="An automation starts a thread or creates a task when a pull request opens, an issue is labeled, or a task changes status."
              action={newButton("secondary")}
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                {newButton("outline")}
                <TooltipExt content="Automation settings">
                  <Button variant="outline" size="icon" aria-label="Automation settings" onClick={() => setSettingsOpen(true)}>
                    <Settings />
                  </Button>
                </TooltipExt>
              </div>
              <SettingsCatalogListFrame>
                {shown.map((a) => (
                  <AutomationRow
                    key={a.id}
                    a={a}
                    onOpen={() => setEditing(a)}
                    onToggle={() =>
                      setAutomations((all) =>
                        all.map((item) =>
                          item.id === a.id ? { ...item, paused: !item.paused, pausedBy: undefined, problem: undefined, lastResult: item.paused ? "Resumed just now" : item.lastResult } : item
                        )
                      )
                    }
                    onDelete={() => setAutomations((all) => all.filter((item) => item.id !== a.id))}
                  />
                ))}
              </SettingsCatalogListFrame>
            </>
          )}
          {settingsOpen ? <SettingsDialog open onOpenChange={setSettingsOpen} value={runsPerHour} onSave={setRunsPerHour} /> : null}
        </SettingsPageContainer>
      )}
    </div>
  );
}
