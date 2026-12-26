import type { CliRuntimeEffortOption } from "../contracts";
import type { CliRuntimeEffortContext } from "../registry";
import { ACP_DEFAULT_MODEL_SLOT, type AcpModelCatalog } from "./models";

/**
 * Effort levels are per model, advertised by the CLI as the model's `variants` and set
 * through the agent's `thought_level` config option. Rules mirror OpenCode's variants
 * (docs/specs/cli-thread-effort-selection.md#dynamic-catalogs).
 */

const LEVEL_LABELS: Record<string, string> = { xhigh: "Extra high" };

/** `noun` names a level in descriptions ("High thinking"); `defaultDescription` labels the Default slot. */
export function createAcpEffortCatalog(models: AcpModelCatalog, args: { noun: string; defaultDescription: string }) {
  const { noun } = args;
  const defaultOption: CliRuntimeEffortOption = { value: "default", label: "Default", description: args.defaultDescription };

  /** The selected model's levels; undefined when the model is the default slot or not advertised. */
  const advertisedLevels = (context: CliRuntimeEffortContext | undefined): string[] | undefined => {
    const model = context?.cliModel;
    if (!model || model === ACP_DEFAULT_MODEL_SLOT) return undefined;
    const advertised = models.advertisedModels(context?.availableClis)?.find((entry) => entry.slug === model);
    return advertised ? (advertised.variants ?? []) : undefined;
  };

  /** Lenient without a model or for an unadvertised one; an advertised model accepts only its levels, Default only `default`. */
  const isSupportedEffort = (value: unknown, context?: CliRuntimeEffortContext): value is string => {
    if (typeof value !== "string" || !/^\S+$/.test(value)) return false;
    // The Default model shows no levels, so a level left from another model must not be stored or run.
    if (context?.cliModel === ACP_DEFAULT_MODEL_SLOT) return value === "default";
    const levels = advertisedLevels(context);
    if (levels === undefined) return true;
    return levels.length > 0 && (value === "default" || levels.includes(value));
  };

  return {
    isSupportedEffort,
    getEffortOptions: (context?: CliRuntimeEffortContext): CliRuntimeEffortOption[] => {
      const levels = advertisedLevels(context);
      if (!levels || levels.length === 0) return [];
      return [
        defaultOption,
        ...levels.map((level) => {
          const label = LEVEL_LABELS[level] ?? level.charAt(0).toUpperCase() + level.slice(1);
          return { value: level, label, description: `${label} ${noun}` };
        }),
      ];
    },
    normalizeStoredEffort: (value: string | undefined) => (isSupportedEffort(value) ? value : undefined),
    /** An unadvertised model passes the level through; the runner sets it only when the agent offers it. */
    resolveRunEffort: (value: string | undefined, context?: CliRuntimeEffortContext): string | undefined =>
      isSupportedEffort(value, context) && value !== "default" ? value : undefined,
  };
}
