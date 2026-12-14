"use client";

import { lazy, Suspense, useState } from "react";
import { Check, Copy, Moon, RotateCcw, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Textarea } from "@/components/ui/textarea";
import { CLI_TYPE_MAP, renderCliIcon } from "@/lib/cli-runtime-ui/registry";
import { LogoText } from "@/components/custom/logo/logo-text";
import { generateAliasFromName } from "@/components/blocks/project/project-alias";
import { ActionButton } from "@/components/custom/action-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { deployment, installCommand, setupCommand } from "./commands";
import { HeaderArt, scenes, type Scene } from "./header-art";

const ProjectPreview = lazy(() => import("./project-preview"));
const SetupPreview = lazy(() => import("./setup-preview"));
const agents = ["codex", "claude-code"] as const;
type Step = "project" | "connect" | "goal" | "thread" | "empty";
const example = "Build a mobile app for tracking daily habits and weekly streaks.";

function CopyValue({ value, label = "command" }: { value: string; label?: string }) {
  const [status, setStatus] = useState(`Copy ${label}`);
  return (
    <div className="flex items-center justify-between rounded-lg border bg-muted/50 p-1.5 pl-3">
      <code className="text-xs [overflow-wrap:anywhere]">{value}</code>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={status}
        title={status}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setStatus("Copied");
          } catch {
            setStatus(`Select the ${label} to copy it manually`);
          }
        }}
        onBlur={() => setStatus(`Copy ${label}`)}
      >
        {status === "Copied" ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

export default function OnboardingPlayground() {
  const { resolvedTheme, setTheme } = useTheme();
  const showPreview = useMediaQuery("(min-width: 64rem)");
  const [organization, setOrganization] = useState("Northstar Studio");
  const [project, setProject] = useState("Orbit Mobile");
  const [customPrefix, setCustomPrefix] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("project");
  const [scene, setScene] = useState<Scene>("Alpine");
  const [tui, setTui] = useState(false);
  const [agent, setAgent] = useState<(typeof agents)[number]>("codex");
  const [goal, setGoal] = useState("");
  const [skippedAt, setSkippedAt] = useState<"connect" | "goal">("connect");
  const prefix = customPrefix ?? generateAliasFromName(project);
  const name = project.trim() || "Your project";
  const tasks =
    goal.trim() === example
      ? ["Add a daily habit check-in", "Calculate weekly streaks", "Test missed days and time zone changes"]
      : [
          `Define the first milestone for ${name}`,
          "Build the first working version",
          "Test the main user flow",
        ];
  const prompt = `Create three tasks in the ${name} Inbox. Don’t change any files. Goal: ${goal.trim() || example}`;
  const headings = {
    project: ["Welcome to Convoy", "Set up your organization and first project."],
    connect: ["Connect your machine", ""],
    goal: [
      "What are you building?",
      "Describe your first milestone. Your agent will create tasks in the Inbox and leave your code untouched.",
    ],
    thread: [
      "Your first three tasks",
      `You’ll find these tasks in the ${name} Inbox.`,
    ],
    empty: ["Your project is ready", `You can add tasks to ${name} by hand or start a thread later.`],
  };
  const next = {
    project: "connect",
    connect: "goal",
    goal: "thread",
    thread: "project",
    empty: "project",
  } as const;
  const back = {
    project: "project",
    connect: "project",
    goal: "connect",
    thread: "goal",
    empty: skippedAt,
  } as const;
  const labels = {
    project: "Continue",
    connect: "Continue",
    goal: `Create tasks with ${CLI_TYPE_MAP[agent]}`,
    thread: "Start over",
    empty: "Start over",
  };

  return (
    <main className="flex h-dvh flex-col overflow-y-auto bg-background text-foreground lg:p-5">
      <div className="m-auto grid w-full max-w-[1240px] shrink-0 lg:min-h-[min(calc(100dvh-2.5rem),840px)] lg:grid-cols-[42%_58%] lg:overflow-hidden lg:rounded-2xl lg:border lg:bg-thread-composer-input lg:edge-quiet xl:grid-cols-[39%_61%]">
        <div className="flex min-h-dvh flex-col items-center px-7 lg:min-h-0 lg:px-12">
          <div
            className={`relative -mx-7 flex-1 self-stretch lg:-mx-12 ${
              step !== "project" ? "min-h-[72px]" : scene === "None" ? "min-h-28" : "pb-4 dark:min-h-28 dark:pb-0"
            }`}
          >
            {scene !== "None" && <HeaderArt scene={scene} compact={step !== "project"} />}
          </div>
          <form
            className="flex w-full max-w-[350px] flex-col gap-6 [&_input:not([type=radio])]:h-10 [&_input:not([type=radio])]:px-3"
            onSubmit={(event) => {
              event.preventDefault();
              setStep(next[step]);
            }}
          >
            <div className="mb-3 text-center">
              <LogoText className="mx-auto mb-9 h-6 w-auto" />
              <h1 aria-live="polite" className="text-xl font-semibold tracking-tight">
                {headings[step][0]}
              </h1>
              {headings[step][1] && (
                <p className="mt-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                  {headings[step][1]}
                </p>
              )}
            </div>
            {step === "project" && (
              <>
                <div className="grid gap-2">
                  <Label htmlFor="organization">Organization name</Label>
                  <Input
                    id="organization"
                    required
                    pattern=".*\S.*"
                    maxLength={60}
                    value={organization}
                    onChange={(event) => setOrganization(event.target.value)}
                    placeholder="Northstar Studio"
                  />
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-x-3 gap-y-2">
                  <Label htmlFor="project">Project name</Label>
                  <Label htmlFor="prefix">Prefix</Label>
                  <Input
                    id="project"
                    required
                    pattern=".*\S.*"
                    maxLength={60}
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    placeholder="Orbit Mobile"
                  />
                  <Input
                    id="prefix"
                    required
                    pattern="[A-Z][A-Z0-9]{0,4}"
                    maxLength={5}
                    value={prefix}
                    onChange={(event) => setCustomPrefix(event.target.value.toUpperCase())}
                    placeholder="OM"
                    title="Start with a letter. Use up to five letters or digits."
                  />
                  <div className="col-span-2 flex h-5 items-center justify-between text-xs text-muted-foreground">
                    <span>
                      Task IDs will look like <code className="text-foreground">{prefix || "…"}-1</code>
                    </span>
                    {customPrefix !== null && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="2xs"
                        onClick={() => {
                          setCustomPrefix(null);
                        }}
                      >
                        <RotateCcw /> Auto
                      </Button>
                    )}
                  </div>
                </div>
              </>
            )}
            {step === "connect" && (
              <>
                <div className="grid gap-2 text-sm">
                  <p className="font-medium">1. Open your project folder in a terminal</p>
                  <code className="rounded-lg border bg-muted/50 p-3 text-xs">cd &quot;/path/to/your/project&quot;</code>
                  <p className="text-muted-foreground">Replace the path with the folder where your agent should work.</p>
                </div>
                <div className="grid gap-2 text-sm">
                  <p className="font-medium">2. Install the Convoy CLI</p>
                  <CopyValue value={installCommand} />
                </div>
                <div className="grid gap-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-medium">3. Link your project</p>
                    <div role="group" aria-label="Setup method" className="flex rounded-lg bg-muted p-1">
                      {["Terminal", "TUI"].map((method) => (
                        <Button
                          key={method}
                          type="button"
                          size="xs"
                          variant={tui === (method === "TUI") ? "outline" : "ghost"}
                          aria-pressed={tui === (method === "TUI")}
                          onClick={() => setTui(method === "TUI")}
                        >
                          {method}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <CopyValue key={setupCommand(tui)} value={setupCommand(tui)} />
                </div>
                <div className="grid gap-2 text-sm">
                  <p className="font-medium">4. {tui ? "Deployment HTTPS URL" : "Convex URL"}</p>
                  {deployment ? (
                    <CopyValue value={deployment} label="deployment URL" />
                  ) : (
                    <p>Find your Convex URL in Profile settings → API keys.</p>
                  )}
                  <p className="leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {tui
                      ? "Choose Local → + Add project. Paste the URL and enter your API key from Profile settings → API keys. Link "
                      : "Paste the URL when prompted and approve access in your browser. Choose "}
                    <strong className="font-medium text-foreground">{name}</strong>
                    {tui ? ", choose a folder and register." : " and confirm your profile and folder."}
                  </p>
                </div>
              </>
            )}
            {step === "goal" && (
              <>
                <fieldset className="grid gap-2">
                  <legend className="mb-2 text-sm font-medium">Coding agents on Local Dev</legend>
                  {agents.map((runtime) => (
                    <label
                      key={runtime}
                      className="flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm has-checked:border-foreground/60 has-checked:bg-muted/50"
                    >
                      {renderCliIcon(runtime, "size-4")} {CLI_TYPE_MAP[runtime]}
                      <input
                        className="ml-auto size-4 appearance-none rounded-full border border-muted-foreground/60 checked:border-4 checked:border-primary checked:bg-background"
                        type="radio"
                        name="agent"
                        checked={agent === runtime}
                        onChange={() => setAgent(runtime)}
                      />
                    </label>
                  ))}
                </fieldset>
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="goal">Project goal</Label>
                    <Button type="button" size="xs" variant="ghost" onClick={() => setGoal(example)}>
                      Use example
                    </Button>
                  </div>
                  <Textarea
                    id="goal"
                    className="max-h-44 min-h-28 resize-none"
                    placeholder={example}
                    required
                    maxLength={300}
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                  />
                </div>
              </>
            )}
            {step === "thread" && (
              <ol className="divide-y rounded-lg border px-3 text-sm">
                {tasks.map((task, index) => (
                  <li key={task} className="flex gap-3 py-3 [overflow-wrap:anywhere]">
                    <code className="shrink-0 text-xs leading-5 text-muted-foreground">
                      {prefix}-{index + 1}
                    </code>
                    {task}
                  </li>
                ))}
              </ol>
            )}
            <ActionButton disabled={step === "goal" && !goal.trim()} className="mt-2 h-10 w-full">
              {labels[step]}
            </ActionButton>
            {step !== "project" && (
              <div className="-mt-3 flex justify-between text-muted-foreground">
                <Button type="button" variant="ghost" onClick={() => setStep(back[step])}>
                  Back
                </Button>
                {(step === "connect" || step === "goal") && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setSkippedAt(step);
                      setStep("empty");
                    }}
                  >
                    Skip for now
                  </Button>
                )}
              </div>
            )}
          </form>
          <div className="flex min-h-12 max-w-full flex-1 items-end gap-2 py-4">
            {step === "project" && (
              <div
                role="group"
                aria-label="Header art"
                className="flex flex-wrap justify-center rounded-lg border p-0.5 max-[460px]:max-w-56"
              >
                {scenes.map((option) => (
                  <Button
                    key={option}
                    variant={scene === option ? "secondary" : "ghost"}
                    size="xs"
                    className="px-1.5"
                    aria-pressed={scene === option}
                    onClick={() => setScene(option)}
                  >
                    {option}
                  </Button>
                ))}
              </div>
            )}
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="my-px"
              aria-label="Toggle light and dark theme"
              title="Toggle light and dark theme"
              onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
            >
              <Sun className="hidden dark:block" />
              <Moon className="dark:hidden" />
            </Button>
          </div>
        </div>
        {showPreview && (
          <Suspense fallback={null}>
            {step === "project" || step === "empty" ? (
              <ProjectPreview
                empty={step === "empty"}
                organization={organization.trim() || "Your organization"}
                project={name}
                prefix={prefix || "…"}
              />
            ) : (
              <SetupPreview
                organization={organization.trim() || "Your organization"}
                tui={tui}
                step={step}
                project={name}
                prompt={prompt}
                agent={agent}
                tasks={tasks}
                prefix={prefix}
              />
            )}
          </Suspense>
        )}
      </div>
    </main>
  );
}
