"use client";

import { useRef, useState } from "react";
import { useAction } from "convex/react";
import { ChevronDown, CircleCheck, CircleDot } from "lucide-react";
import { toast } from "sonner";
import { Spinner } from "@/components/custom/spinner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { getErrorMessage, showConvexErrorToast } from "@/lib/errors";
import type { RouteTarget } from "@/lib/navigation";
import { useConnectGithubPrompt, useLinkedGithubAccounts } from "../linked-github-account";
import { lowestRole, useRepositoryRoles } from "../pull-request-bulk-actions";
import type { GithubCommenting } from "../pull-request-comments";
import { writeBlocker } from "../pull-request-state-actions";
import { IssueStateIcon, type IssueView } from "./issue-overview";

// Close and reopen, written as the member's Linked GitHub account; the stored row follows through a sync (docs/specs/github-issues.md#reader).

type IssueState = IssueView["state"];
type ClosedState = Exclude<IssueState, "open">;

const CLOSED_STATES: ClosedState[] = ["completed", "not_planned"];

/** The toast after a change, and its action: a second write named for what it does. */
const WORDS: Record<IssueState, { done: string; undo: string }> = {
  open: { done: "Reopened", undo: "Reopen" },
  completed: { done: "Closed as completed", undo: "Close as completed" },
  not_planned: { done: "Closed as not planned", undo: "Close as not planned" },
};

type Target = { projectId: Id<"projects">; repositoryId: string; number: number };

/**
 * Runs writes one after another, an old toast's action included, so they reach GitHub in click order.
 * `running` is the state being written, until the queue drains.
 */
function useWriteQueue() {
  const [running, setRunning] = useState<IssueState | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const queued = useRef(0);
  const enqueue = <T,>(state: IssueState, write: () => Promise<T>): Promise<T> => {
    queued.current += 1;
    const result = queue.current.then(() => {
      setRunning(state);
      return write();
    });
    queue.current = result.catch(() => undefined);
    return result.finally(() => {
      queued.current -= 1;
      if (queued.current === 0) setRunning(null);
    });
  };
  return { running, enqueue };
}

