import { useMemo } from "react";

import type { AgentFormValues } from "./agent-form";

export function agentFormValuesToCreateFields(values: AgentFormValues) {
  return {
    name: values.name,
    description: values.description?.trim() || undefined,
    category: values.category?.trim() || undefined,
    prompt: values.prompt,
    appearance: values.appearance,
  };
}

export function agentFormValuesToUpdateFields(values: AgentFormValues) {
  return {
    name: values.name,
    description: values.description?.trim() || null,
    category: values.category?.trim() || null,
    prompt: values.prompt,
    appearance: values.appearance,
  };
}

type AgentFormSource = { name: string; description?: string; category?: string; prompt?: string; appearance: AgentFormValues["appearance"] };

/**
 * The form's values for a loaded agent, stable while those fields are: a live update that changes
 * none of them (a file save sets `locallyEdited` or bumps `version`) must not reset an unsaved draft.
 */
export function useAgentFormInitialValues(agent: AgentFormSource | null | undefined, empty: AgentFormValues): AgentFormValues {
  const key = agent
    ? JSON.stringify({
        name: agent.name,
        description: agent.description ?? "",
        category: agent.category ?? "",
        prompt: agent.prompt ?? "",
        appearance: agent.appearance,
      })
    : null;
  return useMemo(() => (key ? (JSON.parse(key) as AgentFormValues) : empty), [key, empty]);
}
