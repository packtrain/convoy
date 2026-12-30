"use client";

import { useEffect, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { CircleCheck, CircleX, ShieldQuestion } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { ApprovalPage as Approval } from "@/convex/integrations/lib/validators";
import { EmptyState } from "@/components/custom/empty-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getMutationErrorMessage, showConvexErrorToast } from "@/lib/errors";
import { changeTitle, visibleName } from "@/lib/integrations/naming";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import { ApprovalCard, usePassed } from "./approval-card";

/** `attempt` counts the reads. */
type Loaded = { attempt: number; approvalId: string; approval: Approval | null; error?: string };

/** Read once, and again after a decision or when its time is over: only the person on this page can decide, and the server checks everything again. */
function useApproval(organizationSlug: string, projectAlias: string, approvalId: string) {
  const convex = useConvex();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    let current = true;
    convex
      .query(api.integrations.approvals.get, { organizationSlug, projectAlias, approvalId })
      .then((approval) => current && setLoaded({ attempt, approvalId, approval }))
      .catch((error: unknown) => {
        if (current) setLoaded({ attempt, approvalId, approval: null, error: getMutationErrorMessage(error, "Check your connection, then try again.") });
      });
    return () => {
      current = false;
    };
  }, [convex, organizationSlug, projectAlias, approvalId, attempt]);
  return { loaded: loaded?.approvalId === approvalId ? loaded : null, reload: () => setAttempt((count) => count + 1) };
}

/** Where a person decides on a change that was asked for outside a thread (docs/specs/connectors.md#approvals). */
export function ApprovalPage() {
  const { organizationSlug, projectAlias, approvalId } = useRouteParams<{ organizationSlug: string; projectAlias: string; approvalId: string }>();
  const { loaded, reload } = useApproval(organizationSlug, projectAlias, approvalId);
  return (
    // The page scrolls, not the window or the card: the card brings a new warning into view.
    <main className="h-svh overflow-y-auto pt-3">
      <div className="mx-auto max-w-2xl px-4 pb-24 md:pb-10">
        <h1 className="mt-3 mb-4 text-lg font-semibold tracking-tight">Change request</h1>
        {!loaded ? (
          <Loading />
        ) : loaded.error ? (
          <EmptyState variant="panel" icon={ShieldQuestion} title="Couldn’t load this request" description={loaded.error} action={<Button size="sm" onClick={reload}>Try again</Button>} />
        ) : !loaded.approval ? (
          <EmptyState
            variant="panel"
            icon={ShieldQuestion}
            title="Request unavailable"
            description="Only the person whose agent asked can open it, and it’s deleted after a while. To know what became of it, look in the agent’s thread, or check in the service whether the change went through before you ask for it again."
          />
        ) : loaded.approval.status === "pending" ? (
          <ApprovalCard approval={loaded.approval} decided={reload} className="overflow-visible" />
        ) : (
          <Decided key={loaded.attempt} approval={loaded.approval} reload={reload} />
        )}
      </div>
    </main>
  );
}

const outcomes: Record<NonNullable<Approval["outcome"]>, string> = {
  success: "The change went through.",
  provider: "The service reported an error. Part of the change may have happened, so check in the service.",
  credential: "The gateway account’s key was refused, so the change didn’t go through.",
  denied: "The change didn’t go through.",
  uncertain: "Convoy doesn’t know if the change went through. Check in the service.",
};

const stillRunning: Record<NonNullable<Approval["stillRuns"]>, string> = {
  always: "This tool is on Always allow for this workspace, so the agent could still make the change.",
  automation: "The automation that started the thread may use this tool without asking, so the agent could still make the change.",
  thread: "You allowed this tool in the thread, so the agent could still make the change.",
};

function Decided({ approval, reload }: { approval: Approval; reload: () => void }) {
  const decide = useMutation(api.integrations.approvals.decide);
  const [busy, setBusy] = useState(false);
  const { approvalId, status, outcome, thread, told, names, outdated, stillRuns } = approval;
  // Over since it was read, so it may have run by now. The next read says so.
  const { passed, during } = usePassed(approval.expiresAt, status === "approved" ? reload : undefined);
  const expired = (passed || outdated) && status === "approved";
  const waiting = status === "approved" && !expired;
  const next = told ? "Convoy told the agent in its thread." : "Go back to your agent and tell it.";
  function whatNow() {
    if (status === "used" && outcome) return outcomes[outcome];
    if (waiting) return `It can run once until ${new Date(approval.expiresAt).toLocaleTimeString(undefined, { timeStyle: "short" })}. ${next}`;
    if (!expired) return `${stillRuns ? stillRunning[stillRuns] : "It won’t run."} ${next}`;
    if (during) return "The time to run it is over. Checking what came of it…";
    return outdated ? "The same change ran, finished or was declined since, so this approval doesn’t count anymore. If you still want it, tell your agent to ask again." : "It expired before it ran.";
  }
  async function withdraw() {
    setBusy(true);
    try {
      await decide({ approvalId, approve: false });
    } catch (error) {
      showConvexErrorToast(error, "Could not withdraw the approval");
    }
    setBusy(false);
    reload();
  }
  return (
    <EmptyState
      variant="panel"
      icon={status === "declined" || expired ? CircleX : CircleCheck}
      title={status === "declined" ? "Declined" : status === "used" ? "Approved and used" : expired ? "Approval over" : "Approved"}
      description={`${changeTitle(approval)}. ${visibleName(names.connection)}, ${visibleName(names.project)}. ${whatNow()}`}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {thread && (
            <Button size="sm" variant="outline" asChild>
              <AppLink href={appRoute.projectThreadDetail(thread.organizationSlug, thread.projectAlias, thread.threadId)}>Open the thread</AppLink>
            </Button>
          )}
          {waiting && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void withdraw()}>
              Withdraw approval
            </Button>
          )}
        </div>
      }
    />
  );
}

/** The card's own shape: title and account, what is sent, the closed details, two buttons. */
function Loading() {
  return (
    <div role="status" aria-label="Loading the request" className="rounded-lg border bg-card p-3">
      <div className="flex items-center gap-2">
        <Skeleton className="size-3.5" />
        <Skeleton className="h-5 w-48" />
      </div>
      <Skeleton className="mt-0.5 h-4 w-64" />
      <div className="mt-2 space-y-2">
        {["w-1/2", "w-3/4"].map((width) => (
          <div key={width}>
            <Skeleton className="mb-1 h-3.5 w-16" />
            <Skeleton className={`h-5 ${width}`} />
          </div>
        ))}
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-6 w-14" />
      </div>
      <div className="mt-3 flex gap-2">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-8 w-20" />
      </div>
    </div>
  );
}
