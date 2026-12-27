"use client";

import { useQuery } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { ApprovalCard } from "./approval-card";

/** The changes this thread's agent asked for and nobody decided on yet, as cards for the thread's request deck. */
export function useThreadApprovals(threadId: Id<"cliThreads">) {
  const pending = useQuery(api.integrations.approvals.pending, { threadId });
  return (pending ?? []).map((approval) => ({
    id: approval.approvalId as string,
    isQuestion: false,
    label: `${approval.names.service}: ${approval.tool.name}`,
    render: (inactive: boolean) => <ApprovalCard approval={approval} disabled={inactive} className="max-h-[45dvh]" />,
  }));
}
