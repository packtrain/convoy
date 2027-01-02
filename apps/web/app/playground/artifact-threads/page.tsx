"use client";

import { useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, FileText, MessageSquare, PanelRight, Plus, X } from "lucide-react";
import { QuoteSelectionButton } from "@/components/blocks/thread/thread-quotes/quote-selection-button";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ThreadComposer, type ThreadComposerControllerApi } from "@/components/blocks/thread/thread-composer";
import { splitQuotes } from "@/components/blocks/thread/thread-quotes/quote-markdown";
import { SentQuote } from "@/components/blocks/thread/thread-quotes/quote-preview";
import { ArtifactCommentsRail, type CommentSort } from "@/components/blocks/artifacts/artifact-comments/artifact-comments-rail";
import type { ArtifactComment, ArtifactCommentThread } from "@/lib/artifacts/hooks/use-artifact-comments";
import type { CliTypeSlug } from "@/lib/cli-runtime-ui/registry";
import type { Id } from "@/convex/_generated/dataModel";
import { cn } from "@/lib/utils";

const original = "Pick the one you have an account for. You only need one to get started.";
const revision = "Choose an agent you have an account for. You can add another later.";
const artifact = { artifactId: "agent-setup" as Id<"artifacts">, name: "Agent setup" };
const profile = {
  _id: "playground" as Id<"cliProfiles">,
  name: "workstation",
  hostname: "workstation.local",
  isOnline: true,
  appVersion: "0.273.0",
  paths: [{ id: "p1", path: "~/src/convoy", label: "convoy" }],
};

function comment(id: string, authorName: string, content: string, text?: string, minutes = 0): ArtifactComment {
  return {
    _id: id as Id<"artifactComments">,
    _creationTime: Date.now(),
    updatedAt: Date.now(),
    artifactId: artifact.artifactId,
    authorId: authorName as Id<"users">,
    authorName,
    authorAvatarUrl: null,
    content,
    createdAt: Date.now() - minutes * 60000,
    isEdited: false,
    status: "open",
    canEdit: false,
    canDelete: false,
    anchor: text ? { text, prefix: "", suffix: "", startOffset: 0, endOffset: text.length } : undefined,
  };
}
function initialComments(): ArtifactCommentThread[] {
  return [
    {
      root: comment("heading", "Maya Chen", "Can we make it clear that this choice isn’t permanent?", "Choose your agent", 45),
      replies: [comment("reply", "Pavlo Tkhir", "Yes, mention that they can add another later.", undefined, 38)],
    },
    {
      root: comment("intro", "Pavlo Tkhir", "Use “agent” here so the instructions make sense on their own.", "Pick the one", 25),
      replies: [],
    },
    {
      root: { ...comment("continue", "Alex Kim", "Use the agent’s name on the button.", "Continue", 12), status: "resolved" },
      replies: [],
    },
  ];
}
type Conversation = { id: number; title: string; turns: { text: string; answer: string }[] };
const initial: Conversation[] = [
  {
    id: 1,
    title: "Refine the agent picker",

    turns: [
      {
        text: "What’s missing from the agent setup step?",
        answer: "The copy explains how to start, but it leaves one question open. Can I change my mind later?",
      },
      {
        text: "How would you handle that?",
        answer: "I’d keep the heading and change the two sentences below it. That’s where people decide which account to use.",
      },
    ],
  },
  {
    id: 2,
    title: "Name the primary action",

    turns: [
      {
        text: "Should the button just say Continue?",
        answer: "Use “I’ve set up Claude Code” when Claude Code is selected. It tells the reader what they’re confirming.",
      },
    ],
  },
  {
    id: 3,
    title: "Review the setup steps",

    turns: [
      {
        text: "Where does the agent picker belong?",
        answer: "Put it after sign-in and before project selection. That way we can show setup instructions for the chosen agent.",
      },
    ],
  },
];

