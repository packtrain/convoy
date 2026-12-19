import { getCliModelOption, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import { isRecord } from "@/lib/type-guards";

export function resolveRunModel(
  run: { cliType?: CliTypeSlug; cliModel?: string; resolvedCliModel?: string },
  metadata: Record<string, unknown> | undefined,
) {
  const init = metadata?.systemInit;
  const reported = run.resolvedCliModel ||
    (typeof metadata?.model === "string" && metadata.model) ||
    (isRecord(init) && typeof init.model === "string" && init.model);
  const model = reported || run.cliModel;
  const label = model && run.cliType ? getCliModelOption(run.cliType, model)?.label : undefined;
  return { model, label: label ?? model, reported: Boolean(reported) };
}
