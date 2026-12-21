import AmpIcon from "@/components/icons/amp";
import CodeRabbitIcon from "@/components/icons/coderabbit";
import DroidIcon from "@/components/icons/droid";
import GeminiColorIcon from "@/components/icons/gemini-color";
import { createElement, type ReactNode } from "react";
import type { DevSettingId } from "@/lib/dev-mode/constants";
import {
  CLI_RUNTIME_LABELS,
  getCliModelOption as getCliModelOptionFromBackend,
  getCliModelOptions as getCliModelOptionsFromBackend,
  getCliTriggerLabel as getCliTriggerLabelFromBackend,
  getSupportedCliTypes,
  isCliType,
} from "@/convex/cli/lib/runtimes/registry";
import type {
  CliRuntimeEffortOption,
  CliRuntimeModelOption,
} from "@/convex/cli/lib/runtimes/contracts";
import type { CliRuntimeEffortContext } from "@/convex/cli/lib/runtimes/registry";
import {
  claudeCodeRuntimeUi,
  DEFAULT_CLAUDE_CODE_MODEL,
} from "./claude-code";
import type {
  AvailableCliInfo,
  CliIconComponent,
  CliKeyType,
  CliProviderNotice,
  CliModel,
  CliModelGroup,
  CliModeDefinition,
  CliRuntimeUiDefinition,
  CliTypeSlug,
} from "./contracts";
import { antigravityRuntimeUi } from "./antigravity";
import { codexRuntimeUi } from "./codex";
import { cursorRuntimeUi } from "./cursor";
import { githubCopilotRuntimeUi } from "./github-copilot";
import { opencodeRuntimeUi } from "./opencode";

const CLI_RUNTIME_UI_DEFINITIONS: Partial<
  Record<CliTypeSlug, CliRuntimeUiDefinition>
> = {
  "claude-code": claudeCodeRuntimeUi,
  codex: codexRuntimeUi,
  amp: { type: "amp", icon: AmpIcon, availableInSelector: false },
  opencode: opencodeRuntimeUi,
  droid: { type: "droid", icon: DroidIcon, availableInSelector: false },
  cursor: cursorRuntimeUi,
  gemini: {
    type: "gemini",
    icon: GeminiColorIcon,
    availableInSelector: false,
  },
  antigravity: antigravityRuntimeUi,
  coderabbit: {
    type: "coderabbit",
    icon: CodeRabbitIcon,
    availableInSelector: false,
  },
  "github-copilot": githubCopilotRuntimeUi,
  other: { type: "other", availableInSelector: false },
};

export const CLI_TYPE_SELECTOR_ORDER: CliTypeSlug[] = [
  "claude-code",
  "codex",
  "opencode",
  "cursor",
  "antigravity",
  "github-copilot",
];

export const CLI_TYPE_MAP: Record<CliTypeSlug, string> = Object.fromEntries(
  getSupportedCliTypes().map((slug) => [slug, CLI_RUNTIME_LABELS[slug]]),
) as Record<CliTypeSlug, string>;

export { DEFAULT_FALLBACK_CLI_TYPE } from "@/convex/cli/lib/runtimes/contracts";
export { DEFAULT_CLAUDE_CODE_MODEL };
export type {
  AvailableCliInfo,
  CliIconComponent,
  CliModel,
  CliModelGroup,
  CliModeDefinition,
  CliTypeSlug,
};
export type CliModelOption = CliRuntimeModelOption;
export type CliEffortOption = CliRuntimeEffortOption;

function getCliRuntimeUi(
  cliType: CliTypeSlug,
): CliRuntimeUiDefinition | undefined {
  return CLI_RUNTIME_UI_DEFINITIONS[cliType];
}

/**
 * Runtime facts the UI needs unchanged. Re-exported so the frontend has one
 * import path per function — see docs/specs/cli-runtime-architecture.md.
 */
export {
  cliTypeSupportsSteering,
  getAvailableCli,
  getCliEffortOptions,
  getDefaultCliEffort,
  getDefaultCliModel,
  isCliType,
  isSupportedCliEffort,
  isSupportedCliModel,
  supportsResumeLocally,
} from "@/convex/cli/lib/runtimes/registry";

export function getCliIcon(
  cliType: CliTypeSlug,
): CliIconComponent | undefined {
  return getCliRuntimeUi(cliType)?.icon;
}

export function renderCliIcon(
  cliType: CliTypeSlug,
  className?: string,
): ReactNode {
  const Icon = getCliIcon(cliType);
  return Icon ? createElement(Icon, { className }) : null;
}

/** The hosted provider of the connection, or of `key` when the selection names one (OS-2845). */
export function getCliProviderNotice(
  cliType: CliTypeSlug,
  availableClis?: readonly AvailableCliInfo[],
  key?: string,
): CliProviderNotice | undefined {
  return getCliRuntimeUi(cliType)?.getProviderNotice?.(availableClis, key);
}

/** Label of a runtime that reported `login: "signed-out"`. Spec: docs/specs/cli-shared-environments.md#runtimes-and-logins */
export const CLI_SIGNED_OUT_LABEL = "Not logged in";

/** Whether the runtime reported `login: "signed-out"`; the one test every surface uses. */
export function isCliSignedOut(runtime: { type: string } | undefined): boolean {
  return runtime !== undefined && "login" in runtime && runtime.login === "signed-out";
}

