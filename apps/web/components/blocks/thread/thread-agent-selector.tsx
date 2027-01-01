"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import { Bot, ChevronDown, Plus } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import {
  ModelSelectorDropdown,
  ModelSelectorDropdownAction,
  ModelSelectorDropdownContent,
  ModelSelectorDropdownEmpty,
  ModelSelectorDropdownGroup,
  ModelSelectorDropdownInput,
  ModelSelectorDropdownItem,
  ModelSelectorDropdownList,
  ModelSelectorDropdownName,
  ModelSelectorDropdownTrigger,
} from "@/components/ai-elements/model-selector-dropdown";
import { AgentAvatar } from "@/components/blocks/agents/agent-avatar";
import { sortAgentsByName } from "@/components/blocks/agents/agent-list-utils";
import { Button } from "@/components/ui/button";
import { appRoute, useNavigation } from "@/lib/navigation";
import { useOptionalCurrentOrgProject } from "@/lib/routing/current-org-project-context";
import { cn } from "@/lib/utils";

export interface ThreadAgentSelectorAgent {
  _id: string;
  name: string;
  appearance: { color: string };
  /** The `@@` menu shows these; the selector doesn't. */
  description?: string;
  createdAt?: number;
}

interface ThreadAgentSelectorProps {
  /** The project "New agent…" creates in; without it the row is left out. */
  projectId?: Id<"projects">;
  agents: ThreadAgentSelectorAgent[];
  /** Selected Project agent id; undefined = "No agent". */
  value: string | undefined;
  onChange: (projectAgentId: string | undefined) => void;
  disabled?: boolean;
  /**
   * Assignment automation (OS-1138): the agent is fixed by the flow — render
   * the bound agent normally (no muted disabled styling) but never open the
   * menu or fire onChange. Same pattern as the locked attached task.
   */
  locked?: boolean;
}

const NO_AGENT_LABEL = "No agent";
const UNKNOWN_AGENT_LABEL = "Unknown agent";
const NO_AGENT_ROW = "none";

/**
 * Agent selector for new-thread composers (OS-1138): "No agent" plus the project's active
 * Project agents. Selection binds the agent to the created thread; an automation config
 * also defaults the other pills (in the draft flow, not here). Never renders on
 * follow-up composers — the binding is immutable after creation — and hides when the
 * project has no active agents and nothing is selected. A value naming a deleted agent
 * keeps the selector ("Unknown agent") so it stays clearable.
 */
export function ThreadAgentSelector({
  projectId,
  agents,
  value,
  onChange,
  disabled = false,
  locked = false,
}: ThreadAgentSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const interactive = !disabled && !locked;

  if (agents.length === 0 && value === undefined) {
    return null;
  }

  const matches = (name: string) => name.toLowerCase().includes(search.trim().toLowerCase());
  const changeOpen = (nextOpen: boolean) => {
    setOpen(nextOpen && interactive);
    setSearch("");
  };
  const pick = (projectAgentId: string | undefined) => {
    onChange(projectAgentId);
    changeOpen(false);
  };
  const selectedAgent = value
    ? agents.find((agent) => agent._id === value)
    : undefined;
  const triggerLabel = selectedAgent?.name ?? (value !== undefined ? UNKNOWN_AGENT_LABEL : NO_AGENT_LABEL);

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "min-w-0 shrink gap-2",
        interactive ? "cursor-pointer" : "cursor-default",
        disabled && "text-muted-foreground/80"
      )}
      aria-disabled={disabled || locked}
      aria-label={`Agent: ${triggerLabel}`}
      title={triggerLabel}
    >
      {selectedAgent ? (
        <AgentAvatar
          name={selectedAgent.name}
          color={selectedAgent.appearance.color}
          size="xs"
          className="size-4"
        />
      ) : (
        <Bot className="size-4 text-muted-foreground" />
      )}
      {/* Icon-only without an agent and in a narrow composer bar; the title/aria-label carry the value. */}
      {value !== undefined && (
        <span className={cn("hidden min-w-0 max-w-32 truncate", selectedAgent ? "@md/composer-bar:inline" : "text-muted-foreground @2xl/composer-bar:inline")}>
          {triggerLabel}
        </span>
      )}
      {!locked && <ChevronDown className="hidden size-3 opacity-50 @2xl/composer-bar:block" />}
    </Button>
  );

  return (
    <ModelSelectorDropdown modal={false} open={open && interactive} onOpenChange={changeOpen}>
      <ModelSelectorDropdownTrigger asChild>{trigger}</ModelSelectorDropdownTrigger>
      {/* Filtered here: cmdk would also match the ids that keep same-named agents apart. */}
      <ModelSelectorDropdownContent sheetTitle="Agent" defaultHighlight={value ?? NO_AGENT_ROW} shouldFilter={false}>
        <ModelSelectorDropdownInput placeholder="Search agents..." value={search} onValueChange={setSearch} />
        <ModelSelectorDropdownList className="pt-1">
          <ModelSelectorDropdownEmpty>Nothing found.</ModelSelectorDropdownEmpty>
          <ModelSelectorDropdownGroup>
            {matches(NO_AGENT_LABEL) && (
              <ModelSelectorDropdownItem value={NO_AGENT_ROW} onSelect={() => pick(undefined)} data-checked={value === undefined || undefined}>
                <Bot className="text-muted-foreground" />
                <ModelSelectorDropdownName>{NO_AGENT_LABEL}</ModelSelectorDropdownName>
              </ModelSelectorDropdownItem>
            )}
            {sortAgentsByName(agents.filter((agent) => matches(agent.name))).map((agent) => (
              <ModelSelectorDropdownItem key={agent._id} value={agent._id} onSelect={() => pick(agent._id)} data-checked={value === agent._id || undefined}>
                <AgentAvatar name={agent.name} color={agent.appearance.color} size="xs" className="size-4 shrink-0" />
                <ModelSelectorDropdownName>{agent.name}</ModelSelectorDropdownName>
              </ModelSelectorDropdownItem>
            ))}
          </ModelSelectorDropdownGroup>
        </ModelSelectorDropdownList>
        {projectId && <NewAgentAction projectId={projectId} onOpen={() => changeOpen(false)} />}
      </ModelSelectorDropdownContent>
    </ModelSelectorDropdown>
  );
}

/** Mounted only while the menu is open. The sidebar already holds the project list, so this adds no read. */
function NewAgentAction({ projectId, onOpen }: { projectId: Id<"projects">; onOpen: () => void }) {
  const navigation = useNavigation();
  const route = useOptionalCurrentOrgProject();
  const projects = useQuery(api.projects.core.listByOrganization, route ? { organizationId: route.organizationId } : "skip");
  const alias = projects?.find((project) => project._id === projectId)?.alias;
  if (!route || !alias) return null;
  return (
    <ModelSelectorDropdownAction
      onClick={() => {
        onOpen();
        navigation.push(appRoute.projectAgentNew(route.organizationSlug, alias));
      }}
    >
      <Plus aria-hidden /> New agent…
    </ModelSelectorDropdownAction>
  );
}
