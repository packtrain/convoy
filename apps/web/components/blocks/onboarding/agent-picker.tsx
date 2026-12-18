import { Spinner } from "@/components/custom/spinner";
import { CLI_SIGNED_OUT_LABEL, CLI_TYPE_MAP, renderCliIcon, type CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import type { SetupAgent, SetupTarget } from "@/lib/onboarding/targets";
import { InfoPopover } from "@/components/custom/info-popover";

type Props = {
  target: SetupTarget | undefined;
  loading: boolean;
  agents: SetupAgent[];
  selected: SetupAgent | undefined;
  onSelect: (type: CliTypeSlug) => void;
};

const notice = "grid gap-1 rounded-lg border p-3 text-sm";

/** The target's detected coding agents (docs/specs/onboarding.md#what-are-you-building). */
export function AgentPicker({ target, loading, agents, selected, onSelect }: Props) {
  if (loading) {
    return (
      <div role="status" className={notice}>
        <Spinner text="Checking your coding agents…" textPlacement="inline" />
      </div>
    );
  }
  if (!target) {
    return (
      <div role="status" className={notice}>
        <p className="font-medium">Your machine went offline</p>
        <p className="text-muted-foreground">Reconnect the Convoy CLI, or go back to choose another folder.</p>
      </div>
    );
  }
  if (agents.length === 0) {
    return (
      <div role="status" className={notice}>
        <p className="font-medium">No coding agents found on {target.machine}</p>
        <p className="text-muted-foreground">Install one, such as Claude Code or Codex, then restart the Convoy CLI.</p>
      </div>
    );
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 flex w-full items-center justify-between gap-2 text-sm">
        <span className="min-w-0 truncate font-medium">Coding agents on {target.machine}</span>
        <InfoPopover label="Agent folder">{target.folder}</InfoPopover>
      </legend>
      {agents.map((agent) => (
        <label
          key={agent.type}
          className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm has-checked:border-foreground/60 has-checked:bg-muted/50 has-disabled:cursor-not-allowed has-disabled:opacity-60"
        >
          {renderCliIcon(agent.type, "size-4 shrink-0")}
          <span className="min-w-0 flex-1">
            {CLI_TYPE_MAP[agent.type]}
            {agent.signedOut && (
              <span className="block text-xs text-muted-foreground">
                {CLI_SIGNED_OUT_LABEL}
                {agent.loginCommand && (
                  <>
                    {" · run "}
                    <code>{agent.loginCommand}</code>
                  </>
                )}
              </span>
            )}
          </span>
          <input
            className="size-4 shrink-0 appearance-none rounded-full border border-muted-foreground/60 checked:border-4 checked:border-primary checked:bg-background"
            type="radio"
            name="agent"
            disabled={agent.signedOut}
            checked={selected?.type === agent.type}
            onChange={() => onSelect(agent.type)}
          />
        </label>
      ))}
    </fieldset>
  );
}
