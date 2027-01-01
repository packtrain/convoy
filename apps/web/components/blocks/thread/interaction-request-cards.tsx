"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import {
  Check,
  ChevronRight,
  Copy,
  MessageCircleQuestion,
  ShieldQuestion,
  TriangleAlert,
  X,
} from "lucide-react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  buildQuestionKey,
  QuestionOptionList,
  QuestionOptionRow,
  type QuestionOptionItem,
} from "@/components/blocks/thread/question-option-list";
import { parseRequestedChanges, parseSingleFilePatch, type RequestedChange } from "@/lib/ai-tools/apply-changes-tool";
import { buildReplacementHunk } from "@/lib/ai-tools/file-change-tool";
import { isRecord } from "@/lib/type-guards";
import { McpElicitationCard } from "./mcp-elicitation-card";
import { ToolSurface } from "./message-parts/components/tool-surface";
import { useAutomationRequests, useThreadApprovals } from "@/components/blocks/integrations";
import { InteractionRequestStack } from "./interaction-request-stack";
import { RequestedChanges } from "./requested-changes";
import { cn } from "@/lib/utils";

type InteractionRequest = FunctionReturnType<
  typeof api.cli.interactionRequests.listPendingByThread
>[number];

function parsePayload(request: InteractionRequest): Record<string, unknown> {
  const parsed = safeJsonParse(request.payloadJson);
  return isRecord(parsed) ? parsed : {};
}

type Question = {
  id?: string;
  isOther?: boolean;
  isSecret?: boolean;
  question: string;
  header?: string;
  options: QuestionOptionItem[];
  multiSelect?: boolean;
};

function parseQuestions(payload: Record<string, unknown>): Question[] {
  if (!Array.isArray(payload.questions)) {
    return [];
  }
  return payload.questions.filter(isRecord).map((raw) => ({
    id: typeof raw.id === "string" ? raw.id : undefined,
    isOther: raw.isOther !== false,
    isSecret: raw.isSecret === true,
    question: typeof raw.question === "string" ? raw.question : "",
    header: typeof raw.header === "string" ? raw.header : undefined,
    multiSelect: raw.multiSelect === true,
    options: Array.isArray(raw.options)
      ? raw.options.filter(isRecord).map((option) => ({
          label: typeof option.label === "string" ? option.label : "",
          description:
            typeof option.description === "string" ? option.description : undefined,
          preview: typeof option.preview === "string" && option.preview ? option.preview : undefined,
        }))
      : [],
  }));
}

/** Text, a file's path with its content, or the files an edit changes; `note` says what the preview alone doesn't. */
type InputPreview = { path?: string; text?: string; changes?: RequestedChange[]; note?: string };

const OPERATION_NOTES = { create: "Creates this file.", delete: "Deletes this file." };

/** Only a single unambiguous target can label the rendered diff. */
function diffPreview(paths: string[], diff: string): InputPreview {
  const text = diff.replace(/^\n+/, "");
  if (paths.length > 1) return { path: paths.join("\n"), text };
  const path = paths[0];
  const parsed = path === undefined ? null : parseSingleFilePatch(path, diff);
  if (!parsed) return { text, path: /^(diff --git |--- |\+\+\+ )/.test(text) ? undefined : path };
  return { changes: [parsed.change], note: parsed.operation && OPERATION_NOTES[parsed.operation] };
}

/**
 * Human-readable preview of what the tool will actually do, from the runtime's
 * `inputJson`. Without it the card only says "Claude wants to use Bash" and the
 * user has no idea which command they are approving.
 */
