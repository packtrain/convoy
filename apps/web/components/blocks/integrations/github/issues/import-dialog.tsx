"use client";

import { useRef, useState, type ReactNode } from "react";
import { useAction } from "convex/react";
import { ChevronDown, ChevronRight, CircleDashed, Link2, ListChecks, SquarePlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { MoveToListMenuContent } from "@/components/blocks/project/task-lists/move-to-list-menu-content";
import { TaskListIdentity, type TaskListIdentityInput } from "@/components/blocks/project/task-lists/task-list-identity";
import { resolveDefaultTaskList } from "@/components/blocks/project/task-lists/task-list-menu-model";
import { useActiveTaskListResults } from "@/components/blocks/project/task-lists/use-task-list-results";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ThreadTaskSelectorDialog } from "@/components/blocks/thread/thread-task-selector-dialog";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, href, type RouteTarget } from "@/lib/navigation";
import { BACKLOG_SYSTEM_LIST, isBacklogListRef } from "@/lib/task-lists/system-lists";
import type { TaskSelectorOption } from "@/lib/tasks/task-selector";

/** An issue to import, as the list and the reader know it. */
export type ImportTarget = { repositoryId: string; number: number };

/** The Tracked issue's task, as a ref and its page. */
export type TrackedTaskRef = { taskId: Id<"tasks">; refId: string; href: RouteTarget };

/** The task ref after the title, without its type (that can change); callers align it on the title's baseline. */
export function TrackedRef({ task }: { task: TrackedTaskRef }) {
  return (
    <span className="flex shrink-0 items-baseline gap-0.5">
      <ChevronRight aria-hidden className="size-3.5 shrink-0 self-center text-muted-foreground/60" />
      <AppLink href={task.href} title={`Tracked as ${task.refId}`} className="relative z-10 font-mono text-xs text-muted-foreground hover:text-foreground">
        {task.refId}
      </AppLink>
    </span>
  );
}

/** What the Tasks menu does with an untracked issue. */
export type TaskAction = "import" | "link";

