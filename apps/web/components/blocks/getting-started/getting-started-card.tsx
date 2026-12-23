"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { ArrowUpRight, X } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { useUserPreferences } from "@/lib/preferences/use-user-preferences";
import { GettingStartedDialog } from "./getting-started-dialog";
import { Harbor } from "./harbor";
import { useGettingStartedProject } from "./use-getting-started-project";

/** The sidebar card, for a user who created a project here and hasn't dismissed it. */
export function GettingStartedCard({ organizationId, organizationSlug }: { organizationId: Id<"organizations">; organizationSlug: string }) {
  const { gettingStartedVisible, dismissGettingStarted } = useUserPreferences();
  const user = useQuery(api.users.core.current, gettingStartedVisible ? {} : "skip");
  const projects = useQuery(api.projects.core.listByOrganization, gettingStartedVisible ? { organizationId } : "skip");
  const project = useGettingStartedProject(organizationId, organizationSlug);
  const [open, setOpen] = useState(false);

  const createdProject = Boolean(user && projects?.some((candidate) => candidate.createdBy === user._id));
  if (!gettingStartedVisible || !createdProject || !project) return null;

  return (
    <>
      <div className="relative mx-2 mb-1 group-data-[collapsible=icon]:hidden">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
          className="group/card edge-quiet block w-full cursor-pointer overflow-hidden rounded-xl border bg-card text-left hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Harbor />
          <span className="flex items-center justify-between px-3 pt-2 text-sm font-medium">
            Getting started
            <ArrowUpRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
          </span>
          <span className="block px-3 pt-1 pb-3 text-xs leading-4 text-muted-foreground">Invite your team and set up your tools</span>
        </button>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss Getting started"
          className="absolute top-1.5 right-1.5 cursor-pointer bg-background/85 shadow-sm hover:bg-background"
          onClick={() => void dismissGettingStarted()}
        >
          <X />
        </Button>
      </div>
      <GettingStartedDialog open={open} onOpenChange={setOpen} organizationSlug={organizationSlug} project={project} />
    </>
  );
}
