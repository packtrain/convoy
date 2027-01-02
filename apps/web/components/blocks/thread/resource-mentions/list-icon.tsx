"use client";

import { TaskListIcon } from "@/components/blocks/project/task-lists/task-list-identity";
import { useOptionalCurrentOrgProject, type CurrentOrgProjectRoute } from "@/lib/routing/current-org-project-context";
import { useCurrentProject } from "@/lib/routing/use-current-project";
import { toResourceItems, useResourceLists } from "./use-resource-mentions";

interface ListMentionIconProps {
  id: string;
  className?: string;
}

/** A mentioned List's icon. The link has no color, so it comes from the current project's subscribed Lists, else the circle is neutral. */
export function ListMentionIcon(props: ListMentionIconProps) {
  const route = useOptionalCurrentOrgProject();
  return route ? <ProjectListIcon {...props} route={route} /> : <TaskListIcon {...props} />;
}

function ProjectListIcon({ route, ...props }: ListMentionIconProps & { route: CurrentOrgProjectRoute }) {
  const { project } = useCurrentProject(route.organizationId, route.organizationSlug);
  const { list: rows } = useResourceLists(project?._id, "list");
  const color = Array.isArray(rows) ? toResourceItems("list", rows).find((item) => item.id === props.id)?.color : undefined;
  return <TaskListIcon {...props} color={color} />;
}