/** Both ways a task meets an issue, while the project tracks none; a tracked one opens its task. */
export function IssueTasksMenu({ task, onPick, trigger }: { task: TrackedTaskRef | undefined; onPick: (action: TaskAction) => void; trigger: ReactNode }) {
  // Picked once the menu has refocused its button, so the dialog returns focus there.
  const picked = useRef<TaskAction | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-52"
        onCloseAutoFocus={() => {
          const action = picked.current;
          picked.current = null;
          if (action) setTimeout(() => onPick(action));
        }}
      >
        {task ? (
          <DropdownMenuItem asChild>
            <AppLink href={task.href}>
              <ListChecks />
              Open {task.refId}
            </AppLink>
          </DropdownMenuItem>
        ) : (
          <>
            <DropdownMenuItem onSelect={() => (picked.current = "import")}>
              <SquarePlus />
              Import as task
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => (picked.current = "link")}>
              <Link2 />
              Link existing task
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Link existing task: the composer's task picker, then one link (docs/specs/github-issues.md#link-existing-task). */
export function LinkTaskDialog({
  projectId,
  organizationSlug,
  issue,
  onClose,
}: {
  projectId: Id<"projects">;
  organizationSlug: string;
  /** Open while set. */
  issue: ImportTarget | null;
  onClose: () => void;
}) {
  const link = useAction(api.integrations.github.trackedIssues.link);
  const pick = async (target: ImportTarget, task: TaskSelectorOption) => {
    // The picker closes at once; GitHub's read takes a moment.
    const id = toast.loading(`Linking #${target.number}…`);
    try {
      const result = await link({ taskId: task._id, issue: target });
      if (result.status === "linked") toast.success(`Linked #${target.number} to ${result.refId}`, { id });
      else toast(`#${target.number} is already tracked as ${result.refId}`, { id });
    } catch (error) {
      toast.dismiss(id);
      showConvexErrorToast(error, "Could not link the task");
    }
  };
  return (
    <ThreadTaskSelectorDialog
      projectId={projectId}
      open={issue !== null}
      onOpenChange={(open) => !open && onClose()}
      onSelectTask={(task) => issue && void pick(issue, task)}
      getTaskHref={(task) => href(appRoute.task(organizationSlug, task.refId))}
      title={issue ? `Link #${issue.number} to a task` : "Link to a task"}
      description="Pick the task that tracks this issue."
      notice="Convoy posts a “Tracked in Convoy” comment on GitHub."
      placeholder={issue ? `Link #${issue.number} to…` : undefined}
    />
  );
}

const BACKLOG_CHOICE = { ref: BACKLOG_SYSTEM_LIST.ref, list: { type: "system" as const, name: BACKLOG_SYSTEM_LIST.name } };

/** Asks only for the List, the default preselected (docs/specs/github-issues.md#import-as-task); everything else comes from the issue. */
export function ImportIssueDialog({
  projectId,
  issue,
  onClose,
}: {
  projectId: Id<"projects">;
  /** Open while set. */
  issue: ImportTarget | null;
  onClose: () => void;
}) {
  const lists = useActiveTaskListResults(issue ? projectId : undefined);
  const importAsTasks = useAction(api.integrations.github.trackedIssues.importAsTasks);
  const [picked, setPicked] = useState<{ ref: string; list: TaskListIdentityInput } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const defaultList = resolveDefaultTaskList(lists.results);
  // Once every List is loaded and none is the default task list, Backlog is.
  const isBacklogDefault = !defaultList && !lists.isLoading && !lists.query;
  const selected = picked ?? (defaultList ? { ref: defaultList.ref, list: defaultList } : isBacklogDefault ? BACKLOG_CHOICE : null);
  const listId = selected?.ref;
  // The ref is read while the picked row is still in the results.
  const pick = (ref: string) => {
    const list = isBacklogListRef(ref) ? BACKLOG_CHOICE.list : lists.results.find((row) => row.ref === ref);
    if (list) setPicked({ ref, list });
  };
  const close = () => {
    setPicked(null);
    onClose();
  };

  const run = async () => {
    if (!issue || !listId) return;
    setBusy(true);
    try {
      const { imported, tracked } = await importAsTasks({ projectId, listId, issues: [issue] });
      if (imported[0]) toast.success(`Imported #${imported[0].number} as ${imported[0].refId}`);
      else if (tracked[0]) toast(`#${tracked[0].number} is already tracked as ${tracked[0].refId}`);
      close();
    } catch (error) {
      toast.error("Could not import", { description: getErrorMessage(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open={issue !== null}
      onClose={() => !busy && close()}
      size="sm"
      title={issue ? `Import #${issue.number} as a task` : "Import as a task"}
      // Lists still loading: nothing to import into yet.
      busy={busy || !listId}
      // Cancel waits for the import.
      disabled={busy}
      confirm={{ label: "Import", onClick: () => void run(), autoCloseOnClick: false }}
    >
      <div className="grid gap-1.5">
        <span className="text-xs font-medium text-muted-foreground">List</span>
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (!open) lists.resetQuery();
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={!selected} aria-label={selected ? `List: ${selected.list.name}` : "Loading Lists…"} className="w-full justify-between font-normal">
              {!selected ? (
                <span className="text-muted-foreground">Loading Lists…</span>
              ) : selected.list.type === "system" ? (
                <span className="flex min-w-0 items-center gap-2">
                  <CircleDashed className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{selected.list.name}</span>
                </span>
              ) : (
                <TaskListIdentity list={selected.list} size="compact" />
              )}
              <ChevronDown className="text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto p-0">
            <MoveToListMenuContent
              projectId={projectId}
              resultsController={lists}
              selectedListRef={listId}
              autoFocusSearch
              showArchived={false}
              onMoveToList={pick}
              onAfterSelect={() => setMenuOpen(false)}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </ConfirmDialog>
  );
}
