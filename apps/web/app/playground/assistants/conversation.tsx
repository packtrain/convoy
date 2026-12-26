import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronDown,
  Copy,
  CornerDownRight,
  Ellipsis,
  FileText,
  GitMerge,
  GitPullRequest,
  Paperclip,
  SquareCheckBig,
  Pencil,
  Plus,
  Quote,
  X,
} from "lucide-react";
import Image from "next/image";
import { Message, MessageContent, MessageActions } from "@/components/ai-elements/message";
import {
  PromptInputButton,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { RunStats } from "@/components/blocks/thread/message-parts/components/run-stats";
import { UserMessageFooter } from "@/components/blocks/thread/message-parts/components/user-message-footer";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { useIsMobile } from "@/hooks/browser/use-mobile";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupTextarea } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { useEnterToSubmitTextarea } from "@/hooks/ui/use-enter-to-submit-textarea";
import { cn } from "@/lib/utils";
import cover from "./cover.webp";
import { AssistantAvatar } from "./assistant-avatar";
import type { Assistant, Chat, RunMessage, Attachment } from "./assistant";
import { SheetMenu, SheetMenuItem, SheetMenuSub } from "@/components/blocks/mobile/mobile-sheet-menu";
import { RunPicker, validEffort } from "./model-select";

type Props = { assistant: Assistant; update: (patch: Partial<Assistant>) => void };
const empty: Chat = { messages: [], draft: "" };

