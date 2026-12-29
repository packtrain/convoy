"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { ThreadAllowed } from "@/convex/integrations/lib/validators";
import { Button } from "@/components/ui/button";
import { showConvexErrorToast } from "@/lib/errors";
import { cn } from "@/lib/utils";
import { ServiceIcon } from "../connectors/use-connector-tool";
import { changeTitle, visibleName } from "./approval-card";

/** The changes that run in this thread without asking, because its person allowed them here, each with a way to end it. */
export function ThreadAllowances({ threadId, className }: { threadId: Id<"cliThreads">; className?: string }) {
  const allowed = useQuery(api.integrations.approvals.allowed, { threadId });
  if (!allowed?.length) return null;
  return (
    <div className={className}>
      <ul aria-label="Allowed in this thread" className="max-h-[20dvh] space-y-1 overflow-y-auto rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
        {allowed.map((tool) => (
          <Allowance key={tool.grantId} tool={tool} />
        ))}
      </ul>
    </div>
  );
}

function Allowance({ tool }: { tool: ThreadAllowed }) {
  const stop = useMutation(api.integrations.approvals.stop);
  const [busy, setBusy] = useState(false);
  const { grantId, provider, operation, name, service, connection } = tool;
  const title = `${changeTitle({ provider, operation, tool: { name }, names: { service } })}${connection === service ? "" : ` · ${visibleName(connection)}`}`;
  return (
    <li className="flex min-w-0 items-center gap-2">
      <ServiceIcon provider={provider} name={service} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="text-foreground">{title}</span> is allowed in this thread
      </span>
      <Button
        size="xs"
        variant="ghost"
        className={cn("shrink-0", busy && "opacity-50")}
        aria-label={`Stop allowing ${title}`}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          stop({ grantId })
            .catch((error: unknown) => showConvexErrorToast(error, "Could not stop it"))
            .finally(() => setBusy(false));
        }}
      >
        Stop
      </Button>
    </li>
  );
}
