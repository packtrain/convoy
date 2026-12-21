import { isAwsCodexModelSlot } from "@/convex/cli/lib/runtimes/codex/models";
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
  // `option` may be the slot a reported provider id runs as; the footer keeps that id as reported.
  const awsSlot = run.cliType === "codex" && reported
    ? reported.match(/^(?:global\.)?openai\.(.+)$/)?.[1]
    : undefined;
  const value = awsSlot && isAwsCodexModelSlot(awsSlot) ? awsSlot : model;
  const option = value && run.cliType ? getCliModelOption(run.cliType, value) : undefined;
  const label = option && option.value === model ? option.label : model;
  return { model, label, option, reported: Boolean(reported) };
}
