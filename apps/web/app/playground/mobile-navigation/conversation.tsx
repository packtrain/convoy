import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleCheck,
  FileCode2,
  GitPullRequest,
  MessageCircle,
  MessageSquarePlus,
  X,
} from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ThreadStatusIndicator } from "@/components/blocks/thread/thread-status-indicator";
import ClaudeColorIcon from "@/components/icons/claude-color";
import OpenAIIcon from "@/components/icons/openai";
import { THREAD_STATUS_META } from "@/lib/threads/status-meta";
import { cn } from "@/lib/utils";
import type { Agent, Conversation } from "./fixtures";

export function AgentIcon({ agent }: { agent: Agent }) {
  return (
    <span className="grid size-9 shrink-0 place-items-center rounded-full border bg-card shadow-xs">
      {agent === "Codex" ? <OpenAIIcon className="size-5" /> : <ClaudeColorIcon className="size-5" />}
    </span>
  );
}

export function ThreadState({ thread }: { thread: Conversation }) {
  if (!thread.isDone && thread.status === "completed") return null;
  const status = thread.isDone ? "completed" : thread.status;
  const { label, className } = THREAD_STATUS_META[status];
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium", className)}>
      <ThreadStatusIndicator status={status} isDone={thread.isDone} showDoneCheck resting="blank" /> {label}
    </span>
  );
}

export function Composer({
  placeholder,
  startThread,
  send,
  draft,
  setDraft,
}: {
  draft: string;
  setDraft: (value: string) => void;
  placeholder: string;
  startThread?: () => void;
  send: (text: string) => void;
}) {
  const [commenting, setCommenting] = useState(false);
  if (startThread && !commenting) {
    return (
      <div className="mx-5 mt-3 mb-[max(0.875rem,env(safe-area-inset-bottom))] flex shrink-0 gap-2.5">
        <Button shape="pill" className="h-12 flex-1 gap-2 text-[15px]" onClick={startThread}>
          <MessageSquarePlus className="size-5" />
          Start a thread
        </Button>
        <Button
          shape="pill"
          variant="outline"
          size="icon"
          className="relative size-12"
          aria-label={draft ? "Resume comment" : "Add a comment"}
          title={draft ? "Resume comment" : "Add a comment"}
          onClick={() => setCommenting(true)}
        >
          <MessageCircle className="size-5" />
          {draft && <span className="absolute top-2 right-2 size-2 rounded-full bg-foreground" />}
        </Button>
      </div>
    );
  }
  return (
    <form
      className="mx-3 mt-2 mb-[max(0.75rem,env(safe-area-inset-bottom))] flex shrink-0 items-end gap-2 rounded-[27px] border bg-card p-1.5 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) {
          send(draft.trim());
          setDraft("");
          setCommenting(false);
        }
      }}
    >
      {commenting && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          shape="pill"
          className="size-10"
          aria-label="Close comment"
          onClick={() => setCommenting(false)}
        >
          <X className="size-5" />
        </Button>
      )}
      <textarea
        autoFocus={commenting}
        rows={1}
        aria-label={placeholder}
        className="field-sizing-content max-h-28 min-w-0 flex-1 resize-none py-2 text-base first:ml-2.5 leading-6 outline-none"
        placeholder={placeholder}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        aria-label="Send"
        disabled={!draft.trim()}
        className="grid size-10 shrink-0 cursor-pointer place-items-center rounded-full bg-primary text-primary-foreground disabled:cursor-default disabled:opacity-30"
      >
        <ArrowUp size={20} />
      </button>
    </form>
  );
}

const bubble = "ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-sm bg-secondary px-4 py-3";

export function ConversationBody({ thread, send }: { thread: Conversation; send: (text: string) => void }) {
  return (
    <div className="space-y-5 px-4 py-5 text-[15px] leading-[1.55] wrap-anywhere">
      <p className={bubble}>{thread.prompt}</p>
      <div className="flex items-center gap-2 text-sm font-semibold">
        <AgentIcon agent={thread.agent} />
        {thread.agent}
        <span className="text-xs font-normal text-muted-foreground">{thread.time}</span>
      </div>
      <p className="-mt-2">{thread.response}</p>
      {thread.id === "filters" && (
        <>
          <details className="group rounded-xl border text-sm">
            <summary className="flex min-h-12 cursor-pointer items-center gap-2 px-3">
              <FileCode2 size={16} className="text-muted-foreground" /> 2 files changed
              <span className="ml-auto text-success">+42</span>
              <span className="text-destructive">−12</span>
              <ChevronDown size={16} className="group-open:rotate-180" />
            </summary>
            <div className="space-y-1 border-t px-3 py-2 font-mono text-xs">
              <p>project-state.ts</p>
              <p>project-state.test.ts</p>
            </div>
            <div className="flex items-center gap-1.5 border-t px-3 py-2 text-success">
              <CircleCheck size={16} />
              12 tests passed
            </div>
          </details>
          {thread.status === "waiting_input" && (
            <div className="edge-quiet space-y-3 rounded-2xl border bg-card p-3.5">
              <div className="flex items-center gap-2 text-xs font-medium text-warning">
                <GitPullRequest size={15} /> Your decision
              </div>
              <p className="font-semibold">Should I open a pull request?</p>
              <div className="flex gap-2 text-sm font-medium">
                <button
                  className="flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-1 rounded-xl bg-primary text-primary-foreground"
                  onClick={() => send("Open a PR")}
                >
                  <Check size={16} />
                  Open a PR
                </button>
                <button
                  className="min-h-11 flex-1 cursor-pointer rounded-xl border hover:bg-muted"
                  onClick={() => send("Keep local")}
                >
                  Keep local
                </button>
              </div>
            </div>
          )}
        </>
      )}
      {thread.replies.map((text, index) => (
        <p key={index} className={cn(bubble, "whitespace-pre-wrap")}>
          {text}
        </p>
      ))}
      {thread.replies.length > 0 && <p className="text-center text-xs text-muted-foreground">Reply sent in preview</p>}
    </div>
  );
}
