"use client";

import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import type { Id } from "@/convex/_generated/dataModel";
import { useDialogWithData } from "@/hooks/ui/use-dialog";
import { parseProjectParams, useNavigationLocation } from "@/lib/navigation";
import { useCurrentProject } from "@/lib/routing/use-current-project";
import { deriveProjectRouteState } from "@/components/blocks/sidebar/nav-projects-route-state";
import { CreateTaskDialog } from "./create-task-dialog";

/** Where the new task goes when it is not the List on screen. */
export interface CreateTaskTarget {
  projectAlias: string;
  listRef?: string;
}

interface CreateTaskDialogContextValue {
  openCreateTaskDialog: (target?: CreateTaskTarget) => void;
}

const CreateTaskDialogContext =
  createContext<CreateTaskDialogContextValue | null>(null);

interface CreateTaskDialogProviderProps {
  children: ReactNode;
  organizationId: Id<"organizations">;
  organizationSlug: string;
  activeProjectAlias: string | null;
}

export function CreateTaskDialogProvider({
  children,
  organizationId,
  organizationSlug,
  activeProjectAlias,
}: CreateTaskDialogProviderProps) {
  const taskCreateDialog = useDialogWithData<CreateTaskTarget>();
  const target = taskCreateDialog.data;
  const { pathname, search } = useNavigationLocation();
  const { project } = useCurrentProject(organizationId, organizationSlug);
  const { activeSection } = deriveProjectRouteState(pathname, organizationSlug);
  // A task view without a `list` param shows the default view list; other pages show no List.
  const unnamedListRef = activeSection === "list" || activeSection === "kanban" ? project?.defaultViewList?.ref : undefined;
  const activeListRef = useMemo(() => {
    if (!activeProjectAlias) {
      return null;
    }

    const params = parseProjectParams(new URLSearchParams(search));
    return params.archived ? null : (params.list ?? unnamedListRef ?? null);
  }, [activeProjectAlias, search, unnamedListRef]);
  const value = useMemo(
    () => ({ openCreateTaskDialog: taskCreateDialog.open }),
    [taskCreateDialog.open]
  );

  return (
    <CreateTaskDialogContext.Provider value={value}>
      {children}
      <CreateTaskDialog
        dialog={taskCreateDialog}
        organizationId={organizationId}
        organizationSlug={organizationSlug}
        activeProjectAlias={target?.projectAlias ?? activeProjectAlias}
        activeListRef={target?.listRef ?? activeListRef}
      />
    </CreateTaskDialogContext.Provider>
  );
}

export function useCreateTaskDialog() {
  const context = useContext(CreateTaskDialogContext);
  if (!context) {
    throw new Error(
      "useCreateTaskDialog must be used within CreateTaskDialogProvider"
    );
  }

  return context;
}
