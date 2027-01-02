"use client";

import {
  Archive, ArrowUpRight, Blocks, Clock3, Folder, GitPullRequest,
  ListChecks, MessagesSquare, Terminal, Workflow,
} from "lucide-react";
import { useState } from "react";

import { SearchInput } from "@/components/custom/search-input";
import { AppLink, appRoute } from "@/lib/navigation";
import { cn } from "@/lib/utils";

const topics = {
  tasks: { title: "Tasks & boards", icon: ListChecks, color: "text-emerald-600 dark:text-emerald-400" },
  threads: { title: "Threads & agents", icon: MessagesSquare, color: "text-violet-600 dark:text-violet-400" },
  github: { title: "Git & GitHub", icon: GitPullRequest, color: "text-orange-600 dark:text-orange-400" },
  workflows: { title: "Workflows & checks", icon: Workflow, color: "text-sky-600 dark:text-sky-400" },
  cli: { title: "CLI & environments", icon: Terminal, color: "text-teal-600 dark:text-teal-400" },
  projects: { title: "Projects & setup", icon: Folder, color: "text-amber-600 dark:text-amber-400" },
  editors: { title: "Editors & components", icon: Blocks, color: "text-pink-600 dark:text-pink-400" },
  archive: { title: "Archive", icon: Archive, color: "text-muted-foreground" },
};

interface Demo {
  topic: keyof typeof topics;
  slug: string;
  title: string;
  ref?: string;
}

const demos: Demo[] = [
  { topic: "threads", slug: "edit-approvals", title: "Edit approvals", ref: "OS-3485" },
  { topic: "projects", slug: "mobile-navigation", title: "Mobile navigation" },
  { topic: "threads", slug: "thread-errors", title: "Thread error cards" },
  { topic: "tasks", slug: "task-covers", title: "Kanban task covers", ref: "OS-3380" },
  { topic: "threads", slug: "working-directory", title: "Working directory menu", ref: "OS-3341" },
  { topic: "threads", slug: "task-thread-setup", title: "Task thread setup", ref: "OS-3404" },
  { topic: "threads", slug: "assistants", title: "Assistants", ref: "OS-3233" },
  { topic: "projects", slug: "personal-inbox", title: "Personal inbox & project navigation" },
  { topic: "threads", slug: "artifact-threads", title: "Artifact threads", ref: "OS-3268" },
  { topic: "threads", slug: "inline-forks-path", title: "Inline forks · Follow a fork", ref: "OS-3069" },
  { topic: "projects", slug: "getting-started-setup", title: "Getting started · Setup panel", ref: "OS-3228" },
  { topic: "projects", slug: "getting-started", title: "Getting started · After onboarding", ref: "OS-3228" },
  { topic: "threads", slug: "antigravity-compaction-meter", title: "Antigravity context meter after compaction" },
  { topic: "projects", slug: "connector-gateways", title: "Connectors · Gateway accounts & services", ref: "OS-3209" },
  { topic: "projects", slug: "connectors", title: "Connectors · Project & organization", ref: "OS-3164" },
  { topic: "projects", slug: "connector-layouts", title: "Connectors · Workspace & access matrix", ref: "OS-3164" },
  { topic: "projects", slug: "connector-directory", title: "Connectors · Directory & detail (V3)", ref: "OS-3164" },
  { topic: "projects", slug: "connector-overview", title: "Connectors · Organization overview (V3)", ref: "OS-3164" },
  { topic: "projects", slug: "desktop-onboarding", title: "Convoy Connect · Desktop onboarding" },
  { topic: "projects", slug: "desktop-settings", title: "Convoy Connect · Desktop settings" },
  { topic: "projects", slug: "artifact-sidebar", title: "Artifact sidebar", ref: "OS-3074" },
  { topic: "threads", slug: "image-annotations", title: "Image annotations", ref: "OS-2773" },
  { topic: "projects", slug: "backend-behind", title: "Backend behind the app", ref: "OS-2999" },
  { topic: "workflows", slug: "automations", title: "Automations", ref: "OS-2801" },
  { topic: "projects", slug: "onboarding", title: "Project onboarding" },
  { topic: "threads", slug: "agent-editor-layouts", title: "Agent editor layouts" },
  { topic: "threads", slug: "thread-quote", title: "Quote thread text", ref: "OS-2874" },
  { topic: "projects", slug: "project-artifacts", title: "Project artifacts" },
  { topic: "cli", slug: "account-usage-stale", title: "Account usage without a login" },
  { topic: "github", slug: "issue-row-layouts", title: "Issue row layouts" },
  { topic: "github", slug: "github-issues", title: "GitHub issues", ref: "OS-1853" },
  { topic: "workflows", slug: "checks-running", title: "Checks running" },
  { topic: "cli", slug: "connected-clis-empty", title: "Connected CLIs empty state" },
  { topic: "github", slug: "workspace-recovered", title: "Worktree changes", ref: "OS-2609" },
  { topic: "github", slug: "code-change-published", title: "Code change published", ref: "OS-2611" },
  { topic: "cli", slug: "tui-layout", title: "TUI layout", ref: "OS-2547" },
  { topic: "github", slug: "git-history", title: "Git history", ref: "OS-2508" },
  { topic: "tasks", slug: "recurring-tasks", title: "Recurring tasks", ref: "OS-2506" },
  { topic: "projects", slug: "single-project-sidebar", title: "Single-project sidebar", ref: "OS-1755" },
  { topic: "workflows", slug: "software-factory", title: "Software factory" },
  { topic: "threads", slug: "agent-exchange", title: "Agent post" },
  { topic: "projects", slug: "watch-tower-console", title: "Watch Tower console" },
  { topic: "cli", slug: "user-environments", title: "User environments", ref: "OS-2241" },
  { topic: "github", slug: "pull-request-fix", title: "Pull request fix", ref: "OS-2650" },
  { topic: "github", slug: "pull-request-checks", title: "Pull request checks", ref: "OS-2400" },
  { topic: "workflows", slug: "check-rows", title: "Check rows", ref: "OS-2385" },
  { topic: "workflows", slug: "evidence", title: "Evidence and checks", ref: "OS-2216" },
  { topic: "tasks", slug: "task-links", title: "Task links", ref: "OS-2149" },
  { topic: "tasks", slug: "task-sections", title: "Task sections", ref: "OS-2104" },
  { topic: "github", slug: "github-integration", title: "GitHub integration", ref: "OS-1852" },
  { topic: "cli", slug: "convoy-tui", title: "Convoy terminal", ref: "OS-1997" },
  { topic: "threads", slug: "question-stack", title: "Question stack", ref: "OS-1965" },
  { topic: "workflows", slug: "workflow-run-rail", title: "Workflow run rail", ref: "OS-1368" },
  { topic: "cli", slug: "codex-sleep", title: "Codex sleep", ref: "OS-1922" },
  { topic: "projects", slug: "emails", title: "Emails" },
  { topic: "tasks", slug: "tasks", title: "Tasks" },
  { topic: "tasks", slug: "kanban-card", title: "Kanban card" },
  { topic: "tasks", slug: "timeline", title: "Task timeline" },
  { topic: "projects", slug: "watch-tower", title: "Watch Tower" },
  { topic: "workflows", slug: "workflow-editor", title: "Workflow editor" },
  { topic: "threads", slug: "threads-demo", title: "Threads demo" },
  { topic: "editors", slug: "tiptap-composer", title: "Tiptap composer" },
  { topic: "editors", slug: "tiptap-simple", title: "Tiptap simple" },
  { topic: "tasks", slug: "date-time-selector", title: "Date and time selector" },
  { topic: "threads", slug: "ask-question-tabs", title: "AskUserQuestion tabs", ref: "OS-1456" },
  { topic: "threads", slug: "option-previews", title: "Question option previews", ref: "OS-3132" },
  { topic: "threads", slug: "claude-system-subtypes", title: "Claude system subtypes", ref: "OS-1598" },
  { topic: "cli", slug: "cli-loaders", title: "CLI loaders" },
  { topic: "editors", slug: "components", title: "Components" },
  { topic: "editors", slug: "mdx-editor", title: "MDX editor" },
  { topic: "editors", slug: "mermaid-diagrams", title: "Mermaid diagrams", ref: "OS-913" },
  { topic: "editors", slug: "tanstack-table-dnd-div-virtualization-native_dnd", title: "TanStack Table DnD" },
  { topic: "archive", slug: "emails-boxed", title: "Emails Boxed" },
  { topic: "archive", slug: "emails-minimal", title: "Emails Minimal" },
  { topic: "archive", slug: "obsolete/tanstack-table-dnd-div", title: "TanStack Div DnD" },
  { topic: "archive", slug: "obsolete/tanstack-table-dnd-div-virtualization", title: "TanStack Div Virtualization" },
  { topic: "archive", slug: "obsolete/tanstack-table-dnd-tr", title: "TanStack TR DnD" },
];

