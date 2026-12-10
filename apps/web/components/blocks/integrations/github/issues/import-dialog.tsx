"use client";

import { useRef, useState, type ReactNode } from "react";
import { useAction } from "convex/react";
import { ChevronRight, Link2, ListChecks, SquarePlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useActiveTaskListResults } from "@/components/blocks/project/task-lists/use-task-list-results";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ThreadTaskSelectorDialog } from "@/components/blocks/thread/thread-task-selector-dialog";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, href, type RouteTarget } from "@/lib/navigation";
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

/** Asks only for the List, the default preselected (docs/specs/github-issues.md#import-as-task); everything else comes from the issue. */
export function ImportIssuesDialog({
  projectId,
  issues,
  onClose,
  onImported,
}: {
  projectId: Id<"projects">;
  /** Open while set. */
  issues: ImportTarget[] | null;
  onClose: () => void;
  onImported?: () => void;
}) {
  const lists = useActiveTaskListResults(issues ? projectId : undefined).results;
  const importAsTasks = useAction(api.integrations.github.trackedIssues.importAsTasks);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const listId = picked ?? lists.find((list) => list.isDefault)?._id ?? lists[0]?._id;
  const count = issues?.length ?? 0;
  const close = () => {
    setPicked(null);
    onClose();
  };

  const run = async () => {
    if (!issues || !listId) return;
    setBusy(true);
    try {
      const { imported, tracked } = await importAsTasks({ projectId, listId, issues });
      const into = lists.find((list) => list._id === listId)?.name ?? "the List";
      const skipped = tracked.map((issue) => `#${issue.number} is already tracked as ${issue.refId}`).join(", ");
      const message =
        imported.length === 1 ? `Imported #${imported[0].number} as ${imported[0].refId}` : imported.length ? `Imported ${imported.length} issues into ${into}` : "Nothing to import";
      toast.success(message, skipped ? { description: skipped } : undefined);
      onImported?.();
      close();
    } catch (error) {
      toast.error("Could not import", { description: getErrorMessage(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open={issues !== null}
      onClose={() => !busy && close()}
      size="sm"
      title={count === 1 && issues ? `Import #${issues[0].number} as a task` : `Import ${count} issues as tasks`}
      description={`The title, body and labels come along; a label that names a task type sets the type. Convoy then posts a “Tracked in Convoy” comment on GitHub${count === 1 ? "" : " on each issue"}.`}
      // Lists still loading: nothing to import into yet.
      busy={busy || !listId}
      // Cancel waits for the import.
      disabled={busy}
      confirm={{ label: "Import", onClick: () => void run(), autoCloseOnClick: false }}
    >
      <div className="grid gap-1.5">
        <label className="text-xs font-medium text-muted-foreground" htmlFor="import-issues-list">
          List
        </label>
        <Select value={listId ?? ""} onValueChange={setPicked}>
          <SelectTrigger id="import-issues-list" className="w-full">
            <SelectValue placeholder="Loading Lists…" />
          </SelectTrigger>
          <SelectContent>
            {lists.map((list) => (
              <SelectItem key={list._id} value={list._id}>
                {list.name}
                {list.isDefault ? <span className="text-muted-foreground">Default</span> : null}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </ConfirmDialog>
  );
}
