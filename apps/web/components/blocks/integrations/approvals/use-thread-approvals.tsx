"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { changeTitle } from "@/lib/integrations/naming";
import { ApprovalCard } from "./approval-card";

/** The changes this thread's agent asked for and nobody decided on yet, as cards for the thread's request deck. */
export function useThreadApprovals(threadId: Id<"cliThreads">) {
  const pending = useQuery(api.integrations.approvals.pending, { threadId });
  return (pending ?? []).map((approval) => ({
    id: approval.approvalId as string,
    isQuestion: false,
    label: changeTitle(approval),
    render: (inactive: boolean, several: boolean) => <ApprovalCard approval={approval} disabled={inactive} several={several} className="max-h-[45dvh]" />,
  }));
}