/** The login command a signed-out runtime's hint names. */
export function getCliLoginCommand(runtime: { type: string } | undefined): string | undefined {
  return runtime && isCliSignedOut(runtime) && isCliType(runtime.type) ? getCliRuntimeUi(runtime.type)?.loginCommand : undefined;
}

/** A runtime behind a Developer setting that is off; without `devSettings` every gated runtime is off. */
export function isCliGatedOff(cliType: CliTypeSlug, devSettings?: Partial<Record<DevSettingId, boolean>>): boolean {
  const settingId = getCliRuntimeUi(cliType)?.devSettingId;
  return settingId !== undefined && devSettings?.[settingId] !== true;
}

/** `devSettings` are the browser's Developer settings; without them a gated runtime is not offered. */
export function isCliSelectable(cliType: CliTypeSlug, devSettings?: Partial<Record<DevSettingId, boolean>>): boolean {
  return (getCliRuntimeUi(cliType)?.availableInSelector ?? false) && !isCliGatedOff(cliType, devSettings);
}

export function getCliModes(cliType: CliTypeSlug): CliModeDefinition[] {
  return getCliRuntimeUi(cliType)?.modes ?? [];
}

export function getCliModeDefinition(
  cliType: CliTypeSlug,
  mode: string,
): CliModeDefinition | undefined {
  return getCliModes(cliType).find((entry) => entry.value === mode);
}

export function getDefaultMode(
  cliType: CliTypeSlug,
): string | undefined {
  const modes = getCliModes(cliType);
  return (
    modes.find((mode) => mode.value === "agent")?.value ?? modes[0]?.value
  );
}

export function getCliModelOptions(
  cliType: CliTypeSlug,
  availableClis?: readonly AvailableCliInfo[],
): CliRuntimeModelOption[] {
  return getCliModelOptionsFromBackend({
    cliType,
    availableClis,
  });
}

export function getCliModelOption(
  cliType: CliTypeSlug,
  value: CliModel | undefined,
  availableClis?: readonly AvailableCliInfo[],
): CliRuntimeModelOption | undefined {
  return getCliModelOptionFromBackend({
    cliType,
    value,
    availableClis,
  });
}

export function getCliTriggerLabel(
  cliType: CliTypeSlug,
  value: CliModel | undefined,
  availableClis?: readonly AvailableCliInfo[],
): string {
  // The key is checked in the menu's Key section, so the button names the model only (OS-2802).
  return getCliTriggerLabelFromBackend({
    cliType,
    value: value === undefined ? undefined : splitCliModelKey(cliType, value).model,
    availableClis,
  });
}

export type { CliRuntimeEffortContext as CliEffortContext };

export function getCliModelTooltip(
  cliType: CliTypeSlug,
  model: CliModel | undefined,
): string | undefined {
  return getCliRuntimeUi(cliType)?.getModelTooltip?.(model);
}

/**
 * Provider sections for the runtime's model list, or null for runtimes
 * that render a flat list.
 */
export function getCliModelGroups(
  cliType: CliTypeSlug,
  options: CliRuntimeModelOption[],
): CliModelGroup[] | null {
  return getCliRuntimeUi(cliType)?.groupModelOptions?.(options) ?? null;
}

/** The model and connection key a model value names; runtimes without keys return the value as the model. */
export function getCliKeyType(
  cliType: CliTypeSlug,
  availableClis: readonly AvailableCliInfo[] | undefined,
  key?: string,
): CliKeyType | undefined {
  return getCliRuntimeUi(cliType)?.getKeyType?.(availableClis, key);
}

export function splitCliModelKey(cliType: CliTypeSlug, model: CliModel): { model: CliModel; key?: string } {
  return getCliRuntimeUi(cliType)?.splitModelKey?.(model) ?? { model };
}

/** `model` on `key`, or the key's fallback model where it lacks that one; undefined for runtimes without keys. */
export function joinCliModelKey(cliType: CliTypeSlug, model: CliModel, key?: string): CliModel | undefined {
  return getCliRuntimeUi(cliType)?.joinModelKey?.(model, key);
}

/** The same model on each other key of the connection, as model values; Default is `key: undefined` (OS-2837). */
export function getOtherKeyModels(
  cliType: CliTypeSlug,
  cliModel: CliModel | undefined,
  availableClis: readonly AvailableCliInfo[] | undefined,
): Array<{ key?: string; cliModel: CliModel }> {
  const runtime = getCliRuntimeUi(cliType);
  if (!runtime?.splitModelKey || !runtime.joinModelKey) return [];
  const { splitModelKey, joinModelKey } = runtime;
  const options = getCliModelOptions(cliType, availableClis).map((option) => splitModelKey(option.value));
  const keyNames = [...new Set(options.flatMap((option) => option.key ?? []))];
  // No stored model ran the first one, as the picker shows it.
  const failed = cliModel ? splitModelKey(cliModel) : { model: options[0]?.model, key: undefined };
  if (failed.model === undefined) return [];
  const model = failed.model;
  return [undefined, ...keyNames]
    .filter((key) => key !== failed.key)
    .map((key) => (key === undefined ? { cliModel: model } : { key, cliModel: joinModelKey(model, key) }));
}
