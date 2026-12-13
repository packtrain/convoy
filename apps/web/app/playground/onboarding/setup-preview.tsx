import { ChevronRight, MoreHorizontal, PanelRightOpen, Wrench } from "lucide-react";
import { ConversationEmptyState } from "@/components/ai-elements/conversation";
import { ThreadHeader } from "@/components/blocks/thread/thread-header";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { getCliModes } from "@/lib/cli-runtime-ui/registry";
import { PreviewComposer } from "../../../../landing/components/product-preview/preview-composer";
import { ConnectionPreview } from "./connection-preview";

type SetupProps = {
  organization: string;
  tui: boolean;
  step: "connect" | "goal" | "thread";
  project: string;
  agent: "codex" | "claude-code";
  prompt: string;
  prefix: string;
  tasks: string[];
};

export default function SetupPreview({ step, organization, project, agent, prompt, tasks, prefix, tui }: SetupProps) {
  const sent = step === "thread";
  const mode = getCliModes(agent).find((option) => option.label === "Ask to approve");
  const copy = {
    connect: [
      "What does Convoy connect to?",
      "The CLI runs on your machine. It reports which coding agents are available and runs them in the folder you choose.",
    ],
    goal: [
      "Your first thread",
      "This is the message your agent will receive. Change your goal to see the prompt update.",
    ],
    thread: [
      "Follow the work in Threads",
      "The thread keeps your request and the agent’s reply together. Ask a follow-up here whenever your plans change.",
    ],
  };
  return (
    <section className="hidden min-h-[650px] min-w-0 flex-col overflow-hidden border-l border-border/50 pt-[clamp(40px,8vh,70px)] pl-12 lg:flex">
      <div className="mb-10 max-w-lg pr-8">
        <h2 className="text-xl font-semibold tracking-tight">{copy[step][0]}</h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy[step][1]}</p>
      </div>
      <div inert={step !== "connect"} className={`pb-[min(8vh,70px)] pr-12 ${step === "connect" ? "flex flex-1 flex-col" : "my-auto"}`}>
        {step === "connect" ? (
          <ConnectionPreview key={String(tui)} tui={tui} organization={organization} project={project} prefix={prefix} />
        ) : (
          <div className="dark overflow-hidden rounded-xl border bg-background text-foreground shadow-xl [&_textarea]:field-sizing-content [&_textarea]:h-auto">
            <ThreadHeader
              title={sent ? `Plan ${project}` : "New thread"}
              actions={sent ? <MoreHorizontal className="size-4" /> : <PanelRightOpen className="size-4" />}
            />
            {sent ? (
              <div className="mx-auto grid max-w-3xl gap-5 px-4 py-6 text-sm [overflow-wrap:anywhere]">
                <Message from="user">
                  <MessageContent>{prompt}</MessageContent>
                </Message>
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Wrench className="size-4" />
                  Worked for 8s
                  <ChevronRight className="size-4" />
                </div>
                <Message from="assistant">
                  <MessageContent>
                    I added three tasks to the Inbox:
                    {tasks.map((task, index) => (
                      <div key={task}>
                        <span className="mr-2 font-mono text-xs text-muted-foreground">
                          {prefix}-{index + 1}
                        </span>
                        {task}
                      </div>
                    ))}
                  </MessageContent>
                </Message>
              </div>
            ) : (
              <div className="flex min-h-78 flex-col items-center justify-center gap-3 px-6">
                <ConversationEmptyState
                  className="size-auto p-0"
                  title="New thread"
                  description="Send a message to start a conversation through your CLI."
                />
                {mode && (
                  <div className="flex max-w-md items-start gap-2 rounded-lg border bg-muted/50 px-3 py-2.5 text-muted-foreground">
                    <mode.icon className="mt-0.5 size-4 shrink-0" />
                    <p className="text-xs leading-relaxed">
                      <span className="font-medium">{mode.label} mode.</span> {mode.description}.
                    </p>
                  </div>
                )}
              </div>
            )}
            <PreviewComposer
              directory={["Local Dev", project]}
              model={{ runtime: agent, label: agent === "codex" ? "GPT-6 Luna" : "Opus 5.5" }}
              mode={mode?.label}
              text={sent ? "" : prompt}
              cost="$0.00"
            />
          </div>
        )}
      </div>
    </section>
  );
}