/** The reader header's Close issue split button, or Reopen on a closed issue. */
export function IssueStateActions({ target, issue, commenting }: { target: Target; issue: IssueView; commenting: GithubCommenting }) {
  const update = useAction(api.integrations.github.states.updateIssue);
  const { running: pending, enqueue } = useWriteQueue();
  // Without an active Linked GitHub account, every change opens the connect popup instead.
  const blocker = commenting.connect.needed ? null : writeBlocker(commenting.account, commenting.role, "triage");
  const run = (state: IssueState, previous: IssueState) => {
    if (commenting.connect.needed) return commenting.connect.prompt();
    enqueue(state, () => update({ ...target, state }))
      .then(() => toast(`${WORDS[state].done}: #${target.number}`, { action: { label: WORDS[previous].undo, onClick: () => run(previous, state) } }))
      .catch((error: unknown) => showConvexErrorToast(error, state === "open" ? "Could not reopen the issue" : "Could not close the issue"));
  };
  const disabled = pending !== null || blocker !== null;

  if (issue.state !== "open") {
    return (
      // A span keeps the reason's tooltip on a disabled button.
      <span title={blocker ?? undefined}>
        <Button variant="outline" size="sm" aria-label="Reopen issue" title="Reopen issue" disabled={disabled} onClick={() => run("open", issue.state)}>
          {pending ? <Spinner /> : <CircleDot className="text-success" />}
          <span className="hidden @xl/issue-header:inline">Reopen</span>
        </Button>
      </span>
    );
  }
  return (
    <span className="flex" title={blocker ?? undefined}>
      <Button variant="outline" size="sm" className="rounded-r-none border-r-0" aria-label="Close as completed" title="Close as completed" disabled={disabled} onClick={() => run("completed", "open")}>
        {pending ? <Spinner /> : <CircleCheck className="text-violet-600 dark:text-violet-300/90" />}
        <span className="hidden @xl/issue-header:inline">Close issue</span>
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon-sm" className="rounded-l-none" aria-label="Close as" disabled={disabled}>
            <ChevronDown />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {CLOSED_STATES.map((state) => (
            <DropdownMenuItem key={state} onSelect={() => run(state, "open")}>
              <IssueStateIcon state={state} />
              {WORDS[state].done}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

const plural = (count: number) => `${count} ${count === 1 ? "issue" : "issues"}`;

type Selected = { _id: Id<"integrationIssues">; repositoryId: string; number: number };

/**
 * Bulk state changes: one write per issue, in order. The toasts report each failure and offer
 * Reopen for the issues that closed. Held by the list, so the batch outlives the selection header.
 */
export function useIssueBatch(projectId: Id<"projects">) {
  const update = useAction(api.integrations.github.states.updateIssue);
  const { running, enqueue } = useWriteQueue();
  /** Resolves to the issues that failed. */
  const run = (state: IssueState, issues: Selected[]): Promise<Selected[]> => enqueue(state, () => runNow(state, issues));
  /** Never rejects: each failure is collected. */
  const runNow = async (state: IssueState, issues: Selected[]): Promise<Selected[]> => {
    const failed: Selected[] = [];
    const messages: string[] = [];
    for (const issue of issues) {
      try {
        await update({ projectId, repositoryId: issue.repositoryId, number: issue.number, state });
      } catch (error) {
        failed.push(issue);
        messages.push(`#${issue.number}: ${getErrorMessage(error, "GitHub refused this")}`);
      }
    }
    const done = issues.filter((issue) => !failed.includes(issue));
    if (failed.length) toast.error(`${failed.length} of ${plural(issues.length)} failed`, { description: messages.join("\n") });
    if (done.length) {
      toast(`${WORDS[state].done}: ${plural(done.length)}`, state === "open" ? undefined : { action: { label: "Reopen", onClick: () => void run("open", done) } });
    }
    return failed;
  };
  return { running, run };
}

/** The list header's Close on the selected open issues, behind a confirm dialog. */
export function CloseSelectedIssues({
  projectId,
  organizationSlug,
  returnTo,
  selected,
  running,
  onConfirm,
}: {
  projectId: Id<"projects">;
  organizationSlug: string;
  /** The list, so Connect comes back to it. */
  returnTo: RouteTarget;
  selected: Selected[];
  running: IssueState | null;
  onConfirm: (state: ClosedState) => void;
}) {
  const accounts = useLinkedGithubAccounts();
  const organization = accounts?.configured ? accounts.organizations.find((candidate) => candidate.organizationSlug === organizationSlug) : undefined;
  const account = organization?.account ?? null;
  // Without an active Linked GitHub account, Close opens the connect popup, as in the reader.
  const connect = useConnectGithubPrompt(organization, returnTo);
  const role = lowestRole(useRepositoryRoles(projectId, selected, account));
  const blocker = connect.needed ? null : writeBlocker(account, role, "triage");
  // The reason stays put while the dialog animates out.
  const [confirming, setConfirming] = useState<{ state: ClosedState; open: boolean }>({ state: "completed", open: false });

  return (
    <>
      {running ? (
        <span role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner />
          {running === "open" ? "Reopening…" : "Closing…"}
        </span>
      ) : null}
      {connect.needed ? (
        <Button size="sm" variant="outline" onClick={connect.prompt}>
          Close
          <ChevronDown />
        </Button>
      ) : (
        <DropdownMenu>
          {/* A span keeps the reason's tooltip on a disabled button. */}
          <span title={blocker ?? undefined}>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={blocker !== null || running !== null}>
                Close
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
          </span>
          <DropdownMenuContent align="end" className="w-56">
            {CLOSED_STATES.map((state) => (
              <DropdownMenuItem key={state} onSelect={() => setConfirming({ state, open: true })}>
                <IssueStateIcon state={state} />
                {WORDS[state].done}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {connect.dialog}
      <AlertDialog open={confirming.open} onOpenChange={(open) => setConfirming({ ...confirming, open })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Close {plural(selected.length)} as {confirming.state === "not_planned" ? "not planned" : "completed"}?
            </AlertDialogTitle>
            <AlertDialogDescription>GitHub notifies everyone subscribed to them. You can reopen them later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onConfirm(confirming.state)}>Close {selected.length === 1 ? "issue" : "issues"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
