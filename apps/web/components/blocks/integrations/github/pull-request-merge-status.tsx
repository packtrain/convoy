"use client";

import { useState, type ReactNode } from "react";
import { ArrowUpRight, Circle, CircleCheck, CircleDashed, CircleX, GitPullRequestDraft, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { RouteTarget } from "@/lib/navigation";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";
import { checksRollup, failingChecksPrompt, GithubCheckList } from "./github-checks";
import type { GithubCommenting } from "./pull-request-comments";
import {
  autoMergeLabel,
  AutoMergeOn,
  layersMergedWith,
  MergeButton,
  MergeConfirmDialog,
  mergePlan,
  stuckLayer,
  UpdateBranchButton,
  useMergeMethod,
  useMergeWhenReady,
} from "./pull-request-merge";
import { StackMap } from "./pull-request-stack";
import type { AttachedPullRequest } from "@/convex/lib/contracts/github";
import { PullRequestFixButton, usePullRequestThreads } from "./pull-request-threads";
import type { GithubCheck, PullRequestOverview, PullRequestSummary, PullRequestView } from "./types";

type CheckState = GithubCheck["state"];

export type ReviewerState = "approved" | "changes_requested" | "commented" | "requested";

/**
 * Each reviewer's standing: a re-request wins, then their latest approval or change request, then a comment.
 * The author's own review comments never make them a reviewer, as on GitHub.
 */
export function reviewerStates(overview: PullRequestOverview, author: string): { login: string; state: ReviewerState }[] {
  const states = new Map<string, ReviewerState>();
  for (const review of [...overview.reviews].filter((review) => review.author !== author).sort((a, b) => a.submittedAt - b.submittedAt)) {
    if (review.state === "dismissed") states.delete(review.author);
    else if (review.state !== "commented") states.set(review.author, review.state);
    else if (!states.has(review.author)) states.set(review.author, "commented");
  }
  for (const login of [...overview.requestedReviewers, ...overview.requestedTeams]) states.set(login, "requested");
  return [...states].map(([login, state]) => ({ login, state }));
}

type Tone = "ok" | "pending" | "blocked";
const TONES: Record<Tone, { icon: typeof CircleCheck; className: string }> = {
  ok: { icon: CircleCheck, className: "text-success" },
  pending: { icon: CircleDashed, className: "text-muted-foreground" },
  blocked: { icon: CircleX, className: "text-destructive" },
};

function StatusRow({ tone, title, body, children }: { tone: Tone; title: string; body: string; children?: ReactNode }) {
  const { icon: Icon, className } = TONES[tone];
  return (
    <div className="flex gap-3 border-b px-4 py-3">
      <Icon className={cn("mt-0.5 size-5 shrink-0", className)} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className="text-xs text-muted-foreground">{body}</p>
        {children}
      </div>
    </div>
  );
}

function reviewsRow(overview: PullRequestOverview, author: string) {
  const reviewers = reviewerStates(overview, author);
  const named = (state: ReviewerState) => reviewers.filter((reviewer) => reviewer.state === state).map((reviewer) => reviewer.login);
  const [changes, approved, requested] = [named("changes_requested"), named("approved"), named("requested")];
  if (changes.length) return <StatusRow tone="blocked" title="Changes requested" body={`By ${changes.join(", ")}.`} />;
  if (requested.length) return <StatusRow tone="pending" title="Review requested" body={`Waiting on ${requested.join(", ")}.`} />;
  if (approved.length) return <StatusRow tone="ok" title="Changes approved" body={`Approved by ${approved.join(", ")}.`} />;
  return <StatusRow tone="pending" title="No reviews yet" body="Nobody has reviewed this pull request." />;
}

type MergeSignals = Pick<PullRequestOverview, "mergeable" | "mergeBlock"> & { checks: CheckState | null; rebaseBlocked?: boolean };

/** Conflicts (for the picked method), branch rules, or failing checks block; recomputing or running checks wait. Reviews block only through branch rules. */
export function mergeTone({ mergeable, mergeBlock, checks, rebaseBlocked = false }: MergeSignals): Tone {
  if (mergeable === "conflicting" || rebaseBlocked || mergeBlock || checks === "failure") return "blocked";
  return mergeable === "unknown" || checks === "pending" ? "pending" : "ok";
}

/** The header button's tone, from the Overview. */
function overallTone(overview: PullRequestOverview, rebaseBlocked: boolean): Tone {
  return mergeTone({ ...overview, checks: checksRollup(overview.checks).state, rebaseBlocked });
}

type ListTone = Tone | "draft" | "unknown";
const LIST_TONES: Record<ListTone, { icon: typeof CircleCheck; className: string }> = {
  ...TONES,
  draft: { icon: GitPullRequestDraft, className: "text-muted-foreground" },
  unknown: { icon: Circle, className: "text-muted-foreground/50" },
};

type Review = NonNullable<PullRequestSummary["mergeStatus"]>["review"];
/** The review behind a branch-rules block, when GitHub names one. */
const BLOCKED_BY_REVIEW: Record<NonNullable<Review>, string | null> = { approved: null, changes_requested: "Changes requested", review_required: "Review required" };

/** A browser row's merge status and why, from the batched read (docs/specs/github-integration.md#merge-status-in-the-sidebar). */
export function listMergeStatus({ draft, conflicts, baseRef, mergeStatus }: Pick<PullRequestSummary, "draft" | "conflicts" | "baseRef" | "mergeStatus">): {
  tone: ListTone;
  label: string;
} {
  if (!mergeStatus || mergeStatus.failed) {
    if (conflicts) return { tone: "blocked", label: `Conflicts with ${baseRef}` };
    return { tone: "unknown", label: mergeStatus ? "Couldn't read the merge status from GitHub" : "Loading merge status" };
  }
  const { mergeBlock, checks, review } = mergeStatus;
  // While GitHub recomputes, the stored Conflicts mark stands in; a known answer has already updated it.
  const mergeable = mergeStatus.mergeable === "unknown" && conflicts ? "conflicting" : mergeStatus.mergeable;
  const tone = mergeTone({ mergeable, mergeBlock, checks });
  if (tone === "ok") return draft || mergeStatus.draft ? { tone: "draft", label: "Draft: mark it ready for review to merge" } : { tone, label: "Ready to merge" };
  const reasons = [
    mergeable === "conflicting" && `Conflicts with ${baseRef}`,
    checks === "failure" && "Checks failed",
    mergeBlock === "behind" && `Out of date with ${baseRef}`,
    mergeBlock === "blocked" && ((review && BLOCKED_BY_REVIEW[review]) || "Blocked by branch rules"),
    mergeable === "unknown" && "Checking mergeability",
    checks === "pending" && "Checks running",
  ].filter((reason) => reason !== false);
  return { tone, label: reasons.join(" · ") };
}

/** The browser row's merge status icon; hover or focus explains it. */
export function MergeStatusIcon({ pr }: { pr: Pick<PullRequestSummary, "draft" | "conflicts" | "baseRef" | "mergeStatus"> }) {
  const { tone, label } = listMergeStatus(pr);
  const { icon: Icon, className } = LIST_TONES[tone];
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* Above the row's stretched link, like the stack badge, so it can take hover and focus. */}
        <span tabIndex={0} role="img" aria-label={label} className="relative z-10 shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          <Icon className={cn("size-3.5", className)} />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Subscribes to the PR's threads only while the open popover shows a Fix; the Overview shares the same query. */
function MergeStatusFixButton({
  label,
  projectId,
  pullRequest,
  prompt,
  onDraft,
}: {
  label: string;
  projectId: Id<"projects">;
  pullRequest: AttachedPullRequest;
  prompt: string;
  onDraft: (prompt: string) => void;
}) {
  const threads = usePullRequestThreads(projectId, pullRequest);
  return <PullRequestFixButton outline label={label} threads={threads} prompt={prompt} onDraft={onDraft} />;
}

/**
 * GitHub's merge box: reviews, checks, the stack, behind-base, branch rules,
 * mergeability, and conflicts, then the merge button.
 */
export function MergeStatus({
  overview,
  layers,
  current,
  hrefFor,
  projectId,
  repositoryId,
  commenting,
  fix,
  onBranchUpdated,
  onAutoMergeChange,
  onRefresh,
}: {
  overview: PullRequestOverview | null;
  layers: PullRequestSummary[];
  current: PullRequestView;
  hrefFor: (number: number) => RouteTarget;
  projectId: Id<"projects">;
  repositoryId: string;
  commenting: GithubCommenting;
  /** Fix for failing checks and conflicts (also a branch that can't be rebased); absent when the repository isn't connected here. */
  fix?: { pullRequest: AttachedPullRequest; conflictsPrompt: string; onDraft: (prompt: string) => void };
  onBranchUpdated: () => void;
  /** Patches the held Overview with GitHub's auto-merge after Merge when ready or Cancel. */
  onAutoMergeChange: (autoMerge: PullRequestOverview["autoMerge"]) => void;
  /** The header's Refresh from GitHub, kept in reach while the popover covers the New changes prompt. */
  onRefresh: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useMergeMethod(commenting);
  const [confirming, setConfirming] = useState(false);
  const rollup = overview ? checksRollup(overview.checks) : null;
  const below = layersMergedWith(layers, current) ?? [];
  const stuck = stuckLayer(below);
  const target = overview ? { projectId, repositoryId, pr: current, commenting, overview } : null;
  const plan = target ? mergePlan(target, layers, picked) : null;
  const whenReady = useMergeWhenReady(onAutoMergeChange);
  // While auto-merge is on, its method merges, not the member's pick.
  const rebaseBlocked = (overview?.autoMerge?.method ?? plan?.method) === "rebase" && overview?.rebaseConflicts === true;
  const tone = overview ? overallTone(overview, rebaseBlocked) : null;
  const Icon = tone ? TONES[tone].icon : Loader2;
  const checksPrompt = overview ? failingChecksPrompt(overview.checks) : null;
  const fixButton = (label: string, prompt: string) =>
    fix ? (
      <MergeStatusFixButton
        label={label}
        projectId={projectId}
        pullRequest={fix.pullRequest}
        prompt={prompt}
        onDraft={(prompt) => {
          setOpen(false);
          fix.onDraft(prompt);
        }}
      />
    ) : null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5" disabled={!overview} title={overview?.autoMerge ? autoMergeLabel(overview.autoMerge) : "Merge status"}>
          <Icon className={tone ? TONES[tone].className : "animate-spin"} />
          {/* Icon only in a narrow header (the thread sidebar), so Refresh and Open on GitHub stay in view. */}
          <span className="@max-lg/pr-header:sr-only">{overview?.autoMerge ? "Auto-merge on" : "Merge status"}</span>
        </Button>
      </PopoverTrigger>
      {overview && rollup && target && plan ? (
        <PopoverContent align="end" aria-label="Merge status" className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-96 max-w-[calc(100vw-2rem)] gap-0 overflow-y-auto p-0">
          <div className="flex items-center justify-between border-b py-2 pr-2 pl-4">
            <p className="text-sm font-medium">Merge status</p>
            <Button variant="ghost" size="icon-sm" aria-label="Refresh from GitHub" title="Refresh from GitHub" onClick={onRefresh}>
              <RefreshCw />
            </Button>
          </div>
          {current.stack && layers.length ? (
            <div className="border-b p-2">
              <p className="px-2 py-1 text-xs text-muted-foreground">Stack #{current.stack.number}</p>
              <StackMap layers={layers} current={current.number} hrefFor={hrefFor} />
            </div>
          ) : null}
          {reviewsRow(overview, current.author)}
          <StatusRow tone={rollup.state === "success" ? "ok" : rollup.state === "failure" ? "blocked" : "pending"} title={rollup.title} body={rollup.body}>
            {overview.checks.length ? <GithubCheckList checks={overview.checks} className="mt-2" /> : null}
            {checksPrompt && fix ? <div className="mt-3 flex">{fixButton("Fix", checksPrompt)}</div> : null}
          </StatusRow>
          {below.length ? (
            <StatusRow
              tone={stuck ? "blocked" : "ok"}
              title={stuck ? stuck.reason : `Merges ${below.map((layer) => `#${layer.number}`).join(", ")} first`}
              body={stuck ? "Every Layer below has to be mergeable first." : "GitHub merges a stack from the bottom up."}
            />
          ) : null}
          {overview.behindBy || overview.mergeBlock === "behind" ? (
            <StatusRow
              tone={overview.mergeBlock === "behind" ? "blocked" : "pending"}
              title="This branch is out-of-date with the base branch"
              body={
                overview.mergeBlock === "behind"
                  ? `The base branch requires branches to be up to date with ${overview.baseRef} before merging.`
                  : `${overview.behindBy} ${overview.behindBy === 1 ? "commit" : "commits"} behind ${overview.baseRef}.`
              }
            >
              <UpdateBranchButton {...target} onUpdated={onBranchUpdated} />
            </StatusRow>
          ) : null}
          {overview.mergeBlock === "blocked" ? (
            <StatusRow tone="blocked" title="Merging is blocked" body="The base branch's rules aren't met yet, such as required reviews or checks." />
          ) : null}
          {overview.mergeable === "unknown" ? (
            <StatusRow tone="pending" title="Checking mergeability…" body={`GitHub is checking the latest commit for conflicts with ${overview.baseRef}.`} />
          ) : overview.mergeable === "conflicting" ? (
            <StatusRow tone="blocked" title="This branch has conflicts that must be resolved" body="Resolve them on GitHub or locally, then push.">
              <div className="mt-3 flex gap-2">
                {fix ? fixButton("Resolve locally", fix.conflictsPrompt) : null}
                <Button variant="outline" size="sm" asChild>
                  <a href={`${overview.htmlUrl}/conflicts`} target="_blank" rel="noreferrer">
                    Resolve on GitHub
                    <ArrowUpRight />
                  </a>
                </Button>
              </div>
            </StatusRow>
          ) : rebaseBlocked ? (
            <StatusRow
              tone="blocked"
              title="This branch cannot be rebased due to conflicts"
              body={`Rebase it onto ${overview.baseRef} locally and push, or pick another merge method.`}
            >
              {fix ? <div className="mt-3 flex">{fixButton("Fix", fix.conflictsPrompt)}</div> : null}
            </StatusRow>
          ) : (
            <StatusRow tone="ok" title="No conflicts with base branch" body="Merging can be performed automatically." />
          )}
          {overview.autoMerge ? (
            <AutoMergeOn {...target} onChange={onAutoMergeChange} />
          ) : (
            <MergeButton
              plan={plan}
              overview={overview}
              pending={whenReady.pending}
              onPick={setPicked}
              onMerge={() => {
                if (plan.whenReady) return whenReady.run(target, plan.method);
                setOpen(false);
                if (plan.connect) commenting.connect.prompt();
                else setConfirming(true);
              }}
            />
          )}
        </PopoverContent>
      ) : null}
      {/* Outside the content, so closing the popover keeps the confirm popup. */}
      {confirming && target && plan ? <MergeConfirmDialog {...target} plan={plan} onClose={() => setConfirming(false)} /> : null}
    </Popover>
  );
}
