"use client";

import { useState, type ReactNode } from "react";
import { useQuery } from "convex/react";
import { ChevronRight, History, Info } from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatAbsoluteTime } from "@/lib/format-relative-time";
import { AppLink, appRoute, useRouteParams } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { ArtifactPill, GLYPHS, isOutdated, overallStatus, ResultFiles, ResultTime, StatusGlyph } from "./check-row";
import type { CheckGlyph, CheckResult, ProjectRoute, TaskCheck, TaskChecks } from "./types";

/** The header's counts, worst first; the key order is also the row order. */
const COUNTS: Record<CheckGlyph, (n: number) => string> = {
  failed: (n) => `${n} failed`,
  warning: (n) => `${n} ${n === 1 ? "warning" : "warnings"}`,
  not_performed: (n) => `${n} not performed`,
  passed: (n) => `${n} passed`,
  pending: (n) => `${n} not run`,
};
const ORDER = Object.keys(COUNTS) as CheckGlyph[];
const PROBLEMS: ReadonlySet<CheckGlyph> = new Set(["failed", "warning", "not_performed"]);

export type FailedCheck = { label: string; note?: string };

const shortSha = (sha: string | null | undefined) => sha?.slice(0, 7) ?? "";

/** One line of the details popover: a label column, then its content. */
function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[5rem_1fr] gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** The thread's title, a link only for its owner (threads are private) and not for the thread being viewed. */
function ThreadTitle({ result, projectRoute }: { result: CheckResult; projectRoute?: ProjectRoute }) {
  const viewingThreadId = useRouteParams<{ threadId?: string }>()?.threadId;
  if (!result.reportedByViewer || !projectRoute || result.threadId === viewingThreadId) return <>{result.threadTitle}</>;
  return (
    <AppLink
      href={appRoute.projectThreadDetail(projectRoute.organizationSlug, projectRoute.projectAlias, result.threadId)}
      className="underline-offset-2 hover:underline"
    >
      {result.threadTitle}
    </AppLink>
  );
}

