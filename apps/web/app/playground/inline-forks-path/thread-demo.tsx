"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, CornerDownRight, GitBranch, MessagesSquare, Monitor, RotateCcw, Smartphone, Copy, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { appRoute, href } from "@/lib/navigation";
import { cn } from "@/lib/utils";

import { ThreadComposer, type ThreadComposerControllerApi } from "@/components/blocks/thread/thread-composer";
import type { ThreadComposerSerializedContent } from "@/lib/threads/draft-storage";
import type { Id } from "@/convex/_generated/dataModel";
import type { WorkingDirectorySelectorProfile } from "@/components/blocks/thread/working-directory-selector";
import type { CliModel } from "@/lib/threads/types";
import { toast } from "sonner";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { RunStats } from "@/components/blocks/thread/message-parts/components/run-stats";
import { UserMessageFooter } from "@/components/blocks/thread/message-parts/components/user-message-footer";
import { THREAD, FORK_ANSWERS, THREAD_ANSWERS, type ChatMessage } from "./fixtures";

type Conversation = {
  messages: ChatMessage[];
  draft: string;
  content?: ThreadComposerSerializedContent;
  mode?: string;
  model?: CliModel;
  effort?: string;
  error?: boolean;
};
const profile: WorkingDirectorySelectorProfile = {
  _id: "playground-profile" as Id<"cliProfiles">,
  name: "workstation",
  hostname: "workstation.local",
  isOnline: true,
  appVersion: "0.251.0",
  paths: [{ id: "project", path: "~/src/convoy", label: "convoy" }],
};
const main = "main";
const empty: Conversation = { messages: [], draft: "" };
const initial: Record<string, Conversation> = { main: { ...empty, messages: THREAD } };
for (const message of THREAD) {
  if (message.fork) initial[message.id] = { ...empty, messages: message.fork };
}

function UserRow({ message, className }: { message: ChatMessage; className?: string }) {
  return (
    <Message from="user">
      <div className="ml-auto flex w-fit flex-col items-end gap-2">
        <MessageContent className={className}>{message.text}</MessageContent>
        <UserMessageFooter cliType="claude-code" cliModel="opus-5-6" createdAt={message.at} />
      </div>
    </Message>
  );
}

function ReplyStats({ message }: { message: ChatMessage }) {
  return (
    <>
      <RunStats metadata={{ durationMs: message.durationMs }} cliType="claude-code" cliModel="opus-5-6" timestamp={message.at} />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Copy response"
        title="Copy response"
        className="cursor-pointer text-muted-foreground hover:bg-transparent hover:text-foreground"
        onClick={() =>
          void navigator.clipboard.writeText(message.text).then(
            () => toast.success("Response copied"),
            () => toast.error("Failed to copy response")
          )
        }
      >
        <Copy className="size-3.5" />
      </Button>
    </>
  );
}

function Reply({ message, children }: { message: ChatMessage; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <MessageContent>
        <MessageResponse>{message.text}</MessageResponse>
      </MessageContent>
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <ReplyStats message={message} />
        {children}
      </div>
    </div>
  );
}