export default function ArtifactThreadsPlayground() {
  const [threads, setThreads] = useState(initial);
  const [{ active, initialInput }, selectThread] = useState({ active: 1, initialInput: "" });
  const [panel, setPanel] = useState<"thread" | "comments" | "closed">();
  const [edited, setEdited] = useState(false);
  const [comments, setComments] = useState(initialComments);
  const [activeComment, setActiveComment] = useState<Id<"artifactComments"> | null>(null);
  const [pending, setPending] = useState(false);
  const [sort, setSort] = useState<CommentSort>("natural");
  const [showResolved, setShowResolved] = useState(true);
  const [cliType, setCliType] = useState<CliTypeSlug>("codex");
  const article = useRef<HTMLElement>(null);
  const drafts = useRef(new Map<number, string>());
  function setActive(id: number) {
    selectThread({ active: id, initialInput: drafts.current.get(id) ?? "" });
  }
  const composer = useRef<ThreadComposerControllerApi>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const thread = threads.find((item) => item.id === active)!;
  const { turns } = thread;
  const reviewing = panel === "comments";
  function anchored(id: string, text: string) {
    const root = comments.find((item) => item.root._id === id)?.root;
    if (!reviewing || !root || (root.status === "resolved" && !showResolved)) return text;
    return (
      <span
        onClick={() => setActiveComment(root._id)}
        className={cn(
          "cursor-pointer",
          root.status === "resolved"
            ? "bg-highlight/10"
            : activeComment === id
              ? "bg-highlight/60 ring-1 ring-highlight"
              : "bg-highlight/35"
        )}
      >
        {text}
      </span>
    );
  }
  function start() {
    const blank = threads.find((item) => !item.turns.length && !drafts.current.get(item.id));
    const id = blank?.id ?? threads.length + 1;
    if (!blank) setThreads([{ id, title: "New thread", turns: [] }, ...threads]);
    setActive(id);
  }
  function stageComments() {
    const batch = comments
      .map(({ root, replies }) =>
        [
          root.anchor && "“" + root.anchor.text + "”",
          root.authorName + (root.status === "resolved" ? " (resolved)" : "") + ": " + root.content,
          ...replies.map((reply) => reply.authorName + ": " + reply.content),
        ]
          .filter(Boolean)
          .join("\n")
      )
      .join("\n\n");
    const input = composer.current;
    const current = input?.getInput() ?? "";
    if (!current.includes(batch)) {
      const next = [current, batch].filter(Boolean).join("\n\n");
      drafts.current.set(active, next);
      input?.setInput(next);
    }
    setPanel("thread");
    requestAnimationFrame(() => composer.current?.focus());
  }
  function send(text: string) {
    if (!text.trim()) return;
    const edit = /^((can|could|would) you )?(please )?(edit|change|rewrite|update|revise|apply|improve|shorten|address|fix|make)\b/im.test(
      text.trim()
    );
    if (edit) setEdited(true);
    const answer = edit
      ? "I updated the introduction to say you can add another agent later."
      : edited
        ? "The introduction now explains that you can add another agent later."
        : "I’d clarify that choosing one agent now still leaves the other option available.";
    drafts.current.delete(active);
    setThreads([
      { ...thread, title: turns.length ? thread.title : text.trim().slice(0, 50), turns: [...turns, { text, answer }] },
      ...threads.filter((item) => item.id !== active),
    ]);
    requestAnimationFrame(() => transcript.current?.scrollTo({ top: transcript.current.scrollHeight }));
  }
  return (
    <main className="flex h-dvh bg-background text-sm text-foreground">
      <section className={cn("min-w-0 flex-1 flex-col", panel === "thread" || reviewing ? "hidden md:flex" : "flex")}>
        <header className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
          <FileText className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-medium">Agent setup</span>
          <span className="text-xs text-muted-foreground">v{edited ? 5 : 4}</span>
          <div className="flex-1" />
          <Button
            size="sm"
            variant={reviewing ? "secondary" : "ghost"}
            aria-label="Comments"
            onClick={() => setPanel(reviewing ? "closed" : "comments")}
          >
            <MessageSquare />
            {comments.length}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setPanel(panel === "thread" || (!panel && window.matchMedia("(min-width: 768px)").matches) ? "closed" : "thread")
            }
          >
            <PanelRight /> Thread
          </Button>
        </header>
        <div className="overflow-y-auto">
          <article ref={article} className="mx-auto max-w-2xl space-y-4 px-6 py-10 text-[15px] leading-7 md:px-10">
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              Onboarding <ChevronRight className="size-3" /> Step 2 of 4
            </div>
            <h1 className="text-3xl font-semibold tracking-tight">{anchored("heading", "Choose your agent")}</h1>
            <p>
              {edited ? (
                revision
              ) : (
                <>
                  {anchored("intro", "Pick the one")}
                  {original.slice("Pick the one".length)}
                </>
              )}
            </p>
            <h2 className="pt-4 text-xl font-semibold tracking-tight">Connect an account</h2>
            <p>Select an agent to see its installation and sign-in instructions.</p>
            <ul className="list-disc space-y-2 pl-5 marker:text-muted-foreground">
              <li>
                <strong>Claude Code</strong> uses your Anthropic account.
              </li>
              <li>
                <strong>Codex CLI</strong> uses your OpenAI account.
              </li>
            </ul>
            <h2 className="pt-4 text-xl font-semibold tracking-tight">{anchored("continue", "Continue")}</h2>
            <p>
              Once you’ve signed in, return to Convoy and choose <strong>I’ve set up Claude Code</strong> or{" "}
              <strong>I’ve set up Codex CLI</strong>.
            </p>
            <p>Next, pick the project you want to work on.</p>
          </article>
          <QuoteSelectionButton
            rootRef={article}
            onQuote={(quote) => {
              setPanel("thread");
              requestAnimationFrame(() => composer.current?.insertQuote(quote));
            }}
          />
        </div>
      </section>
      {reviewing && (
        <ArtifactCommentsRail
          className="w-full border-l md:w-[clamp(360px,34vw,500px)]"
          threads={comments}
          detachedIds={new Set(edited ? ["intro"] : [])}
          anchorPositions={new Map(comments.map(({ root }, i) => [root._id, i]))}
          activeId={activeComment}
          onActivate={setActiveComment}
          sort={sort}
          onSortChange={setSort}
          showResolved={showResolved}
          onShowResolvedChange={setShowResolved}
          pending={pending ? { anchor: null } : null}
          onStartGeneralComment={() => setPending(true)}
          onCancelPending={() => setPending(false)}
          onSubmitPending={async (content) => {
            setComments([...comments, { root: comment(crypto.randomUUID(), "You", content), replies: [] }]);
            setPending(false);
          }}
          onReply={async (id, content) =>
            setComments(
              comments.map((t) => (t.root._id === id ? { ...t, replies: [...t.replies, comment(crypto.randomUUID(), "You", content)] } : t))
            )
          }
          onUpdate={async () => {}}
          onDelete={async () => {}}
          onSetStatus={async (id, status) =>
            setComments(comments.map((t) => (t.root._id === id ? { ...t, root: { ...t.root, status } } : t)))
          }
          onClose={() => setPanel("closed")}
          headerAction={
            <Button size="xs" variant="outline" onClick={stageComments} title={`Send all comments to ${thread.title}`}>
              Send all to thread
            </Button>
          }
        />
      )}
      <aside
        className={cn(
          "w-full flex-col border-l bg-background md:w-[clamp(360px,34vw,500px)]",
          panel === "thread" ? "flex" : panel ? "hidden" : "hidden md:flex"
        )}
      >
        <header className="flex h-10 shrink-0 items-center gap-1 border-b px-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" className="min-w-0 gap-1.5 px-2 text-sm font-medium" aria-label="Switch threads">
                <span className="truncate">{thread.title}</span>
                <ChevronDown className="size-3.5 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuLabel>Threads about Agent setup</DropdownMenuLabel>
              {threads.map((item) => (
                <DropdownMenuItem key={item.id} onSelect={() => setActive(item.id)}>
                  <span className="flex-1 truncate">{item.title}</span>
                  {active === item.id && <Check />}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={start}>
                <Plus />
                New thread
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button className="ml-auto" size="icon-sm" variant="ghost" title="New thread" aria-label="New thread" onClick={start}>
            <Plus />
          </Button>
          <Button size="icon-sm" variant="ghost" title="Close thread" aria-label="Close thread" onClick={() => setPanel("closed")}>
            <X />
          </Button>
        </header>
        <div key={active} ref={transcript} className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4 leading-6">
          {!turns.length && (
            <p className="mt-12 text-center text-muted-foreground">Ask about Agent setup or select text in the artifact to add it here.</p>
          )}
          {turns.map((turn, i) => (
            <div key={i} className="space-y-3">
              <div className="ml-auto w-fit max-w-[92%] rounded-2xl bg-muted px-4 py-2.5 whitespace-pre-wrap wrap-anywhere">
                {splitQuotes(turn.text).map((part, j, parts) =>
                  part.type === "text" ? part.value : <SentQuote key={j} text={part.text} first={j === 0} last={j === parts.length - 1} />
                )}
              </div>
              <p>{turn.answer}</p>
            </div>
          ))}
        </div>
        <ThreadComposer
          key={active}
          controllerRef={composer}
          initialInput={initialInput}
          onInputChange={(value) => drafts.current.set(active, value)}
          onSubmit={({ text }) => send(text)}
          textareaPlaceholder="Ask about this artifact…"
          initialAttachedArtifacts={[artifact]}
          isAttachedArtifactsRemovable={false}
          containerClassName="p-3"
          contentClassName="max-w-none"
          textareaClassName="min-h-[72px] p-3"
          selectorsProps={{
            profiles: [profile],
            profileId: profile._id,
            pathId: "p1",
            cliType,
            mode: undefined,
            cliModel: undefined,
            onCliTypeChange: setCliType,
            onModeChange: () => {},
          }}
        />
      </aside>
    </main>
  );
}
