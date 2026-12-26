"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  buildSkillComposerItems,
  type SkillCatalogItem,
  type SlashCommandCatalogItem,
} from "@/lib/slash-commands/composer";

interface ComposerCatalogContextValue {
  organizationId: Id<"organizations">;
  projectId: Id<"projects">;
  catalog: Array<SlashCommandCatalogItem | SkillCatalogItem>;
  activate: () => void;
}

const ComposerCatalogContext = createContext<ComposerCatalogContextValue | null>(
  null
);

/**
 * Holds project-scoped `/` catalog subscriptions (`listComposerCatalog` and
 * `skills.listByProject`) above the thread workspace so switching threads
 * does not tear down and re-subscribe them. Stays dormant until a composer
 * first activates it (focus, `/`, or slash draft) so read-only thread opens
 * pay zero subscriptions (OS-3193).
 */
export function ComposerCatalogProvider({
  organizationId,
  projectId,
  children,
}: {
  organizationId: Id<"organizations">;
  projectId: Id<"projects">;
  children: ReactNode;
}) {
  const [activated, setActivated] = useState(false);
  const activate = useCallback(() => {
    setActivated(true);
  }, []);

  const slashCommands = useQuery(
    api.slashCommands.core.listComposerCatalog,
    activated ? { organizationId, projectId } : "skip"
  );
  const skills = useQuery(
    api.skills.core.listByProject,
    activated ? { projectId } : "skip"
  );
  const catalog = useMemo(
    () => [
      ...(slashCommands ?? []),
      ...buildSkillComposerItems(skills ?? []),
    ],
    [skills, slashCommands]
  );

  const value = useMemo<ComposerCatalogContextValue>(
    () => ({
      organizationId,
      projectId,
      catalog,
      activate,
    }),
    [activate, catalog, organizationId, projectId]
  );

  return (
    <ComposerCatalogContext.Provider value={value}>
      {children}
    </ComposerCatalogContext.Provider>
  );
}

export function useOptionalComposerCatalog() {
  return useContext(ComposerCatalogContext);
}
