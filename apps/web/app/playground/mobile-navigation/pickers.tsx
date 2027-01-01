import { Check, ChevronRight, ListChecks, MessagesSquare, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { useState, type ReactNode } from "react";
import { MobileSheet } from "@/components/blocks/mobile/mobile-sheet";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import type { Agent } from "./fixtures";

export function Picker({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const phone = useMediaQuery("(max-width: 599px)");
  const content = (
    <>
      <div className="flex items-center justify-between px-5 py-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button
          className="grid size-11 cursor-pointer place-items-center rounded-full hover:bg-muted"
          aria-label="Close"
          onClick={close}
        >
          <X size={19} />
        </button>
      </div>
      {children}
    </>
  );
  if (phone) {
    return (
      <MobileSheet title={title} description="Choose an option for this preview." open onClose={close}>
        {content}
      </MobileSheet>
    );
  }

  // Keep the desktop dialog inside the preview that opened it.
  return (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <Dialog.Overlay className="absolute inset-0 z-10 bg-foreground/15 backdrop-blur-[2px]" />
      <Dialog.Content
        aria-describedby={undefined}
        className="absolute inset-x-0 bottom-0 z-10 max-h-[90%] overflow-y-auto rounded-t-3xl border-t bg-background pt-1 pb-8 shadow-lg outline-none"
      >
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        {content}
      </Dialog.Content>
    </Dialog.Root>
  );
}

export function Choice({
  children,
  selected,
  choose,
}: {
  children: ReactNode;
  selected?: boolean;
  choose: () => void;
}) {
  return (
    <button
      className="flex min-h-12 w-full cursor-pointer items-center gap-3 px-5 text-left text-[15px] hover:bg-muted"
      onClick={choose}
    >
      {children}
      {selected && <Check className="ml-auto text-foreground" size={18} />}
      {selected === undefined && <ChevronRight className="ml-auto text-muted-foreground" size={17} />}
    </button>
  );
}

export function CreatePicker({
  close,
  create,
  task,
}: {
  close: () => void;
  create: (title: string, agent?: Agent) => void;
  task?: string;
}) {
  const [mode, setMode] = useState(task ? "New thread" : "Create");
  const [agent, setAgent] = useState<Agent>("Codex");
  const [title, setTitle] = useState("");
  const thread = mode === "New thread";
  return (
    <Picker title={mode} close={close}>
      {mode === "Create" ? (
        <>
          <Choice choose={() => setMode("New task")}>
            <ListChecks size={19} />
            New task
          </Choice>
          <Choice choose={() => setMode("New thread")}>
            <MessagesSquare size={19} />
            New thread
          </Choice>
        </>
      ) : (
        <form
          className="space-y-4 px-5 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (title.trim()) create(title.trim(), thread ? agent : undefined);
          }}
        >
          {task && <p className="text-sm text-muted-foreground">{task}</p>}
          <textarea
            autoFocus
            rows={3}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            aria-label={thread ? "Message" : "Task title"}
            className="w-full resize-none rounded-xl border bg-muted/60 p-3 text-base"
            placeholder={thread ? "What should the agent do?" : "Task title"}
          />
          {thread && (
            <div className="flex gap-2">
              {(["Codex", "Claude Code"] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  className="min-h-11 cursor-pointer rounded-lg border px-3 text-sm aria-pressed:bg-muted aria-pressed:font-semibold"
                  aria-pressed={agent === name}
                  onClick={() => setAgent(name)}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          <button
            disabled={!title.trim()}
            className="min-h-11 w-full cursor-pointer rounded-xl bg-primary text-sm font-medium text-primary-foreground disabled:opacity-40"
          >
            {thread ? "Start thread" : "Create task"}
          </button>
        </form>
      )}
    </Picker>
  );
}