/** The row's date, opening what a reviewer rarely needs at a glance: question, answer, who, where, commit, history. */
function CheckDetails({
  check,
  head,
  markOutdated,
  projectRoute,
}: {
  check: TaskCheck;
  head: string | null | undefined;
  markOutdated: boolean;
  projectRoute?: ProjectRoute;
}) {
  const [latest, ...history] = check.results;
  if (!latest) return null;
  const outdated = Boolean(head && latest.headSha && latest.headSha !== head);
  const marked = outdated && markOutdated;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Details for ${check.label}`}
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground data-[state=open]:bg-muted",
            marked && "text-warning hover:text-warning"
          )}
        >
          {marked ? <History className="size-3.5" /> : null}
          <ResultTime at={latest.reportedAt} />
          <Info className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 gap-3 p-3.5">
        <dl className="flex flex-col gap-2">
          <Fact label="Question">
            <span className="whitespace-pre-wrap text-muted-foreground">{check.instruction}</span>
          </Fact>
          {latest.value ? (
            <Fact label="Answer">
              <span className="whitespace-pre-wrap">{latest.value}</span>
            </Fact>
          ) : null}
          <Fact label="Reported">
            {formatAbsoluteTime(latest.reportedAt)}
            {latest.reportedByViewer ? null : ` by ${latest.reporterName}`}
          </Fact>
          <Fact label="Thread">
            <ThreadTitle result={latest} projectRoute={projectRoute} />
          </Fact>
          {latest.headSha ? (
            <Fact label="Commit">
              <span className="font-mono text-xs">{shortSha(latest.headSha)}</span>
              {head ? (
                outdated ? (
                  <span className="text-warning"> · older than this PR&apos;s head ({shortSha(head)})</span>
                ) : (
                  <span className="text-muted-foreground"> · this PR&apos;s head</span>
                )
              ) : null}
            </Fact>
          ) : null}
          {latest.githubPublishError ? (
            <Fact label="GitHub">
              <span className="text-warning">{latest.githubPublishError}</span>
            </Fact>
          ) : null}
          {check.added ? <Fact label="Added">Not in the checklist; the agent reported it anyway.</Fact> : null}
        </dl>
        {history.length ? (
          <div className="-mx-3.5 flex flex-col gap-2 border-t px-3.5 pt-3">
            <span className="text-muted-foreground">Earlier</span>
            {history.map((older) => (
              <div key={older._id} className="flex items-start gap-2">
                <StatusGlyph status={older.status} className="mt-0.5 size-3.5" />
                <span className="min-w-0 flex-1 break-words">{[older.value, older.note].filter(Boolean).join(" — ") || GLYPHS[older.status].word}</span>
                <span className="shrink-0 text-xs leading-5 text-muted-foreground">
                  <ResultTime at={older.reportedAt} />
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** A row: status and label; a problem's answer and note under it; the artifact and files; details behind the date. */
function CheckLine({
  check,
  head,
  markOutdated,
  projectRoute,
}: {
  check: TaskCheck;
  head: string | null | undefined;
  markOutdated: boolean;
  projectRoute?: ProjectRoute;
}) {
  const latest = check.results[0];
  const status: CheckGlyph = latest?.status ?? "pending";
  const summary = latest && PROBLEMS.has(status) ? [latest.value, latest.note].filter(Boolean).join(" — ") : null;
  return (
    <li className="flex items-start gap-3 px-4 py-2.5 text-sm">
      <StatusGlyph status={status} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={cn("break-words", !latest && "text-muted-foreground")}>{check.label}</span>
        {summary ? <p className="break-words whitespace-pre-wrap text-muted-foreground">{summary}</p> : null}
        {latest?.artifactId ? <ArtifactPill result={latest} projectRoute={projectRoute} className="mt-0.5 max-w-full self-start" /> : null}
        {latest?.files.length ? <ResultFiles result={latest} /> : null}
      </div>
      {latest ? (
        <CheckDetails check={check} head={head} markOutdated={markOutdated} projectRoute={projectRoute} />
      ) : (
        <span className="shrink-0 px-1.5 py-0.5 text-xs text-muted-foreground">Not run</span>
      )}
    </li>
  );
}

/**
 * Checks as a card beside other content, such as a pull request's Overview: worst first, passed rows
 * folded into one. Spec: docs/specs/task-checks.md → The PR page's cards.
 */
export function ChecksCard({
  data,
  title,
  projectRoute,
  onFix,
  action,
}: {
  data: TaskChecks;
  title: ReactNode;
  projectRoute?: ProjectRoute;
  /** Offered while a check failed: drafts a thread from the failed rows and their notes. */
  onFix?: (failed: FailedCheck[]) => void;
  /** Sits beside Fix, e.g. Run checks. */
  action?: ReactNode;
}) {
  const [showPassed, setShowPassed] = useState(false);
  const head = data.pullRequest?.headSha;
  const statusOf = (check: TaskCheck): CheckGlyph => check.results[0]?.status ?? "pending";
  const sorted = [...data.checks].sort((a, b) => ORDER.indexOf(statusOf(a)) - ORDER.indexOf(statusOf(b)));
  const byStatus = (status: CheckGlyph) => sorted.filter((check) => statusOf(check) === status);
  const passed = byStatus("passed");
  const counts = ORDER.flatMap((status) => (byStatus(status).length ? [COUNTS[status](byStatus(status).length)] : []));
  const reported = data.checks.flatMap((check) => check.results.slice(0, 1));
  const outdated = reported.filter((result) => isOutdated(data, result));
  // When every result is outdated the banner says so; marking every row too would only repeat it.
  const markOutdated = outdated.length > 0 && outdated.length < reported.length;
  // Said in the header too, since a passed row stays folded (OS-2401).
  const unpublished = reported.some((result) => result.githubPublishError);
  const failed = byStatus("failed").map((check) => ({ label: check.label, note: check.results[0]?.note }));
  const line = (check: TaskCheck) => <CheckLine key={check.key} check={check} head={head} markOutdated={markOutdated} projectRoute={projectRoute} />;

  return (
    <div className="overflow-hidden rounded-lg border bg-card edge-quiet">
      <div className="flex items-start gap-3 px-4 pt-4 pb-3">
        <StatusGlyph status={overallStatus(data.checks.map(statusOf))} className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">{title}</span>
          <span className="text-sm text-muted-foreground tabular-nums">
            {counts.join(", ")}
            {unpublished ? <span className="text-warning"> · Not on GitHub</span> : null}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {onFix && failed.length ? (
            <Button size="xs" variant="ghost" onClick={() => onFix(failed)}>
              Fix
            </Button>
          ) : null}
          {action}
        </div>
      </div>
      {outdated.length ? (
        <div className="mx-4 mb-3 flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">
          <History className="mt-0.5 size-4 shrink-0" />
          {markOutdated
            ? `${outdated.length} of ${reported.length} results are for an older commit; their dates are marked.`
            : `These results are for commit ${shortSha(outdated[0]?.headSha)}. The pull request has newer commits since.`}
        </div>
      ) : null}
      <ul className="divide-y border-t">
        {sorted.filter((check) => PROBLEMS.has(statusOf(check))).map(line)}
        {passed.length ? (
          <li>
            <button
              type="button"
              onClick={() => setShowPassed(!showPassed)}
              aria-expanded={showPassed}
              className="flex w-full cursor-pointer items-center gap-3 px-4 py-2.5 text-left text-sm hover:bg-muted/50"
            >
              <StatusGlyph status="passed" />
              <span className="flex-1">{passed.length} passed</span>
              <ChevronRight className={cn("size-4 text-muted-foreground transition-transform", showPassed && "rotate-90")} />
            </button>
            {showPassed ? <ul className="divide-y border-t bg-muted/20">{passed.map(line)}</ul> : null}
          </li>
        ) : null}
        {byStatus("pending").map(line)}
      </ul>
    </div>
  );
}

/** A Task's Checks as a card (the PR Overview's Evidence). */
export function TaskEvidenceCard({
  taskId,
  title,
  projectRoute,
  onFix,
}: {
  taskId: Id<"tasks">;
  title: ReactNode;
  projectRoute?: ProjectRoute;
  onFix?: (failed: FailedCheck[]) => void;
}) {
  const data = useQuery(api.checks.checklists.getForTask, { taskId });
  if (!data || data.checks.length === 0) return null;
  return <ChecksCard data={data} title={title} projectRoute={projectRoute} onFix={onFix} />;
}