export function Conversation({ assistant, update }: Props) {
  const { name, review, messages, job, sides } = assistant;
  const [preview, setPreview] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const mainInput = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = transcript.current;
    if (node) node.scrollTop = 0;
  }, [messages.length, review?.decision]);

  function edit(text: string) {
    update({ draft: text });
    mainInput.current?.focus();
  }

  return (
    <section aria-label={`Conversation with ${name}`} className="@container flex min-h-0 flex-1 flex-col">
      <div ref={transcript} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto">
        <div
          role="log"
          className="mx-auto flex min-h-full w-full max-w-3xl shrink-0 flex-col gap-6 px-4 py-5 text-sm @lg:gap-8 @lg:py-7"
        >
          {!messages.length && (
            <div className="my-auto grid justify-items-center gap-4 text-center">
              <AssistantAvatar portrait={assistant.portrait} tint={assistant.tint} className="size-20" />
              <h2 className="text-lg font-semibold wrap-anywhere">
                {job ? name : `What should ${name} take care of?`}
              </h2>
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {job || "Give your assistant a job in the first message."}
              </p>
            </div>
          )}
          {messages.map((message, i) => {
            if (message.user) return <UserMessage key={i} message={message} onEdit={() => edit(message.text)} />;
            const chat = sides?.[i] ?? empty;
            return (
              <div key={i} className="flex flex-col gap-2">
                <Message from="assistant" className="gap-3">
                  <MessageContent className="gap-3 leading-relaxed">
                    <p className="whitespace-pre-wrap wrap-anywhere">{message.text}</p>
                    {message.release && review && (
                      <>
                        <button
                          onClick={() => setPreview(true)}
                          className="group w-[min(100%,25rem)] cursor-pointer overflow-hidden rounded-lg border text-left hover:bg-muted"
                        >
                          <Image
                            src={cover}
                            unoptimized
                            loading="eager"
                            alt="A Convoy truck crossing a mountain bridge at sunset"
                            className="aspect-[3.4] w-full object-cover"
                          />
                          <span className="flex items-center gap-2.5 px-3 py-2">
                            <FileText className="size-4 shrink-0 text-muted-foreground" />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium">
                                Release notes · Browser sign-in
                              </span>
                              <span className="block text-xs text-muted-foreground">Markdown · Private draft</span>
                            </span>
                            <ArrowUpRight className="ml-auto size-4 text-muted-foreground group-hover:text-foreground" />
                          </span>
                        </button>
                        <p>Can I check the release date with Maya?</p>
                        <Question
                          review={review}
                          onChange={(patch) => update({ review: { ...review, ...patch } })}
                        />
                      </>
                    )}
                  </MessageContent>
                  <ReplyActions
                    message={message}
                    expanded={open === i}
                    onSide={() => setOpen(open === i ? null : i)}
                    onQuote={() => edit("> " + message.text + "\n\n")}
                    onRemember={() =>
                      update({ memory: [assistant.memory, message.text].filter(Boolean).join("\n\n") })
                    }
                    saved={assistant.memory.includes(message.text)}
                  />
                </Message>
                {(open === i || chat.messages.length > 0 || !!chat.attachments?.length || chat.draft) && (
                  <div className="ml-1 border-l pl-3 @lg:pl-5">
                    <button
                      className="mb-2 flex w-full cursor-pointer items-center gap-2 py-1 text-xs font-medium text-muted-foreground hover:text-foreground"
                      onClick={() => setOpen(open === i ? null : i)}
                      aria-expanded={open === i}
                    >
                      <ChevronDown className={cn("size-3.5 shrink-0", open !== i && "-rotate-90")} />
                      <span className="truncate">
                        {open === i ? "Side chat" : chat.messages[0]?.text || "Side chat"}
                      </span>
                      {open !== i && (chat.draft || !!chat.attachments?.length) && (
                        <span className="text-warning">Draft</span>
                      )}
                    </button>
                    {open === i && (
                      <div className="flex min-w-0 flex-col gap-4">
                        {chat.messages.map((m, index) =>
                          m.user ? (
                            <UserMessage key={index} message={m} />
                          ) : (
                            <Message key={index} from="assistant">
                              <MessageContent className="wrap-anywhere">{m.text}</MessageContent>
                              <ReplyActions message={m} />
                            </Message>
                          )
                        )}
                        <Composer assistant={assistant} update={update} side={i} />
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-3 pt-2 pb-4 @lg:px-4 @lg:pb-6">
        <Composer assistant={assistant} update={update} mainInput={mainInput} />
      </div>
      {preview && <ReleaseNotes name={name} onClose={() => setPreview(false)} />}
    </section>
  );
}

function ReleaseNotes({ name, onClose }: { name: string; onClose: () => void }) {
  const mobile = useIsMobile();
  const title = "Release notes · Browser sign-in";
  const description = "Private draft by " + name;
  const content = (
    <>
      <Image src={cover} unoptimized alt="" className="w-full rounded-lg" />
      <h2 className="text-xl font-semibold">Sign in from your browser</h2>
      <p>
        Run <code>convoy login</code> and finish signing in from your browser. The CLI picks up your account when
        you return to the terminal.
      </p>
      <p>Already using a token in CI? Your workflow stays the same.</p>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <GitMerge className="size-4" /> #842 · Open browser on CLI login
      </div>
    </>
  );
  return mobile ? (
    <MobileSheet open onClose={onClose} title={title} description={description}>
      <div className="grid gap-4 px-4 pt-4">
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="text-muted-foreground">{description}</p>
        </div>
        {content}
      </div>
    </MobileSheet>
  ) : (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  );
}

type Review = NonNullable<Assistant["review"]>;
function Question({ review, onChange }: { review: Review; onChange: (patch: Partial<Review>) => void }) {
  const [edit, setEdit] = useState<string | null>(null);
  const { decision, question } = review;
  if (decision)
    return (
      <div role="status" className="flex items-center gap-1.5 px-3 py-2 text-[13px] text-muted-foreground">
        <Check className="size-4" />
        {decision === "sent" ? "Sent to Maya. Waiting for her reply." : "Skipped. Nothing was shared."}
      </div>
    );
  return (
    <div className="w-[min(100%,28rem)] rounded-lg border px-3.5 py-3 text-sm">
      <div className="mb-2 text-xs text-muted-foreground">
        Send only this question to <span className="font-medium text-foreground">Maya Chen</span>
      </div>
      {edit === null ? (
        <p className="whitespace-pre-wrap wrap-anywhere">{question}</p>
      ) : (
        <Textarea aria-label="Question for Maya" value={edit} onChange={(e) => setEdit(e.target.value)} />
      )}
      <div className="mt-3 flex items-center gap-1.5">
        {edit === null ? (
          <>
            <Button size="sm" onClick={() => onChange({ decision: "sent" })}>
              Ask Maya
            </Button>
            <Button variant="outline" size="sm" onClick={() => setEdit(question)}>
              Edit
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto text-muted-foreground"
              onClick={() => onChange({ decision: "skipped" })}
            >
              Skip
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              disabled={!edit.trim()}
              onClick={() => {
                onChange({ question: edit.trim() });
                setEdit(null);
              }}
            >
              Save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
              Cancel
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

function UserMessage({
  message: { model, at, profile, text, effort, attachments },
  onEdit,
}: {
  message: RunMessage;
  onEdit?: () => void;
}) {
  return (
    <Message from="user">
      <Attachments items={attachments} />
      {text && <MessageContent className="whitespace-pre-wrap wrap-anywhere">{text}</MessageContent>}
      <MessageActions className="justify-end gap-2 text-muted-foreground">
        {onEdit && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Edit as new message"
            title="Edit as new message"
            onClick={onEdit}
          >
            <Pencil className="size-3.5" />
          </Button>
        )}
        <UserMessageFooter
          cliType={model.cli}
          cliModel={model.id}
          cliEffort={effort}
          profileName={profile}
          createdAt={at}
        />
      </MessageActions>
    </Message>
  );
}

function ReplyActions({
  message: { model, at, text, effort },
  expanded,
  onSide,
  onQuote,
  onRemember,
  saved,
}: {
  message: RunMessage;
  expanded?: boolean;
  onSide?: () => void;
  onQuote?: () => void;
  onRemember?: () => void;
  saved?: boolean;
}) {
  const [menu, setMenu] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
    setTimeout(() => setCopy("idle"), 1800);
  }
  return (
    <MessageActions className="flex-wrap text-xs text-muted-foreground">
      <RunStats metadata={{}} cliType={model.cli} cliModel={model.id} cliEffort={effort} timestamp={at} />
      <Button variant="ghost" size="icon-xs" aria-label="Copy response" title="Copy response" onClick={copyText}>
        {copy === "copied" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
      </Button>
      {copy === "failed" && <span role="status">Copy unavailable</span>}
      {onSide && (
        <>
          <Button variant="ghost" size="xs" aria-expanded={expanded} onClick={onSide}>
            <CornerDownRight className="size-3.5" />
            Side chat
          </Button>
          <SheetMenu
            open={menu}
            onOpenChange={setMenu}
            title="Message actions"
            description="Quote or save this reply."
            contentClassName="w-48"
            trigger={
              <Button variant="ghost" size="icon-xs" aria-label="Message actions">
                <Ellipsis />
              </Button>
            }
          >
            <SheetMenuItem
              onClick={() => {
                setMenu(false);
                onQuote?.();
              }}
            >
              <Quote /> Quote in reply
            </SheetMenuItem>
            <SheetMenuItem
              disabled={saved}
              onClick={() => {
                setMenu(false);
                onRemember?.();
              }}
            >
              <Brain />
              {saved ? "Saved to memory" : "Save to memory"}
            </SheetMenuItem>
          </SheetMenu>
        </>
      )}
    </MessageActions>
  );
}

function Composer({
  assistant,
  update,
  side: sideIndex,
  mainInput,
}: Props & { mainInput?: RefObject<HTMLTextAreaElement | null>; side?: number }) {
  const { name, review, job, memory: savedMemory } = assistant;
  const side = sideIndex !== undefined;
  const chat = side ? (assistant.sides?.[sideIndex] ?? empty) : assistant;
  const { messages, draft } = chat;
  const { profile } = assistant;
  const attachments = chat.attachments ?? [];
  const model = chat.nextModel ?? assistant.model;
  const effort = validEffort(model, chat.nextEffort ?? assistant.effort);
  const sideInput = useRef<HTMLTextAreaElement>(null);
  const input = mainInput ?? sideInput;
  useLayoutEffect(() => {
    if (side) {
      input.current?.focus({ preventScroll: true });
      input.current?.parentElement?.scrollIntoView({ block: "nearest" });
    }
  }, [side, messages.length, input]);
  function change(patch: Partial<Chat>) {
    if (side) update({ sides: { ...assistant.sides, [sideIndex]: { ...chat, ...patch } } });
    else update(patch);
  }
  function send() {
    const text = draft.trim();
    if (!text && !attachments.length) return;
    const memory = text.match(/^remember\s+(?:that\s+)?(.+)/i)?.[1];
    let reply = "What should I do next?";
    const patch: Partial<Assistant> = {};
    if (side) {
      reply = review
        ? "The PR added browser sign-in. The rollout date still needs confirmation, so I left it out of the draft."
        : "I’ll keep this discussion separate from the main conversation.";
    } else if (!text) {
      reply = "What would you like me to check in the attachment?";
    } else if (!job) {
      patch.job = text;
      reply = "I've added that to my responsibilities. Is there anything I should remember before I start?";
    } else if (memory) {
      patch.memory = [savedMemory, memory].filter(Boolean).join("\n\n");
      reply = "I'll remember that. You can remove it in Settings.";
    } else if (/what.*remember/i.test(text)) {
      reply = savedMemory || "I don't have any saved memories yet.";
    } else if (review && /^(pause|resume)\b/i.test(text)) {
      const paused = /^pause/i.test(text);
      patch.review = { ...review, paused };
      reply = paused
        ? "I've paused daily checks. Your private tasks are unchanged."
        : "I'll check merges daily at 9 AM again.";
    } else if (review) {
      reply =
        review.decision === "sent"
          ? "I'm waiting for Maya to confirm the release date. I'll update the sign-in example when she replies."
          : "The release note is ready. I'll keep it private until we know the release date.";
    } else if (name === "Triage") {
      reply =
        "Both reports mention notifications disappearing after a project switch. One is on mobile and the other is on desktop.";
    }
    if (!assistant.messages.length && model.cli !== assistant.model.cli) {
      patch.model = model;
      patch.effort = validEffort(model, assistant.effort);
    }
    const run = { at: Date.now(), model, profile, effort };
    const next = {
      draft: "",
      nextModel: undefined,
      nextEffort: undefined,
      attachments: undefined,
      messages: [...messages, { ...run, user: true, text, attachments }, { ...run, text: reply }],
    };
    if (side) change(next);
    else update({ ...patch, ...next });
    input.current?.focus();
  }
  const onKeyDown = useEnterToSubmitTextarea({ onSubmit: send });
  const placeholder = side ? "Ask in side chat" : `Message ${name}`;
  return (
    <InputGroup className="edge-quiet overflow-hidden bg-thread-composer-input has-[[data-slot=input-group-control]:focus-visible]:border-ring/25 has-[[data-slot=input-group-control]:focus-visible]:ring-0 dark:bg-thread-composer-input">
      <Attachments
        items={attachments}
        onRemove={(index) => change({ attachments: attachments.filter((_, i) => i !== index) })}
      />
      <InputGroupTextarea
        ref={input}
        aria-label={placeholder}
        placeholder={placeholder}
        className="max-h-48 flex-none p-4 leading-6"
        rows={1}
        value={draft}
        onChange={(e) => change({ draft: e.target.value })}
        onKeyDown={onKeyDown}
      />
      <PromptInputFooter className="[contain:inline-size]">
        <PromptInputTools className="min-w-0">
          <AttachMenu
            assistant={assistant}
            onAttach={(items) => change({ attachments: [...attachments, ...items] })}
          />
          <RunPicker assistant={assistant} model={model} effort={effort} change={change} />
        </PromptInputTools>
        <PromptInputSubmit
          type="button"
          disabled={!draft.trim() && !attachments.length}
          onClick={send}
          aria-label={side ? "Send in side chat" : "Send message"}
        />
      </PromptInputFooter>
    </InputGroup>
  );
}

function Attachments({ items, onRemove }: { items?: Attachment[]; onRemove?: (index: number) => void }) {
  if (!items?.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-1.5", onRemove ? "w-full px-3 pt-3" : "justify-end")}>
      {items.map(({ name, kind }, index) => {
        const Icon = kind === "file" ? Paperclip : kind === "pr" ? GitPullRequest : SquareCheckBig;
        return (
          <span
            key={index}
            className="flex max-w-full items-center gap-1.5 rounded-lg border bg-background px-2 py-1 text-xs"
          >
            <Icon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{name}</span>
            {onRemove && (
              <button className="cursor-pointer" aria-label={"Remove " + name} onClick={() => onRemove(index)}>
                <X className="size-3.5" />
              </button>
            )}
          </span>
        );
      })}
    </div>
  );
}

function AttachMenu({ assistant, onAttach }: { assistant: Assistant; onAttach: (items: Attachment[]) => void }) {
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const tasks = [
    ...new Set([...(assistant.tasks ?? []).map((t) => t.title), "OS-3233 · Assistants", "OS-2877 · Quick open"]),
  ];
  const pulls = ["#842 · Open browser on CLI login", "#841 · Update the sign-in example"];
  return (
    <>
      <input
        hidden
        type="file"
        multiple
        ref={input}
        onChange={(e) => {
          onAttach(Array.from(e.target.files ?? [], (file) => ({ kind: "file", name: file.name })));
          e.target.value = "";
        }}
      />
      <SheetMenu
        open={open}
        onOpenChange={setOpen}
        title="Attach"
        description="Choose what to attach to your message."
        contentClassName="w-52"
        trigger={
          <PromptInputButton aria-label="Open attach menu" className="size-7" title="Attach">
            <Plus className="size-4" />
          </PromptInputButton>
        }
      >
        <SheetMenuItem
          onClick={() => {
            setOpen(false);
            input.current?.click();
          }}
        >
          <Paperclip />
          Attach files or photos
        </SheetMenuItem>
        <SheetMenuSub
          subKey="task"
          title="Attach task"
          trigger={
            <>
              <SquareCheckBig />
              Attach task
            </>
          }
          contentClassName="w-72"
        >
          {tasks.map((name) => (
            <SheetMenuItem
              key={name}
              onClick={() => {
                onAttach([{ kind: "task", name }]);
                setOpen(false);
              }}
            >
              <SquareCheckBig />
              <span className="truncate">{name}</span>
            </SheetMenuItem>
          ))}
        </SheetMenuSub>
        <SheetMenuSub
          subKey="pr"
          title="Attach pull request"
          trigger={
            <>
              <GitPullRequest />
              Attach pull request
            </>
          }
          contentClassName="w-72"
        >
          {pulls.map((name) => (
            <SheetMenuItem
              key={name}
              onClick={() => {
                onAttach([{ kind: "pr", name }]);
                setOpen(false);
              }}
            >
              <GitPullRequest />
              <span className="truncate">{name}</span>
            </SheetMenuItem>
          ))}
        </SheetMenuSub>
      </SheetMenu>
    </>
  );
}
