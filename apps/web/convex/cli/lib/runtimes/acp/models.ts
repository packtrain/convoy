import type { CliRuntimeModel, CliRuntimeModelOption } from "../contracts";
import type { CliRuntimeAvailableCli } from "../registry";
import { toCliCatalogModels, type CliCatalogModel } from "../shared/validators";

/** Model slots shared by ACP agents with an advertised catalog (Antigravity, Copilot). */
export const ACP_DEFAULT_MODEL_SLOT = "default";

export type AcpCatalogCliType = "antigravity" | "github-copilot";

export type AcpModelCatalog = ReturnType<typeof createAcpModelCatalog>;

/**
 * Stored values are `default` or a model id from the agent's `model` config option.
 * `idPattern` must match the CLI's copy (`apps/cli/src/agent/runtimes/<agent>/models.ts`).
 */
export function createAcpModelCatalog(args: { type: AcpCatalogCliType; idPattern: RegExp; defaultDescription: string }) {
  const defaultOption: CliRuntimeModelOption = {
    value: ACP_DEFAULT_MODEL_SLOT,
    label: "Default",
    description: args.defaultDescription,
  };
  const isModel = (value: unknown): value is CliRuntimeModel => typeof value === "string" && args.idPattern.test(value);
  const normalize = (cliModel: CliRuntimeModel | undefined) => (isModel(cliModel) ? cliModel : undefined);
  /** Only ids that round-trip: a stored `default` would run the Default slot instead. */
  const roundTrips = (models: CliCatalogModel[] | undefined) => models?.filter((model) => model.slug !== ACP_DEFAULT_MODEL_SLOT && isModel(model.slug));
  /** Fail-soft and filtered at registration, because MCP lists the stored catalog as is. */
  const parseModels = (raw: unknown) => roundTrips(toCliCatalogModels(raw));
  const advertisedModels = (availableClis: readonly CliRuntimeAvailableCli[] | undefined): CliCatalogModel[] | undefined => {
    const cli = availableClis?.find((entry): entry is Extract<CliRuntimeAvailableCli, { type: AcpCatalogCliType }> => entry.type === args.type);
    return roundTrips(cli?.models);
  };
  /** A name two models share (two providers' `llama3`), or the Default slot's, gets the id too. */
  const toOption = (slug: string, name: string, models: CliCatalogModel[] = []): CliRuntimeModelOption => {
    const shared = name === defaultOption.label || models.filter((model) => model.name === name).length > 1;
    return { value: slug, label: shared ? `${name} (${slug})` : name, description: slug, runModel: slug };
  };

  return {
    isModel,
    normalize,
    parseModels,
    advertisedModels,
    getModelOptions: (availableClis?: readonly CliRuntimeAvailableCli[]): CliRuntimeModelOption[] => {
      const models = advertisedModels(availableClis) ?? [];
      return [defaultOption, ...models.map((model) => toOption(model.slug, model.name, models))];
    },
    /** A stored id that is no longer advertised still gets a labeled option and runs as-is. */
    getModelOption: (value: CliRuntimeModel | undefined, availableClis?: readonly CliRuntimeAvailableCli[]) => {
      const model = normalize(value);
      if (!model) return undefined;
      if (model === ACP_DEFAULT_MODEL_SLOT) return defaultOption;
      const models = advertisedModels(availableClis) ?? [];
      return toOption(model, models.find((entry) => entry.slug === model)?.name ?? model, models);
    },
    /** `default` sends no model, so the agent uses its own default. */
    resolveRunModel: (cliModel: CliRuntimeModel | undefined) => {
      const model = normalize(cliModel);
      return model === ACP_DEFAULT_MODEL_SLOT ? undefined : model;
    },
  };
}