function toolInputPreview(payload: Record<string, unknown>): InputPreview {
  if (typeof payload.inputJson !== "string") {
    return {};
  }
  const input = safeJsonParse(payload.inputJson);
  if (!isRecord(input)) {
    return { text: payload.inputJson };
  }
  // Codex
  if (Array.isArray(input.changes)) {
    return {
      changes: parseRequestedChanges(input.changes),
      note: typeof input.grantRoot === "string" && input.grantRoot ? `Also asks to write anywhere under ${input.grantRoot} for the rest of the session.` : undefined,
    };
  }
  // Claude
  if (typeof input.file_path === "string" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    return {
      changes: [{ path: input.file_path, diff: buildReplacementHunk(input.old_string, input.new_string) }],
      note: input.replace_all === true ? "Replaces every match in this file." : undefined,
    };
  }
  const editPaths = Array.isArray(payload.editPaths) ? payload.editPaths : undefined;
  const candidates = [...(editPaths ?? []), input.file_path, input.fileName, input.path];
  const paths = [...new Set(candidates.filter((path): path is string => typeof path === "string" && path !== ""))];
  if (typeof input.diff === "string" && input.diff.trim() && (editPaths || !input.command)) return diffPreview(paths, input.diff);
  if (editPaths && paths.length) {
    return { path: paths.join("\n"), text: typeof input.content === "string" ? input.content || "(empty file)" : undefined };
  }
  // ponytail: first matching key wins; add more when a runtime needs it.
  for (const key of ["command", "file_path", "path", "url", "pattern"]) {
    const value = input[key];
    if (typeof value !== "string" || !value) continue;
    if (typeof input.content === "string") return { path: value, text: input.content || "(empty file)" };
    return { text: value };
  }
  return { text: JSON.stringify(input, null, 2) };
}

