import type { ComponentProps } from "react";
import { ConversationEmptyState } from "@/components/ai-elements/conversation";
import { ThreadComposer } from "@/components/blocks/thread/thread-composer";
import { ThreadHeader } from "@/components/blocks/thread/thread-header";
import { ThreadMiniPreview } from "@/components/blocks/thread/thread-mini-preview";
import { ConnectionPreview } from "./connection-preview";

type SetupProps = {
  organization: string;
  tui: boolean;
  step: "connect" | "goal";
  project: string;
  prefix: string;
  /** The goal step's real new-thread composer (use-setup-composer.ts). */
  composer: ComponentProps<typeof ThreadComposer>;
  /** The linked setup thread, shown in place of the composer once it starts. */
  thread: ComponentProps<typeof ThreadMiniPreview> | undefined;
};

const copy = {
  connect: [
    "What does Convoy connect to?",
    "The CLI runs on your machine. It reports which coding agents are available and runs them in the folder you choose.",
  ],
  goal: ["Your first thread", "Your agent gets this message. Edit it here or change your goal."],
  running: ["Your first thread", "Approve the agent's commands here as it plans your tasks."],
};

export default function SetupPreview({ step, organization, project, prefix, tui, composer, thread }: SetupProps) {
  const [title, description] = copy[thread ? "running" : step];
  return (
    <section className="hidden min-h-[650px] min-w-0 flex-col overflow-hidden border-l border-border/50 bg-black/[0.01] dark:bg-black/10 pt-[clamp(40px,8vh,70px)] pl-12 lg:flex">
      <div className="mb-10 max-w-lg pr-8">
        <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {/* On connect, pb-[58px] puts the walkthrough caption on the Back / Skip line (measured against the form's py-14). */}
      <div className={`flex flex-1 flex-col pr-12 ${step === "connect" ? "pb-[58px]" : "pb-[min(8vh,70px)]"}`}>
        {step === "connect" ? (
          <ConnectionPreview key={String(tui)} tui={tui} organization={organization} project={project} prefix={prefix} />
        ) : (
          // Absolute inner box: the thread scrolls inside instead of growing the panel.
          <div className="relative min-h-[480px] flex-1 overflow-hidden rounded-xl border bg-background text-foreground shadow-xl">
            <div className="absolute inset-0 flex flex-col">
              {thread ? (
                <ThreadMiniPreview {...thread} />
              ) : (
                <>
                  <ThreadHeader title="New thread" />
                  <div className="flex flex-1 items-center justify-center px-6">
                    <ConversationEmptyState
                      className="size-auto p-0"
                      title="New thread"
                      description="Send a message to start a conversation through your CLI."
                    />
                  </div>
                  <ThreadComposer {...composer} />
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
