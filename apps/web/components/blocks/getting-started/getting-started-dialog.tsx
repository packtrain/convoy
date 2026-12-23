"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Bot, ChevronRight, Columns3, Github, Laptop, ListTree, Repeat, UserPlus, Zap, type LucideIcon } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { UserSettingsDialog, type UserSettingsSectionId } from "@/components/blocks/user/settings";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { buildSetupGroups, resolveGithubSetup, type SetupAction, type SetupActionId, type SetupGroup } from "@/lib/getting-started/actions";
import { AppLink, parseProjectParams, useNavigationLocation, useRouteParams } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { Harbor } from "./harbor";
import type { GettingStartedProject } from "./use-getting-started-project";

const ICONS: Record<SetupActionId, LucideIcon> = {
  invite: UserPlus,
  machine: Laptop,
  github: Github,
  agent: Bot,
  automation: Zap,
  sections: ListTree,
  board: Columns3,
  repeat: Repeat,
};

interface GettingStartedDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationSlug: string;
  project: GettingStartedProject;
}

/** The setup popup. Every action closes it and opens the page that completes the action. */
export function GettingStartedDialog({ open, onOpenChange, organizationSlug, project }: GettingStartedDialogProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSectionId>("environments");
  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="top-auto bottom-(--mobile-nav-clearance) left-3 block max-h-[calc(100dvh-var(--mobile-nav-clearance)-1rem)] w-[calc(100vw-1.5rem)] max-w-[490px] origin-bottom-left translate-x-0 translate-y-0 overflow-y-auto p-0 shadow-2xl sm:max-w-[490px] md:bottom-16 md:max-h-[calc(100dvh-5rem)]"
          closeButtonClassName="cursor-pointer bg-background/85 shadow-sm hover:bg-background"
        >
          {/* Mounted only while open, so a closed popup subscribes to nothing. */}
          <SetupGuide
            organizationSlug={organizationSlug}
            project={project}
            onClose={() => onOpenChange(false)}
            onOpenEnvironments={() => {
              setSettingsSection("environments");
              setSettingsOpen(true);
            }}
          />
        </DialogContent>
      </Dialog>
      <UserSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} section={settingsSection} onSectionChange={setSettingsSection} />
    </>
  );
}

function SetupGuide({
  organizationSlug,
  project,
  onClose,
  onOpenEnvironments,
}: {
  organizationSlug: string;
  project: GettingStartedProject;
  onClose: () => void;
  onOpenEnvironments: () => void;
}) {
  const { projectAlias } = useRouteParams<{ projectAlias?: string }>();
  const { search } = useNavigationLocation();
  const profiles = useQuery(api.cli.profiles.listByProject, { projectId: project._id });
  const github = useQuery(api.integrations.github.core.get, { projectId: project._id });
  const accounts = useQuery(api.integrations.github.accounts.listMine, {});
  const loading = profiles === undefined || github === undefined || accounts === undefined;

  const view = projectAlias === project.alias ? parseProjectParams(new URLSearchParams(search)) : null;
  const account = accounts?.organizations.find(({ organizationId }) => organizationId === project.organizationId)?.account;
  const groups = buildSetupGroups({
    organizationSlug,
    projectAlias: project.alias,
    role: project.myRole,
    listRef: view?.archived ? null : (view?.list ?? null),
    setup: { hasMachine: Boolean(profiles?.length), github: loading ? null : resolveGithubSetup(github, account?.status) },
  });
  const [selected, setSelected] = useState<SetupGroup["title"] | null>(null);
  const index = Math.max(0, groups.findIndex(({ title }) => title === selected));
  const group = groups[index];

  return (
    <>
      <Harbor group={index} />
      <div className="px-5 pt-5 sm:px-7">
        <DialogTitle className="text-xl leading-tight font-semibold">Getting started</DialogTitle>
        <DialogDescription className="mt-1.5">What would you like to do in {project.name}?</DialogDescription>
        <div role="group" aria-label="Explore by goal" className="mt-3 flex gap-6 border-b">
          {groups.map(({ title }) => (
            <button
              key={title}
              type="button"
              aria-pressed={title === group.title}
              className="cursor-pointer border-b-2 border-transparent py-2.5 text-sm font-medium text-muted-foreground hover:text-foreground aria-pressed:border-current aria-pressed:text-foreground"
              onClick={() => setSelected(title)}
            >
              {title}
            </button>
          ))}
        </div>
      </div>
      <div className="grid min-h-60 content-start gap-1 px-2 py-3 sm:px-4">
        {loading && group.title === "Set up"
          ? [0, 1, 2].map((row) => <ActionSkeleton key={row} />)
          : group.actions.map((action) => (
              <ActionRow
                key={action.id}
                action={action}
                onSelect={() => {
                  onClose();
                  if (action.target === "environments") onOpenEnvironments();
                }}
              />
            ))}
      </div>
    </>
  );
}

const ROW_CLASS = "flex w-full items-start gap-3 rounded-xl p-3 text-left";

function ActionRow({ action, onSelect }: { action: SetupAction; onSelect: () => void }) {
  const Icon = ICONS[action.id];
  const className = cn(ROW_CLASS, "group cursor-pointer hover:bg-muted focus-visible:bg-muted focus-visible:outline-2 focus-visible:outline-ring");
  const content = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-xl border bg-background shadow-xs">
        <Icon className="size-4.5" strokeWidth={1.6} aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{action.title}</span>
        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{action.description}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 self-center text-muted-foreground" aria-hidden="true" />
    </>
  );
  return action.target === "environments" ? (
    <button type="button" className={className} onClick={onSelect}>
      {content}
    </button>
  ) : (
    <AppLink href={action.target} className={className} onClick={onSelect}>
      {content}
    </AppLink>
  );
}

function ActionSkeleton() {
  return (
    <div className={ROW_CLASS} aria-label="Loading setup actions">
      <Skeleton className="size-10 shrink-0 rounded-xl" />
      <span className="min-w-0 flex-1">
        <Skeleton className="my-0.5 h-4 w-36" />
        <Skeleton className="mt-1.5 h-3 w-56 max-w-full" />
      </span>
    </div>
  );
}
