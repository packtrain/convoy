"use client";

import { useEffect } from "react";
import { projectTasksTarget } from "@/components/blocks/sidebar/nav-projects-route-state";
import { useAppAuth } from "@/lib/auth/hooks";
import { appRoute, useNavigation } from "@/lib/navigation";
import { useCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { recordLastPage, registerLeaveProjectPage, settleReopened } from "@/lib/routing/last-page";
import { useCurrentProject } from "@/lib/routing/use-current-project";

/** Remembers the page open in this project for its pin (docs/specs/project-pins.md#opening-a-pin). */
export function RecordLastPage() {
  const { userId } = useAppAuth();
  const { organizationId, organizationSlug, projectAlias } = useCurrentOrgProject();
  // The sidebar's own subscription.
  const { project } = useCurrentProject(organizationId, organizationSlug);
  const navigation = useNavigation();
  const { location } = navigation;

  useEffect(settleReopened, [location]);
  useEffect(() => {
    if (userId && project) recordLastPage(userId, { _id: project._id, alias: project.alias, organizationSlug }, location);
  }, [userId, project, organizationSlug, location]);
  useEffect(
    () =>
      registerLeaveProjectPage(() =>
        navigation.replace(project ? projectTasksTarget(organizationSlug, project) : appRoute.project(organizationSlug, projectAlias ?? ""))
      ),
    [navigation, organizationSlug, project, projectAlias]
  );
  return null;
}
