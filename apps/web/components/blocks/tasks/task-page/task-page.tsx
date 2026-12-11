"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { NotFoundState } from "@/components/blocks/not-found-state";
import { AgentAutomationProvider } from "@/components/blocks/tasks/agent-automation/agent-automation-provider";
import { TaskDetailSidebar, type TaskOperations } from "@/components/blocks/tasks/task-detail-sidebar";
import { useAppConvexAuth } from "@/lib/auth/hooks";
import { AppLink, appRoute, useNavigation, useRouteParams, withTaskList } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { useTasks } from "@/lib/tasks/hooks/use-tasks";
import { useTaskUndoActions } from "@/lib/tasks/hooks/use-task-undo-actions";
import { getAllowedTaskStatuses } from "@/lib/tasks/status-policy";
import { getHiddenTaskTableColumns } from "@/lib/tasks/task-table-columns";
import { TaskPageSkeleton } from "./task-page-skeleton";

type TaskPageParams = { organizationSlug: string; projectAlias: string; taskRef: string };

/** One task, its parent and its subtasks, with no List loaded (docs/specs/task-page.md). */
export function TaskPage() {
  const params = useRouteParams<TaskPageParams>();
  // An ancestor of this page's useTasks, so delegating from here starts automation (OS-1094).
  return (
    <AgentAutomationProvider organizationSlug={params.organizationSlug} projectAlias={params.projectAlias}>
      <TaskPageContent {...params} />
    </AgentAutomationProvider>
  );
}

function TaskPageContent({ organizationSlug, projectAlias, taskRef }: TaskPageParams) {
  const ref = taskRef.toUpperCase();
  const { organizationId } = useCurrentOrgProject();
  const { isAuthenticated } = useAppConvexAuth();
  const navigation = useNavigation();
  const project = useQuery(api.projects.core.getByAlias, isAuthenticated ? { organizationId, alias: projectAlias } : "skip");
  const currentUser = useQuery(api.users.core.current);
  // getSubtree follows the task's own archive state, so "active" only picks the optimistic semantics:
  // archiving a row drops it, unarchiving keeps it.
  const tasks = useTasks(project?._id, "active", "all", null, ref);
  const task = tasks.tasks.find((candidate) => candidate.refId === ref);
  const artifactId = new URLSearchParams(navigation.location.search).get("artifact");

  const { executeArchiveWithUndo, executeDeleteWithUndo } = useTaskUndoActions({
    restoreTask: tasks.restoreTask,
    bulkUnarchive: tasks.bulkUnarchive,
  });
  // Deleting or archiving this page's task replaces it with its List; the undo toast stays.
  // `leaving` keeps the optimistic removal from flashing "Task not found" until the List commits.
  const [leaving, setLeaving] = useState(false);
  const leaveIfOwn = useCallback(
    (ids: string[]) => {
      if (!task || !ids.includes(task._id)) return;
      setLeaving(true);
      navigation.replace(withTaskList(appRoute.project(organizationSlug, projectAlias).pathname, task));
    },
    [navigation, organizationSlug, projectAlias, task]
  );
  const taskOperations: TaskOperations = {
    ...tasks,
    deleteTask: (id) => {
      leaveIfOwn([id]);
      executeDeleteWithUndo(() => tasks.deleteTask(id), "Failed to delete task", tasks.tasks.find((row) => row._id === id)?.name);
    },
    bulkArchive: (ids) => {
      leaveIfOwn(ids);
      executeArchiveWithUndo(() => tasks.bulkArchive(ids), "Failed to archive tasks");
    },
    bulkDelete: (ids) => {
      leaveIfOwn(ids);
      executeDeleteWithUndo(() => tasks.bulkDelete(ids), "Failed to delete tasks");
    },
  };

  const openTask = useCallback(
    (clientId: string) => {
      const target = tasks.tasks.find((candidate) => candidate.clientId === clientId);
      if (target) navigation.push(appRoute.task(organizationSlug, target.refId));
    },
    [navigation, organizationSlug, tasks.tasks]
  );
  const selectArtifact = useCallback(
    (nextArtifactId: string | null) => navigation.push(appRoute.task(organizationSlug, ref, nextArtifactId)),
    [navigation, organizationSlug, ref]
  );
  const taskName = task?.name;
  // The route's metadata only knows the ref; tabs of task pages need the name.
  useEffect(() => {
    if (taskName) document.title = `${ref} ${taskName} · Convoy`;
  }, [ref, taskName]);
  const getTaskHref = useCallback((target: { refId: string }) => appRoute.task(organizationSlug, target.refId), [organizationSlug]);
  const allowedStatuses = useMemo(() => getAllowedTaskStatuses(project), [project]);
  const hiddenTaskTableColumns = useMemo(() => getHiddenTaskTableColumns(project?.hiddenTaskTableColumns), [project?.hiddenTaskTableColumns]);

  if (leaving) {
    return <TaskPageSkeleton />;
  }
  if (project === null || (project && !tasks.isLoading && !task)) {
    return (
      <main className="flex h-svh flex-col">
        <NotFoundState
          title={`Task ${ref} not found`}
          action={
            <Button variant="secondary" asChild>
              <AppLink href={appRoute.project(organizationSlug, projectAlias)}>Back to tasks</AppLink>
            </Button>
          }
        />
      </main>
    );
  }
  if (!project || !task) {
    return <TaskPageSkeleton />;
  }

  return (
    <main className="flex h-svh min-h-0 flex-col bg-background text-foreground">
      {/* Keyed so each task page starts at the top with fresh focus. */}
      <TaskDetailSidebar
        key={task._id}
        layout="page"
        getTaskHref={getTaskHref}
        task={task}
        onClose={() => navigation.push(withTaskList(appRoute.project(organizationSlug, projectAlias).pathname, task))}
        projectId={project._id}
        organizationSlug={organizationSlug}
        projectAlias={projectAlias}
        allowedStatuses={allowedStatuses}
        hiddenTaskTableColumns={hiddenTaskTableColumns}
        allTasks={tasks.tasks}
        taskOperations={taskOperations}
        inputRefs={tasks.inputRefs}
        focusInput={tasks.focusInput}
        currentUserId={currentUser?._id ? String(currentUser._id) : undefined}
        onOpenSubtask={openTask}
        onInviteClick={() => navigation.push(appRoute.projectSettings(organizationSlug, projectAlias, "members"))}
        onAddAgentClick={() => navigation.push(appRoute.projectSettings(organizationSlug, projectAlias, "agents"))}
        selectedArtifactId={artifactId}
        onSelectArtifact={selectArtifact}
        onClearArtifactSelection={() => selectArtifact(null)}
        artifactPanelWidthCss="50%"
      />
    </main>
  );
}