const recent = {
  title: "Recent",
  icon: Clock3,
  color: "text-blue-600 dark:text-blue-400",
  links: demos.filter((demo) => demo.topic !== "archive").slice(0, 6),
};

const groups = Object.entries(topics).map(([key, topic]) => ({
  ...topic,
  links: demos
    .filter((demo) => demo.topic === key)
    .sort((left, right) => left.title.localeCompare(right.title)),
}));

export default function PlaygroundIndexPage() {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const visible = query
    ? groups
        .map((group) => ({
          ...group,
          links: group.links.filter(({ title, slug, ref }) =>
            [group.title, title, slug, ref].some((value) => value?.toLowerCase().includes(query))
          ),
        }))
        .filter((group) => group.links.length > 0)
    : [recent, ...groups];

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8 sm:py-12">
        <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="text-2xl font-semibold tracking-tight">Playground</h1>
          <SearchInput
            aria-label="Search playgrounds"
            placeholder="Search playgrounds…"
            className="sm:w-72"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setSearch("");
            }}
            showClearButton={search.length > 0}
            onClear={() => setSearch("")}
          />
        </header>
        <div className="grid gap-x-12 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map(({ title, icon: Icon, color, links }) => (
            <section key={title}>
              <h2 className="mb-2 flex items-center gap-2 border-b pb-3 text-sm font-semibold">
                <Icon aria-hidden className={cn("size-4", color)} />
                {title}
                <span className="ml-auto text-xs font-normal text-muted-foreground tabular-nums">
                  {links.length}
                </span>
              </h2>
              <ul>
                {links.map((demo) => (
                  <li key={demo.slug}>
                    <AppLink
                      href={appRoute.playgroundDemo(demo.slug)}
                      prefetch={false}
                      className="group -mx-2 flex min-h-10 items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-foreground/80 hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring sm:min-h-8"
                    >
                      {demo.title}
                      <ArrowUpRight aria-hidden className="size-3.5 shrink-0 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
                    </AppLink>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        {visible.length === 0 && (
          <p role="status" className="py-12 text-center text-sm text-muted-foreground">
            No matching playgrounds
          </p>
        )}
      </div>
    </main>
  );
}
