"use client";

import { useState, type ReactNode } from "react";
import { useAction } from "convex/react";
import { ChevronRight, ListChecks, SquarePlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useActiveTaskListResults } from "@/components/blocks/project/task-lists/use-task-list-results";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IMPORT_MAX_ISSUES } from "@/convex/lib/contracts/github";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getErrorMessage } from "@/lib/errors";
import { AppLink, type RouteTarget } from "@/lib/navigation";

/** An issue to import, as the list and the reader know it. */
export type ImportTarget = { repositoryId: string; number: number };

/** The Tracked issue's task, as a ref and its page. */
export type TrackedTaskRef = { refId: string; href: RouteTarget };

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

/** Both ways a task meets an issue; Import only while the project tracks none (Link existing task comes next). */
export function IssueTasksMenu({ task, onImport, trigger }: { task: TrackedTaskRef | undefined; onImport: () => void; trigger: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {task ? (
          <DropdownMenuItem disabled>
            <ListChecks />
            Tracked as {task.refId}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onSelect={onImport}>
            <SquarePlus />
            Import as task
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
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
    const imported = [];
    const tracked = [];
    try {
      for (let at = 0; at < issues.length; at += IMPORT_MAX_ISSUES) {
        const result = await importAsTasks({ projectId, listId, issues: issues.slice(at, at + IMPORT_MAX_ISSUES) });
        imported.push(...result.imported);
        tracked.push(...result.tracked);
      }
      const into = lists.find((list) => list._id === listId)?.name ?? "the List";
      const skipped = tracked.map((issue) => `#${issue.number} is already tracked as ${issue.refId}`).join(", ");
      const message =
        imported.length === 1 ? `Imported #${imported[0].number} as ${imported[0].refId}` : imported.length ? `Imported ${imported.length} issues into ${into}` : "Nothing to import";
      toast.success(message, skipped ? { description: skipped } : undefined);
      onImported?.();
      close();
    } catch (error) {
      // Each issue commits on its own, so the ones before the failure are in.
      const landed = imported.length ? `Imported ${imported.length} ${imported.length === 1 ? "issue" : "issues"}, then failed: ` : "";
      toast.error("Could not import", { description: landed + getErrorMessage(error, "Try again.") });
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      open={issues !== null}
      onClose={() => !busy && close()}
      size="sm"
      title={count === 1 ? "Import as task" : `Import ${count} issues as tasks`}
      description="The title, body and labels come along; a label that names a task type sets the type."
      // Lists still loading: nothing to import into yet.
      busy={busy || !listId}
      // Cancel waits for the import.
      disabled={busy}
      confirm={{ label: "Import", onClick: () => void run(), autoCloseOnClick: false }}
    >
      <Select value={listId ?? ""} onValueChange={setPicked}>
        <SelectTrigger aria-label="List" className="w-full">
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
    </ConfirmDialog>
  );
}
