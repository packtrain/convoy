"use client";

import { useRef, useState, type ReactNode } from "react";
import { useConvex, useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { createPersistedTaskListKey } from "@/convex/lib/contracts/taskListKeys";
import { useProjectPermissions } from "@/lib/authz/use-project-permissions";
import { showConvexErrorToast } from "@/lib/errors";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import { ConfirmDialog } from "@/components/ui/dialog";
import {
  SYSTEM_TASK_LISTS,
  type SystemTaskListKey,
} from "@/lib/task-lists/system-lists";
import type { TaskListRowActions } from "./task-list-actions-menu";
import { TaskListFormDialog } from "./task-list-form-dialog";
import type { TaskListItem } from "./task-list-types";

// Pin actions for system (virtual) Lists like Backlog. Present only for users
// with the list:pin permission, mirroring `TaskListRowActions.onPin/onUnpin`.
export interface TaskListSystemActions {
  onPin?: (key: SystemTaskListKey) => void;
  onUnpin?: (key: SystemTaskListKey) => void;
}

interface UseTaskListActionsOptions {
  projectId?: Id<"projects">;
}

interface UseTaskListActionsResult {
  canManageLists: boolean;
  // Undefined without list:manage, so a viewer gets no row menu at all.
  rowActions: TaskListRowActions | undefined;
  // Pin/unpin handlers for system Lists (Backlog). Separate from rowActions
  // because system Lists are keyed by project + key, not a List id.
  systemActions: TaskListSystemActions;
  // Render once alongside the rows that use `rowActions` (edit form dialog +
  // archive/default/delete confirmations).
  dialogs: ReactNode;
}

function systemListName(key: SystemTaskListKey): string {
  return SYSTEM_TASK_LISTS.find((list) => list.key === key)?.name ?? "List";
}

const NAMED_AUTOMATIONS = 3;

type ListUse = NonNullable<FunctionReturnType<typeof api.automations.core.listUsingList>>;
type UsedAutomation = ListUse["createTask"][number];
/** The Automations read for the open dialog; `opening` tells a late read from an earlier opening apart. */
type UsedBy = { opening: number; listId: Id<"taskLists"> } & ({ state: "loading" | "failed" } | { state: "done"; use: ListUse | null });

/** What archiving or deleting the List does to the Automations that use it, each name linked (docs/specs/automations.md#a-list-an-automation-uses-is-archived-or-deleted). */
function AutomationsWarnings({ use, deleting, onFollow }: { use: ListUse; deleting: boolean; onFollow: () => void }) {
  const { organizationSlug } = useRouteParams<{ organizationSlug: string }>();
  /** "A, B, C, and 2 more", with each shown name a link. */
  const names = (used: readonly UsedAutomation[]) => {
    const shown = used.slice(0, NAMED_AUTOMATIONS);
    const more = used.length - shown.length;
    let index = 0;
    return new Intl.ListFormat("en").formatToParts([...shown.map((automation) => automation.name), ...(more > 0 ? [`${more} more`] : [])]).map((part, key) => {
      const automation = part.type === "element" ? shown[index++] : undefined;
      return automation ? (
        <AppLink key={key} href={appRoute.projectAutomationDetail(organizationSlug, use.projectAlias, automation.id)} onClick={onFollow} className="underline underline-offset-2 hover:text-foreground">
          {automation.name}
        </AppLink>
      ) : (
        part.value
      );
    });
  };
  const { createTask, condition } = use;
  const one = (used: readonly UsedAutomation[]) => used.length === 1;
  return (
    <>
      {createTask.length ? (
        <p className="pt-2 text-sm text-warning">
          {names(createTask)}
          {one(createTask) ? " creates its tasks in this List. It'll skip its runs until you pick another List." : " create their tasks in this List. They'll skip their runs until you pick another List."}
        </p>
      ) : null}
      {condition.length ? (
        <p className="pt-2 text-sm text-warning">
          {names(condition)}
          {` ${one(condition) ? "matches" : "match"} tasks in this List. `}
          {deleting ? `${one(condition) ? "It'll" : "They'll"} no longer match tasks from it once it's deleted.` : "No new task will land in it."}
        </p>
      ) : null}
    </>
  );
}

// Canonical handlers and dialogs behind the task List `...` actions menu.
// Reused by List management surfaces and sidebar pinned List items.
export function useTaskListActions({
  projectId,
}: UseTaskListActionsOptions): UseTaskListActionsResult {
  const setDefaultList = useMutation(api.tasks.lists.setDefault);
  const archiveList = useMutation(api.tasks.lists.archive);
  const unarchiveList = useMutation(api.tasks.lists.unarchive);
  const removeList = useMutation(api.tasks.lists.remove);
  const pinList = useMutation(api.tasks.lists.pin);
  const unpinList = useMutation(api.tasks.lists.unpin);
  const pinSystemList = useMutation(api.tasks.lists.pinSystemList);
  const unpinSystemList = useMutation(api.tasks.lists.unpinSystemList);
  const { canManageLists, canPinLists } = useProjectPermissions(projectId ?? null);
  const [editList, setEditList] = useState<TaskListItem | null>(null);
  const [archiveConfirmList, setArchiveConfirmList] = useState<TaskListItem | null>(null);
  const [isArchiving, setIsArchiving] = useState(false);
  const [defaultConfirmList, setDefaultConfirmList] = useState<TaskListItem | null>(null);
  const [isSettingDefault, setIsSettingDefault] = useState(false);
  const [deleteList, setDeleteList] = useState<TaskListItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const convex = useConvex();
  const [usedBy, setUsedBy] = useState<UsedBy | null>(null);
  const openings = useRef(0);

  // One read as the archive or delete dialog opens, not a subscription. Only the newest opening's read lands.
  const readUsedBy = async (list: TaskListItem) => {
    const opening = ++openings.current;
    setUsedBy({ opening, listId: list._id, state: "loading" });
    let next: UsedBy;
    try {
      const use = await convex.query(api.automations.core.listUsingList, { projectId: list.projectId, listKey: createPersistedTaskListKey(list._id) });
      next = { opening, listId: list._id, state: "done", use };
    } catch {
      next = { opening, listId: list._id, state: "failed" };
    }
    if (opening === openings.current) setUsedBy(next);
  };
  const usedByFor = (list: TaskListItem | null) => (list && usedBy?.opening === openings.current && usedBy.listId === list._id ? usedBy : null);
  const usedByWarning = (list: TaskListItem | null, deleting: boolean) => {
    const current = usedByFor(list);
    if (!current) return null;
    if (current.state === "done") {
      return current.use ? <AutomationsWarnings use={current.use} deleting={deleting} onFollow={closeUsedByDialogs} /> : null;
    }
    return current.state === "loading" ? (
      <p className="pt-2 text-sm text-muted-foreground">Checking which automations use this List…</p>
    ) : (
      <p className="pt-2 text-sm text-warning">{"Couldn't check which automations use this List."}</p>
    );
  };
  // A link leaves the page, but the sidebar's dialog would stay open over the next one.
  const closeUsedByDialogs = () => {
    setArchiveConfirmList(null);
    setDeleteList(null);
  };
  // Confirming waits for the read, so nobody deletes a List before seeing who uses it.
  const checkingUsedBy = (list: TaskListItem | null) => usedByFor(list)?.state === "loading";

  const handleArchive = async () => {
    if (!archiveConfirmList) {
      return;
    }

    setIsArchiving(true);
    try {
      await archiveList({ id: archiveConfirmList._id });
      toast.success("List archived");
      setArchiveConfirmList(null);
    } catch (error) {
      showConvexErrorToast(error, "Failed to archive list");
    } finally {
      setIsArchiving(false);
    }
  };

  const handleUnarchive = async (list: TaskListItem) => {
    try {
      await unarchiveList({ id: list._id });
      toast.success("List unarchived");
    } catch (error) {
      showConvexErrorToast(error, "Failed to unarchive list");
    }
  };

  const handleSetDefault = async () => {
    if (!defaultConfirmList) {
      return;
    }

    setIsSettingDefault(true);
    try {
      await setDefaultList({ id: defaultConfirmList._id });
      toast.success(`"${defaultConfirmList.name}" is now the default list`);
      setDefaultConfirmList(null);
    } catch (error) {
      showConvexErrorToast(error, "Failed to update default list");
    } finally {
      setIsSettingDefault(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteList) {
      return;
    }

    setIsDeleting(true);
    try {
      await removeList({ id: deleteList._id });
      toast.success("List deleted");
      setDeleteList(null);
    } catch (error) {
      showConvexErrorToast(error, "Failed to delete list");
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePin = async (list: TaskListItem) => {
    try {
      await pinList({ id: list._id });
      toast.success(`"${list.name}" pinned to sidebar`);
    } catch (error) {
      showConvexErrorToast(error, "Failed to pin list");
    }
  };

  const handleUnpin = async (list: TaskListItem) => {
    try {
      await unpinList({ id: list._id });
      toast.success(`"${list.name}" unpinned from sidebar`);
    } catch (error) {
      showConvexErrorToast(error, "Failed to unpin list");
    }
  };

  const handlePinSystem = async (key: SystemTaskListKey) => {
    if (!projectId) {
      return;
    }
    const name = systemListName(key);
    try {
      await pinSystemList({ projectId, key });
      toast.success(`"${name}" pinned to sidebar`);
    } catch (error) {
      showConvexErrorToast(error, "Failed to pin list");
    }
  };

  const handleUnpinSystem = async (key: SystemTaskListKey) => {
    if (!projectId) {
      return;
    }
    const name = systemListName(key);
    try {
      await unpinSystemList({ projectId, key });
      toast.success(`"${name}" unpinned from sidebar`);
    } catch (error) {
      showConvexErrorToast(error, "Failed to unpin list");
    }
  };

  // Losing List access mid-session closes whatever is open, so nothing submits.
  if (!canManageLists && (editList || archiveConfirmList || defaultConfirmList || deleteList)) {
    setEditList(null);
    setArchiveConfirmList(null);
    setDefaultConfirmList(null);
    setDeleteList(null);
  }

  const rowActions: TaskListRowActions | undefined = canManageLists
    ? {
        onEdit: setEditList,
        onSetDefault: setDefaultConfirmList,
        ...(canPinLists ? { onPin: handlePin, onUnpin: handleUnpin } : {}),
        onArchive: (list) => {
          setArchiveConfirmList(list);
          void readUsedBy(list);
        },
        onUnarchive: handleUnarchive,
        onDelete: (list) => {
          setDeleteList(list);
          void readUsedBy(list);
        },
      }
    : undefined;

  const systemActions: TaskListSystemActions =
    canPinLists && projectId
      ? { onPin: handlePinSystem, onUnpin: handleUnpinSystem }
      : {};

  const dialogs = (
    <>
      {projectId ? (
        <TaskListFormDialog
          projectId={projectId}
          list={editList}
          open={editList !== null}
          onOpenChange={(open) => {
            if (!open) {
              setEditList(null);
            }
          }}
        />
      ) : null}

      <ConfirmDialog
        open={Boolean(archiveConfirmList)}
        title="Archive list"
        text={
          archiveConfirmList
            ? `Archive "${archiveConfirmList.name}"? It will be hidden from the header dropdown and can be restored from settings.`
            : undefined
        }
        onClose={() => setArchiveConfirmList(null)}
        busy={isArchiving}
        confirm={{
          label: "Archive",
          autoCloseOnClick: false,
          disabled: checkingUsedBy(archiveConfirmList),
          onClick: handleArchive,
        }}
      >
        {usedByWarning(archiveConfirmList, false)}
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(defaultConfirmList)}
        title="Set default list"
        text={
          defaultConfirmList
            ? `"${defaultConfirmList.name}" will become the default list. New active tasks without an explicit list will be created there, and the default header view will show tasks from "${defaultConfirmList.name}". Existing tasks will not move.`
            : undefined
        }
        onClose={() => setDefaultConfirmList(null)}
        busy={isSettingDefault}
        confirm={{
          label: "Set as default",
          autoCloseOnClick: false,
          onClick: handleSetDefault,
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteList)}
        title="Delete list"
        text={
          deleteList ? `Delete "${deleteList.name}"? This cannot be undone.` : undefined
        }
        onClose={() => setDeleteList(null)}
        busy={isDeleting}
        confirm={{
          label: "Delete",
          variant: "destructive",
          autoCloseOnClick: false,
          disabled: checkingUsedBy(deleteList),
          onClick: handleDelete,
        }}
      >
        {usedByWarning(deleteList, true)}
      </ConfirmDialog>
    </>
  );

  return { canManageLists, rowActions, systemActions, dialogs };
}
