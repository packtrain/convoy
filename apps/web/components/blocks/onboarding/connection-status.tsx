import type { FunctionReturnType } from "convex/server";
import { CircleCheck } from "lucide-react";
import type { api } from "@/convex/_generated/api";
import { Spinner } from "@/components/custom/spinner";
import { formatRelativeTime } from "@/lib/format-relative-time";
import type { SetupTarget } from "@/lib/onboarding/targets";
import { PROFILE_KEY_PATTERN } from "@/convex/cli/lib/constants";
import { InfoPopover } from "@/components/custom/info-popover";

type Props = {
  profiles: FunctionReturnType<typeof api.cli.profiles.listByProject> | undefined;
  targets: SetupTarget[];
  selected: SetupTarget | undefined;
  onSelect: (key: string) => void;
};

const box = "rounded-lg border p-3 text-sm";

/** The signed-in user's own machines for this project, live (docs/specs/onboarding.md#connect-your-machine). */
export function ConnectionStatus({ profiles, targets, selected, onSelect }: Props) {
  if (profiles === undefined) {
    return (
      <div role="status" className={box}>
        <Spinner text="Checking for your machine…" textPlacement="inline" />
      </div>
    );
  }
  if (targets.length === 0) {
    const offline = profiles.filter((profile) => !profile.isOnline).sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0))[0];
    return (
      <div role="status" className={`${box} grid gap-1`}>
        {offline ? (
          <>
            <p className="font-medium">{offline.name} is offline</p>
            <p className="text-muted-foreground [overflow-wrap:anywhere]">
              {offline.lastConnectedAt && `Last connected ${formatRelativeTime(offline.lastConnectedAt).toLowerCase()}. `}
              Reconnect with{" "}
              <code className="text-foreground">
                convoy connect{offline.profileKey && PROFILE_KEY_PATTERN.test(offline.profileKey) ? ` --profile ${offline.profileKey}` : ""}
              </code>{" "}
              in your project folder.
            </p>
          </>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <Spinner text="Waiting for your machine…" textPlacement="inline" />
            <InfoPopover label="Connection help">
              This updates as soon as the CLI connects. Stuck? Check your terminal: the CLI needs a coding agent such as Claude Code or Codex
              installed and signed in. Then run <code className="text-foreground">convoy connect</code> in your project folder.
            </InfoPopover>
          </div>
        )}
      </div>
    );
  }
  if (targets.length === 1) {
    return (
      <div role="status" className={`${box} flex items-center gap-2`}>
        <CircleCheck className="size-4 shrink-0 text-success" />
        <p className="min-w-0 flex-1 truncate">
          <span className="font-medium">Connected: {targets[0].machine}</span>
          {targets[0].host && <span className="text-muted-foreground"> · {targets[0].host}</span>}
        </p>
        <InfoPopover label="Connected folder">{targets[0].folder}</InfoPopover>
      </div>
    );
  }
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">Choose where your agent works</legend>
      {targets.map((target) => (
        <label
          key={target.key}
          className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm has-checked:border-foreground/60 has-checked:bg-muted/50"
        >
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <span className="font-medium">{target.machine}</span>
            {target.host && <span className="text-muted-foreground"> · {target.host}</span>}
            <span className="block text-muted-foreground">{target.folder}</span>
          </span>
          <input
            className="size-4 shrink-0 appearance-none rounded-full border border-muted-foreground/60 checked:border-4 checked:border-primary checked:bg-background"
            type="radio"
            name="target"
            checked={selected?.key === target.key}
            onChange={() => onSelect(target.key)}
          />
        </label>
      ))}
    </fieldset>
  );
}