export default function ForkPlayground() {
  const [phone, setPhone] = useState(false);
  const [viewer, setViewer] = useState(false);
  const [fail, setFail] = useState(false);
  const [threads, setThreads] = useState(initial);
  const [active, setActive] = useState(main);
  const [start, setStart] = useState(0);
  const [notice, setNotice] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const editor = useRef<ThreadComposerControllerApi>(null);

  const current = threads[active] ?? empty;
  const aside = active !== main;
  const visibleReplies = aside
    ? current.messages
        .slice(start)
        .map((row) =>
          row.role === "user" ? (
            <UserRow key={row.id} message={row} className="ring-1 ring-foreground/10" />
          ) : (
            <Reply key={row.id} message={row} />
          )
        )
    : null;

  function patch(id: string, change: Partial<Conversation>) {
    setThreads((all) => ({ ...all, [id]: { ...(all[id] ?? empty), ...change } }));
  }
  function open(id: string) {
    setActive(id);
    setStart(Math.max(0, (threads[id]?.messages.length ?? 0) - 2));
    requestAnimationFrame(() => {
      document.getElementById("aside-panel")?.scrollIntoView({ block: "nearest" });
    });
  }
  function close() {
    setActive(main);
    requestAnimationFrame(() => document.getElementById(`fork-${active}`)?.focus({ preventScroll: true }));
  }
  function send(id: string, text: string) {
    const conversation = threads[id] ?? empty;
    const source = threads.main.messages.find((row) => row.id === id);
    if (!text.trim() || viewer) return;
    if (fail) {
      patch(id, { error: true });
      throw new Error("Simulated send failure");
    }
    const answers = id !== main ? FORK_ANSWERS : THREAD_ANSWERS;
    const at = (conversation.messages.at(-1)?.at ?? source?.at ?? 0) + 60_000;
    const messages: ChatMessage[] = [
      ...conversation.messages,
      { id: `user-${conversation.messages.length}`, role: "user", text, at },
      {
        id: `reply-${conversation.messages.length}`,
        role: "assistant",
        text: answers[(conversation.messages.length / 2) % answers.length],
        at,
        durationMs: 7800,
      },
    ];
    patch(id, { messages, draft: "", content: undefined, error: false });
    requestAnimationFrame(() => {
      if (id !== main) document.getElementById("fork-composer")?.scrollIntoView({ block: "nearest" });
      else scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    });
  }
  function renderComposer(id: string) {
    const conversation = threads[id] ?? empty;
    const inline = id !== main;
    return (
      <div
        id={inline ? "fork-composer" : "main-composer"}
        className={inline ? "rounded-xl bg-background" : undefined}
        role="group"
        aria-label={inline ? "Fork composer" : "Main thread composer"}
        onKeyDown={(event) => {
          if (inline && event.key === "Escape" && !event.defaultPrevented) close();
        }}
      >
        <ThreadComposer
          key={id}
          draftScopeKey={id}
          controllerRef={inline ? undefined : editor}
          textareaPlaceholder={inline ? "Reply in this fork…" : undefined}
          initialInput={conversation.draft}
          initialComposerContent={conversation.content}
          autoFocus={inline && !conversation.messages.length}
          onInputChange={(draft) => patch(id, { draft, error: false })}
          onComposerContentChange={(content) => patch(id, { content })}
          onSubmit={({ text }) => send(id, text)}
          containerClassName="p-0"
          contentClassName="max-w-none"
          readOnlyWorkspace={{ kind: "local", branch: "main" }}
          showContextWindowMeter
          selectorsProps={{
            profiles: [profile],
            profileId: profile._id,
            pathId: "project",
            lockAgentContext: true,
            cliType: "claude-code",
            cliModel: conversation.model ?? "opus-5-6",
            onCliModelChange: (model) => patch(id, { model }),
            cliEffort: conversation.effort,
            onCliEffortChange: (effort) => patch(id, { effort }),
            mode: conversation.mode,
            onModeChange: (mode) => patch(id, { mode }),
          }}
        />
        {conversation.error && (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">
            Send failed. Turn off “Fail sends” and try again.
          </p>
        )}
      </div>
    );
  }

  return (
    <main className="flex h-dvh flex-col bg-muted/30 text-foreground">
      <header className="flex flex-wrap items-center gap-2 border-b bg-background px-4 py-3 text-xs">
        <a href={href(appRoute.playground())} className="flex items-center gap-2 text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Playground
        </a>
        <span className="text-muted-foreground">/</span>
        <h1 className="font-medium">Inline forks · Follow a fork</h1>
        <div className="ml-auto flex items-center gap-2 max-sm:w-full">
          <Button
            size="icon-sm"
            variant="ghost"
            title={phone ? "Desktop width" : "Phone width"}
            aria-label="Phone width"
            aria-pressed={phone}
            onClick={() => setPhone(!phone)}
          >
            {phone ? <Monitor /> : <Smartphone />}
          </Button>
          <Button
            size="xs"
            variant={viewer ? "secondary" : "ghost"}
            aria-pressed={viewer}
            onClick={() => {
              setViewer(!viewer);
              setActive(main);
            }}
          >
            Read only
          </Button>
          <Button size="xs" variant={fail ? "destructive" : "ghost"} aria-pressed={fail} onClick={() => setFail(!fail)}>
            Fail sends
          </Button>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              setActive(main);
              editor.current?.setInput("");
              setThreads(initial);

              setNotice("");
              setFail(false);
              setViewer(false);
              scroller.current?.scrollTo(0, 0);
            }}
          >
            <RotateCcw />
            Reset
          </Button>
        </div>
      </header>
      <section
        className={cn(
          "@container mx-auto flex min-h-0 w-full flex-1 flex-col overflow-hidden border-border bg-background sm:my-5 sm:rounded-2xl sm:border sm:shadow-xs",
          phone ? "max-w-[390px]" : "max-w-[820px]"
        )}
      >
        <div className="flex items-center gap-2 border-b px-4 py-3 text-sm font-medium @lg:px-7">
          <MessagesSquare className="size-4 text-muted-foreground" />
          Webhook retries
        </div>
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 @lg:px-8">
          <div className="flex flex-col gap-8">
            {threads.main.messages.map((message) => {
              if (message.role === "user") return <UserRow key={message.id} message={message} />;
              const id = message.id;
              const fork = threads[id] ?? empty;
              const expanded = active === id;
              const first = fork.messages[0];
              return (
                <article key={id}>
                  <Reply message={message}>
                    {!viewer && (
                      <>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button size="icon-xs" variant="ghost" title="Fork from here" aria-label="Fork from here">
                              <GitBranch />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent>
                            {["New thread", "New tab"].map((place) => (
                              <DropdownMenuItem key={place} onSelect={() => setNotice(place + " would open from this reply in Convoy.")}>
                                {place}
                              </DropdownMenuItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                        {!first && !expanded && (
                          <Button variant="ghost" size="xs" className="text-muted-foreground" id={`fork-${id}`} onClick={() => open(id)}>
                            <CornerDownRight />
                            {fork.draft ? "Resume draft" : "Fork inline"}
                          </Button>
                        )}
                      </>
                    )}
                  </Reply>
                  {(first || expanded) && (
                    <section className={cn("relative mt-2 @lg:ml-2 @lg:pl-9", expanded ? "@max-lg:-mx-4" : "ml-2 pl-5")}>
                      <span
                        className={cn(
                          "absolute top-0 left-0 h-4 w-4 rounded-bl-lg border-b border-l border-muted-foreground/50 @lg:w-8",
                          expanded && "@max-lg:hidden"
                        )}
                      />
                      <div
                        id={expanded ? "aside-panel" : undefined}
                        className={cn(
                          "scroll-my-3",
                          expanded &&
                            "border-y bg-foreground/[0.011] px-4 py-3 @max-lg:bg-muted/80 @lg:rounded-xl @lg:border @lg:px-3 dark:bg-foreground/[0.014]"
                        )}
                      >
                        <button
                          type="button"
                          id={`fork-${id}`}
                          aria-expanded={expanded}
                          title={first?.text}
                          onClick={() => (expanded ? close() : open(id))}
                          className="flex max-w-full cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-xs hover:bg-muted"
                        >
                          <ChevronRight className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-90")} />
                          <span className="min-w-0 truncate font-medium">{first?.text ?? "New fork"}</span>
                          {fork.draft && !expanded && !viewer && <span className="text-muted-foreground">Draft</span>}
                        </button>
                        {expanded && (
                          <div className="mt-2 flex flex-col gap-5">
                            {start > 0 && (
                              <button
                                type="button"
                                className="flex w-full cursor-pointer items-center gap-3 py-3 text-sm text-muted-foreground transition-colors hover:text-foreground"
                                onClick={() => setStart(0)}
                              >
                                <span className="h-px flex-1 bg-border" />
                                <span>Show earlier messages</span>
                                <span className="h-px flex-1 bg-border" />
                              </button>
                            )}
                            {first ? (
                              visibleReplies
                            ) : (
                              <p className="text-sm text-muted-foreground">Ask a side question here. The main thread stays unchanged.</p>
                            )}
                            {!viewer && renderComposer(id)}
                          </div>
                        )}
                      </div>
                    </section>
                  )}
                </article>
              );
            })}
          </div>
        </div>
        <footer className="px-4 py-3 @lg:px-8">
          {notice && (
            <div role="status" className="mb-2 flex items-center justify-between text-xs">
              {notice}
              <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setNotice("")}>
                <X />
              </Button>
            </div>
          )}
          {viewer ? <p className="text-xs text-muted-foreground">Read only</p> : renderComposer(main)}
        </footer>
      </section>
      <p className="hidden pb-4 text-center text-xs text-muted-foreground sm:block">
        OS-3069 · Simulated replies · Refresh resets the demo
      </p>
    </main>
  );
}
