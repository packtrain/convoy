"use client";

import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DEFAULT_PRECHECK_SECONDS, MAX_PRECHECK_SECONDS, validPrecheckTimeout } from "@/lib/threads/prechecks";

type SavedCheck = { checkScript?: string; skipReason?: string; checkTimeoutSeconds?: number };

export function usePrecheckFields(saved: SavedCheck | null | undefined, target: string, paths: string[] | undefined, disabled = false, getsEvent = false) {
  const [draft, setDraft] = useState<SavedCheck>();
  const [approval, setApproval] = useState<string>();
  const [timeoutDraft, setTimeoutDraft] = useState<string>();
  const savedTimeout = saved?.checkTimeoutSeconds ?? DEFAULT_PRECHECK_SECONDS;
  const checkTimeoutSeconds = Number(timeoutDraft ?? savedTimeout);
  const timeoutChanged = checkTimeoutSeconds !== savedTimeout;
  const timeoutValid = validPrecheckTimeout(checkTimeoutSeconds);
  const script = draft?.checkScript ?? saved?.checkScript ?? "";
  const reason = draft?.skipReason ?? saved?.skipReason ?? "";
  const scriptChanged = script !== (saved?.checkScript ?? "");
  const reasonChanged = reason !== (saved?.skipReason ?? "");
  const snapshot = JSON.stringify([target, paths, script, checkTimeoutSeconds]);
  const authorized = Boolean(script && paths?.length && timeoutValid) && approval === snapshot;
  const invalid = Boolean(script) && (!script.trim() || !timeoutValid || ((scriptChanged || timeoutChanged) && !authorized));
  const fields = (
    <details className="col-span-full min-w-0 text-sm" open={Boolean(saved?.checkScript) || undefined}>
      <summary className="cursor-pointer font-medium">Bash precheck</summary>
      <div className="mt-2 space-y-2">
        <p className="text-xs text-muted-foreground">
          Runs without interactive input in the existing checkout with your local permissions. Exit 0 continues, 1 skips the run. Other exits or a timeout fail the run. Output stays on your machine.
          {getsEvent ? " The script gets the event as JSON in $CONVOY_EVENT." : null}
        </p>
        <Textarea aria-label="Bash script" className="max-h-48 font-mono md:text-xs" spellCheck={false} disabled={disabled} placeholder={getsEvent ? `jq -e 'any(.labels[]?; .name == "Bug")' <<< "$CONVOY_EVENT"` : "test -f ready"} value={script}
          onChange={(event) => {
            setDraft({ checkScript: event.target.value, skipReason: reason });
            setApproval(undefined);
          }} />
        {script ? (
          <>
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="flex min-w-40 flex-1 flex-col gap-1">
                Skip reason (optional)
                <Input aria-label="Reason when skipped" placeholder="No work ready" disabled={disabled} maxLength={500} value={reason}
                  onChange={(event) => setDraft({ checkScript: script, skipReason: event.target.value })} />
              </label>
              <label className="flex w-36 flex-col gap-1">
                Timeout (seconds)
                <Input type="number" min={1} max={MAX_PRECHECK_SECONDS} step={1} disabled={disabled} value={timeoutDraft ?? savedTimeout}
                  aria-invalid={!timeoutValid} onChange={(event) => {
                    setTimeoutDraft(event.target.value);
                    setApproval(undefined);
                  }} />
              </label>
            </div>
            {!timeoutValid && <p role="alert" className="text-xs text-destructive">Enter a whole number from 1 to {MAX_PRECHECK_SECONDS} seconds.</p>}
            {paths?.length ? (
              <pre className="whitespace-pre-wrap break-all text-xs">{paths.join("\n")}</pre>
            ) : (
              <p className="text-xs text-muted-foreground">Select a matching checkout to approve this script.</p>
            )}
            <label className="flex items-start gap-2 text-xs">
              <Checkbox disabled={disabled || !paths?.length || !timeoutValid} checked={authorized} onCheckedChange={(checked) => setApproval(checked === true ? snapshot : undefined)} />
              Allow this script to run unattended on the selected profile and paths.
            </label>
            <p className="text-xs text-muted-foreground">Clear the script to remove the check.</p>
          </>
        ) : null}
      </div>
    </details>
  );
  return {
    fields, authorized, invalid, changed: scriptChanged || reasonChanged || timeoutChanged || authorized,
    action: script ? { checkScript: script, checkTimeoutSeconds, ...(reason ? { skipReason: reason } : {}) } : {},
    patch: {
      ...(scriptChanged || authorized ? { checkScript: script || null } : {}),
      ...(authorized ? { checkTimeoutSeconds } : {}),
      ...(reasonChanged && script ? { skipReason: reason || null } : {}),
    },
  };
}