function questionsToMarkdown(questions: Question[]): string {
  return questions
    .map((question) =>
      [
        ...(question.header ? [`## ${question.header}`] : []),
        question.question,
        question.options
          .map((option) =>
            option.description
              ? `- **${option.label}**: ${option.description}`
              : `- **${option.label}**`
          )
          .join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n")
    )
    .join("\n\n");
}

/** Takes the header counter's place while the card is hovered or the button has keyboard focus. */
function CopyQuestionsToolbar({ questions, counter }: { questions: Question[]; counter?: React.ReactNode }) {
  const copy = async () => {
    // Throws where `navigator.clipboard` is absent (plain-HTTP self-hosting) or denied.
    try {
      await navigator.clipboard.writeText(questionsToMarkdown(questions));
      toast.success("Questions copied");
    } catch {
      toast.error("Failed to copy the questions");
    }
  };

  return (
    <div className="group/copy grid shrink-0 items-center justify-items-end *:[grid-area:1/1]">
      {counter ? (
        <span className="text-xs whitespace-nowrap text-muted-foreground group-hover/card:opacity-0 group-focus-within/copy:opacity-0">
          {counter}
        </span>
      ) : null}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        className="-my-1 cursor-pointer text-muted-foreground opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100"
        aria-label="Copy questions as Markdown"
        title="Copy questions as Markdown"
        onClick={copy}
      >
        <Copy /> Copy
      </Button>
    </div>
  );
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

function CardShell({
  icon,
  title,
  children,
  toolbar,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  toolbar?: React.ReactNode;
}) {
  return (
    <div className="group/card min-w-0 rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-foreground">
          {icon}
          <span className="truncate">{title}</span>
        </div>
        {toolbar}
      </div>
      {children}
    </div>
  );
}

/** An ACP agent's option carries its own name, and `primary` on the one-time allow; Codex's decisions get ours. */
const isLabeledDecision = (decision: unknown): decision is { label: string; primary?: unknown } =>
  isRecord(decision) && typeof decision.label === "string" && decision.label.length > 0;

function approvalDecisionLabel(decision: unknown): string | null {
  if (isLabeledDecision(decision)) return decision.label;
  if (decision === "accept") return "Allow";
  if (decision === "acceptForSession") return "Allow for session";
  if (decision === "decline") return "Deny";
  if (decision === "cancel") return "Cancel";
  if (isRecord(decision) && isRecord(decision.acceptWithExecpolicyAmendment)) return "Allow and save command rule";
  if (isRecord(decision) && isRecord(decision.applyNetworkPolicyAmendment)) return "Apply network rule";
  return null;
}

function ToolApprovalCard({
  request,
  onRespond,
  disabled,
}: {
  request: InteractionRequest;
  onRespond: (responseJson: string) => void;
  disabled: boolean;
}) {
  const payload = parsePayload(request);
  const title =
    (typeof payload.title === "string" && payload.title) ||
    `Claude wants to use ${typeof payload.toolName === "string" ? payload.toolName : "a tool"}`;
  const hasSuggestions = payload.hasSuggestions === true;
  const preview = toolInputPreview(payload);
  const description = [preview.note, payload.description].filter((text) => typeof text === "string" && text).join(" ");
  const decisions = Array.isArray(payload.availableDecisions) ? payload.availableDecisions : null;
  // Named options say everything in their buttons; Codex's raw decisions can hold amendments worth showing.
  const detailKeys = ["permissions", "additionalPermissions", "networkApprovalContext", "proposedExecpolicyAmendment", "proposedNetworkPolicyAmendments"];
  if (!decisions?.every(isLabeledDecision)) detailKeys.push("availableDecisions");
  const context = Object.fromEntries(detailKeys.filter(key => payload[key] != null).map(key => [key, payload[key]]));

  return (
    <CardShell icon={<ShieldQuestion className="size-4 shrink-0" />} title={title}>
      {preview.path ? <p className="mb-1 max-h-32 overflow-auto whitespace-pre-wrap break-all font-mono text-xs text-muted-foreground">{preview.path}</p> : null}
      {preview.changes && (preview.changes.length === 0 || preview.changes.some((change) => change.partial)) ? (
        <p role="alert" className="mb-2 flex gap-2 text-xs text-warning">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          This request doesn&apos;t include the whole change. Allowing it applies all of it.
        </p>
      ) : null}
      {preview.changes?.length ? (
        <RequestedChanges changes={preview.changes} />
      ) : preview.text ? (
        <ToolSurface className="mb-2 max-h-48 overflow-auto p-2">
          <pre className="whitespace-pre-wrap break-all font-mono text-xs text-foreground">
            {preview.text}
          </pre>
        </ToolSurface>
      ) : null}
      {description ? (
        <p className="mb-2 text-xs text-muted-foreground">{description}</p>
      ) : null}
      {typeof payload.decisionReason === "string" && payload.decisionReason ? (
        <p className="mb-2 text-xs break-words text-muted-foreground">
          <span className="font-medium text-foreground">Why it’s asking:</span> {payload.decisionReason}
        </p>
      ) : null}
      {Object.keys(context).length > 0 ? (
        <details className="mb-2 text-xs">
          <summary className="cursor-pointer">Permission details</summary>
          <ToolSurface className="mt-1 max-h-48 overflow-auto p-2">
            <pre className="whitespace-pre-wrap break-all font-mono text-foreground">{JSON.stringify(context, null, 2)}</pre>
          </ToolSurface>
        </details>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {decisions ? decisions.map((decision, index) => {
          const label = approvalDecisionLabel(decision);
          return label ? <Button key={index} size="sm" variant={isLabeledDecision(decision) && decision.primary === true ? "default" : "outline"} className="cursor-pointer" disabled={disabled}
            onClick={() => onRespond(JSON.stringify({ decisionIndex: index }))}>{label}</Button> : null;
        }) : <>
        <Button
          size="sm"
          className="cursor-pointer"
          disabled={disabled}
          onClick={() => onRespond(JSON.stringify({ decision: "allow" }))}
        >
          <Check className="size-3.5" /> Allow
        </Button>
        {hasSuggestions ? (
          <Button
            size="sm"
            variant="outline"
            className="cursor-pointer"
            disabled={disabled}
            onClick={() => onRespond(JSON.stringify({ decision: "allow-always" }))}
          >
            {payload.permissionRequest === true ? "Allow for session" : "Always allow"}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          className="cursor-pointer"
          disabled={disabled}
          onClick={() => onRespond(JSON.stringify({ decision: "deny" }))}
        >
          <X className="size-3.5" /> Deny
        </Button>
        </>}
      </div>
    </CardShell>
  );
}

/**
 * One question's prompt, its options as a radio/checkbox list, and the free-text
 * "Other…" row (OS-1602).
 *
 * Answer state is keyed by question *index*, not text: two questions in one request may
 * carry identical text and would share a single answer slot.
 */
function QuestionFields({
  question,
  index,
  questionKey,
  answers,
  disabled,
}: {
  question: Question;
  index: number;
  questionKey: string;
  answers: QuestionAnswersState;
  disabled: boolean;
}) {
  const multiSelect = question.multiSelect === true;
  const isOtherOpen = answers.otherOpen[index] === true;

  return (
    <div>
      <p className="mb-1.5 text-sm text-foreground">{question.question}</p>
      {question.options.length === 0 ? (
        <Input aria-label={question.question} type={question.isSecret ? "password" : "text"}
          autoComplete="off" disabled={disabled} value={answers.otherText[index] ?? ""}
          onChange={event => answers.setOther(index, event.target.value)} />
      ) : <QuestionOptionList
        name={questionKey}
        options={question.options}
        multiSelect={multiSelect}
        selectedLabels={answers.selected[index] ?? []}
        disabled={disabled}
        onToggle={(label) => answers.toggleOption(index, label, multiSelect)}
      >
        {question.isOther !== false ? <QuestionOptionRow
          id={`${questionKey}-other`}
          name={questionKey}
          label="Other…"
          multiSelect={multiSelect}
          checked={isOtherOpen}
          disabled={disabled}
          onToggle={() => answers.toggleOther(index, multiSelect)}
        >
          {isOtherOpen ? (
            <Input
              autoFocus
              placeholder="Type a custom answer"
              aria-label={question.question}
              type={question.isSecret ? "password" : "text"}
              autoComplete="off"
              disabled={disabled}
              value={answers.otherText[index] ?? ""}
              onChange={(event) => answers.setOther(index, event.target.value)}
            />
          ) : null}
        </QuestionOptionRow> : null}
      </QuestionOptionList>}
    </div>
  );
}

type QuestionAnswersState = {
  selected: Record<number, string[]>;
  otherOpen: Record<number, boolean>;
  otherText: Record<number, string>;
  isAnswered: (index: number) => boolean;
  answeredCount: number;
  allAnswered: boolean;
  firstUnansweredIndex: number | undefined;
  toggleOption: (index: number, label: string, multiSelect: boolean) => void;
  toggleOther: (index: number, multiSelect: boolean) => void;
  setOther: (index: number, value: string) => void;
  buildAnswers: () => Record<string, string>;
};

function useQuestionAnswers(questions: Question[]): QuestionAnswersState {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [otherOpen, setOtherOpen] = useState<Record<number, boolean>>({});
  const [otherText, setOtherText] = useState<Record<number, string>>({});

  const answerFor = (index: number): string => {
    const labels = selected[index] ?? [];
    const raw = otherText[index] ?? "";
    const custom = otherOpen[index] || questions[index]?.options.length === 0
      ? questions[index]?.isSecret ? raw : raw.trim()
      : "";
    return [...labels, ...(custom ? [custom] : [])].join(", ");
  };

  const isAnswered = (index: number) => answerFor(index).length > 0;
  const unanswered = questions
    .map((_, index) => index)
    .filter((index) => !isAnswered(index));

  return {
    selected,
    otherOpen,
    otherText,
    isAnswered,
    answeredCount: questions.length - unanswered.length,
    allAnswered: questions.length > 0 && unanswered.length === 0,
    firstUnansweredIndex: unanswered[0],
    toggleOption: (index, label, multiSelect) => {
      setSelected((previous) => {
        const current = previous[index] ?? [];
        if (multiSelect) {
          return {
            ...previous,
            [index]: current.includes(label)
              ? current.filter((item) => item !== label)
              : [...current, label],
          };
        }
        return { ...previous, [index]: [label] };
      });
      if (!multiSelect) {
        setOtherOpen((previous) => ({ ...previous, [index]: false }));
      }
    },
    toggleOther: (index, multiSelect) => {
      setOtherOpen((previous) => ({ ...previous, [index]: !previous[index] }));
      if (!multiSelect) {
        setSelected((previous) => ({ ...previous, [index]: [] }));
      }
    },
    setOther: (index, value) => {
      setOtherText((previous) => ({ ...previous, [index]: value }));
    },
    buildAnswers: () =>
      Object.fromEntries(
        questions.map((question, index) => [question.id ?? question.question, answerFor(index)])
      ),
  };
}

/**
 * Agent questions, one per tab (OS-1456). Multiple questions get a tab strip labeled
 * from each `header`, with a checkmark once answered, `Next` until the last tab, then
 * `Send answers` — disabled until every question has an answer. A single question drops
 * the strip, which would carry no information.
 */
function QuestionCard({
  request,
  onRespond,
  disabled,
  runtimeLabel,
}: {
  request: InteractionRequest;
  onRespond: (responseJson: string) => void;
  disabled: boolean;
  runtimeLabel: string;
}) {
  const payload = parsePayload(request);
  const questions = parseQuestions(payload);
  const title = `${runtimeLabel} has a question`;
  const answers = useQuestionAnswers(questions);
  const [activeIndex, setActiveIndex] = useState(0);

  const send = () => onRespond(JSON.stringify({ answers: answers.buildAnswers() }));

  const sendButton = (
    <Button
      size="sm"
      className="cursor-pointer"
      disabled={disabled || !answers.allAnswered || questions.length === 0}
      onClick={send}
    >
      <Check className="size-3.5" /> Send answers
    </Button>
  );

  if (questions.length <= 1) {
    return (
      <CardShell
        icon={<MessageCircleQuestion className="size-4 shrink-0" />}
        title={title}
        toolbar={<CopyQuestionsToolbar questions={questions} />}
      >
        <div>
          {questions.map((question, index) => (
            <QuestionFields
              key={index}
              question={question}
              index={index}
              questionKey={buildQuestionKey(request.requestId, index)}
              answers={answers}
              disabled={disabled}
            />
          ))}
        </div>
        <div className="mt-3">{sendButton}</div>
      </CardShell>
    );
  }

  const isLast = activeIndex === questions.length - 1;

  return (
    <CardShell
      icon={<MessageCircleQuestion className="size-4 shrink-0" />}
      title={title}
      toolbar={
        <CopyQuestionsToolbar
          questions={questions}
          counter={`${answers.answeredCount} of ${questions.length} answered`}
        />
      }
    >
      <Tabs
        className="min-w-0 gap-0"
        value={String(activeIndex)}
        onValueChange={(value) => setActiveIndex(Number(value))}
      >
        {/*
          The card also renders inside narrow mini previews, where it must
          shrink rather than widen its host (cli-thread-embeddable-view.md), so
          the strip scrolls instead of wrapping. The mask fades the trailing
          edge so a clipped strip reads as scrollable, not as a cut-off label.
        */}
        <div className="min-w-0 [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)]">
          <TabsList variant="underline" className="flex-nowrap overflow-x-auto">
            {questions.map((question, index) => {
              const label = question.header?.trim() || `Question ${index + 1}`;
              return (
                <TabsTrigger
                  key={index}
                  value={String(index)}
                  title={label}
                  className="shrink-0"
                >
                  <Check
                    className={cn(
                      "size-3.5 transition-opacity",
                      answers.isAnswered(index) ? "opacity-100" : "opacity-25"
                    )}
                  />
                  {label}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </div>

        {questions.map((question, index) => (
          <TabsContent key={index} value={String(index)} className="pt-3">
            <QuestionFields
              question={question}
              index={index}
              questionKey={buildQuestionKey(request.requestId, index)}
              answers={answers}
              disabled={disabled}
            />
          </TabsContent>
        ))}
      </Tabs>

      <div className="mt-3 flex items-center gap-2">
        {isLast ? (
          sendButton
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="cursor-pointer"
            disabled={disabled}
            onClick={() => setActiveIndex(activeIndex + 1)}
          >
            Next <ChevronRight className="size-3.5" />
          </Button>
        )}

        {/*
          On the last tab the primary action is Send, so an unanswered question
          earlier in the set would otherwise be a dead end: this jumps there.
        */}
        {isLast && !answers.allAnswered && answers.firstUnansweredIndex !== undefined ? (
          <Button
            size="sm"
            variant="ghost"
            className="cursor-pointer text-muted-foreground"
            disabled={disabled}
            onClick={() => setActiveIndex(answers.firstUnansweredIndex ?? 0)}
          >
            Go to unanswered
          </Button>
        ) : null}
      </div>
    </CardShell>
  );
}

function requestLabel(request: InteractionRequest, index: number): string {
  const payload = parsePayload(request);
  const question = parseQuestions(payload)[0];
  const candidates = [question?.header, question?.question, payload.title, payload.serverName, payload.toolName];
  return candidates.find((value): value is string => typeof value === "string" && value.trim().length > 0)
    ?? `Request ${index + 1}`;
}

/**
 * Pending interactive approval requests for a thread — tool approvals and
 * questions, answered inline while the agent run waits. Plan approvals are
 * excluded: their decision belongs to the plan panel in the thread (OS-1458).
 */
export function InteractionRequestCards({
  questionHost,
  threadId,
  className,
  runtimeLabel = "Claude",
}: {
  threadId: Id<"cliThreads">;
  questionHost?: React.RefObject<HTMLElement | null>;
  className?: string;
  /** The thread runtime's display name, e.g. "Antigravity". */
  runtimeLabel?: string;
}) {
  const pending = useQuery(api.cli.interactionRequests.listPendingByThread, {
    threadId,
  });
  // These outlive the run that asked, so they aren't interaction requests (docs/specs/connectors.md#approvals).
  const approvals = [...useThreadApprovals(threadId), ...useAutomationRequests({ threadId })];
  const respond = useMutation(api.cli.interactionRequests.respond);
  const [respondingIds, setRespondingIds] = useState<Set<string>>(new Set());

  const cards = Array.isArray(pending)
    ? pending.filter((request) => request.kind !== "plan-approval")
    : [];

  if (cards.length + approvals.length === 0) {
    return null;
  }

  const handleRespond = (request: InteractionRequest, responseJson: string) => {
    setRespondingIds((previous) => new Set(previous).add(request.requestId));
    void respond({
      threadId,
      requestId: request.requestId,
      responseJson,
    }).catch(() => {
      toast.error("Could not send the response — the request may have expired.");
      setRespondingIds((previous) => {
        const next = new Set(previous);
        next.delete(request.requestId);
        return next;
      });
    });
  };

  return (
    <InteractionRequestStack
      questionHost={questionHost}
      className={className}
      noun={approvals.length === 0 && cards.every(request => request.kind === "question" && parsePayload(request).elicitation !== true) ? "questions" : "requests"}
      items={[...cards.map((request, index) => ({
        id: request.requestId,
        isQuestion: request.kind === "question" && parsePayload(request).elicitation !== true,
        label: requestLabel(request, index),
        render: (inactive: boolean) => {
          const disabled = inactive || respondingIds.has(request.requestId);
          const payload = parsePayload(request);
          const props = {
            request,
            disabled,
            onRespond: (responseJson: string) => {
              if (!disabled) handleRespond(request, responseJson);
            },
          };
          return payload.elicitation === true ? (
            <McpElicitationCard payload={payload} disabled={disabled} onRespond={props.onRespond} />
          ) : request.kind === "question" ? (
            <QuestionCard {...props} runtimeLabel={runtimeLabel} />
          ) : (
            <ToolApprovalCard {...props} />
          );
        },
      })), ...approvals]}
    />
  );
}
