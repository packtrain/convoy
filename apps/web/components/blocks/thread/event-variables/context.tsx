"use client";

import { createContext, useContext } from "react";
import type { EventVariable } from "@/convex/lib/contracts/eventVariables";
import type { VariableSource } from "@/convex/lib/contracts/integrations";

export interface EventVariablesValue {
  variables: readonly EventVariable[];
  /** The connection's event, with the service's name for the menu's heading. */
  source?: VariableSource & { service: string };
}

const EventVariablesContext = createContext<EventVariablesValue | null>(null);

/** Gives the editors inside it the `{{` menu and named variables (docs/specs/automations.md#variables). Without it, `{{` is plain text. */
export const EventVariablesProvider = EventVariablesContext.Provider;
export const useEventVariables = () => useContext(EventVariablesContext);
