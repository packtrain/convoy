"use client";

import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ThreadDraftProvider } from "@/components/blocks/thread/thread-draft-provider";
import { buildProjectDraftStorageKey } from "@/lib/threads/draft-storage";
import { useCliThread } from "@/lib/threads/hooks/use-cli-thread";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Check, Copy, RotateCcw } from "lucide-react";
import { api } from "@/convex/_generated/api";
import { Textarea } from "@/components/ui/textarea";
import { RouteErrorState } from "@/components/blocks/auth/route-error-state";
import { UserSettingsDialog, type UserSettingsSectionId } from "@/components/blocks/user/settings/user-settings-dialog";
import { generateAliasFromName } from "@/components/blocks/project/project-alias";
import { ActionButton } from "@/components/custom/action-button";
import { Centered } from "@/components/custom/centered";
import { LogoText } from "@/components/custom/logo/logo-text";
import { Spinner } from "@/components/custom/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useMediaQuery } from "@/hooks/browser/use-media-query";
import { useAppAuthReadiness } from "@/lib/auth/use-app-auth-readiness";
import { CLI_TYPE_MAP } from "@/lib/cli-runtime-ui/registry";
import { getErrorMessage } from "@/lib/errors";
import { appRoute, useNavigation } from "@/lib/navigation";
import { buildSetupThreadPrompt, SETUP_GOAL_EXAMPLE, SETUP_GOAL_MAX_LENGTH } from "@/lib/onboarding/first-thread";
import { listSetupAgents, listSetupTargets, pickOption } from "@/lib/onboarding/targets";
import { toast } from "@/lib/toast";
import { ConnectionStatus } from "./connection-status";
import { AgentPicker } from "./agent-picker";
import { HeaderArt, randomScene, type Landscape } from "./header-art";
import { installCommand, setupCommand } from "./commands";
import { useSetupComposer } from "./use-setup-composer";

/** Whitespace-blind: the composer may re-wrap a seeded prompt's blank lines. */
function sameText(a: string, b: string) {
  return a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
}

const ProjectPreview = lazy(() => import("./project-preview"));
const ThreadMiniPreview = lazy(() => import("@/components/blocks/thread/thread-mini-preview").then((module) => ({ default: module.ThreadMiniPreview })));
const SetupPreview = lazy(() => import("./setup-preview"));
type Step = "project" | "connect" | "goal";
type Setup = NonNullable<FunctionReturnType<typeof api.users.core.getSetup>>;

const headings: Record<Step, [string, string]> = {
  project: ["Welcome to Convoy", "Set up your organization and first project."],
  connect: ["Connect your machine", ""],
  goal: ["What are you building?", ""],
};

function CopyValue({ value, label = "command" }: { value: string; label?: string }) {
  const [status, setStatus] = useState(`Copy ${label}`);
  const code = useRef<HTMLElement>(null);
  return (
    <div className="flex items-center justify-between rounded-lg border bg-muted/50 p-1.5 pl-3">
      <code ref={code} className="text-xs [overflow-wrap:anywhere]">{value}</code>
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
            // No clipboard API on plain-HTTP origins: copy the selection, or leave it selected for Ctrl+C.
            if (code.current) window.getSelection()?.selectAllChildren(code.current);
            if (document.execCommand?.("copy")) return setStatus("Copied");
            setStatus(`Select the ${label} to copy it manually`);
            toast.error(`Couldn't copy the ${label}`, { description: "It's selected. Press Ctrl+C or ⌘C." });
          }
        }}
        onBlur={() => setStatus(`Copy ${label}`)}
      >
        {status === "Copied" ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

/** A new owner's first-run setup at `/onboarding`. Spec: docs/specs/onboarding.md */
export function OnboardingWizard() {
  const [scene] = useState(randomScene);
  const navigation = useNavigation();
  const { status } = useAppAuthReadiness();
  const setup = useQuery(api.users.core.getSetup, status === "authenticated" ? {} : "skip");
  // Finishing ends setup before the project opens; don't bounce through `/o` meanwhile.
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    if (setup === null && !leaving) navigation.replace(appRoute.organizations());
  }, [leaving, navigation, setup]);

  if (status === "signed-out" || status === "timed-out") return <RouteErrorState variant="auth" />;
  if (!setup) {
    return (
      <Centered variant="screen">
        <Spinner size="large" text="Loading…" />
      </Centered>
    );
  }
  return (
    // Keyed by ids: Continue may rename the project and change its alias.
    <ThreadDraftProvider storageKey={buildProjectDraftStorageKey(setup.organization._id, setup.project._id)}>
      <SetupFlow setup={setup} scene={scene} onLeaving={setLeaving} />
    </ThreadDraftProvider>
  );
}

function SetupFlow({ setup, scene, onLeaving }: { setup: Setup; scene: Landscape; onLeaving: (leaving: boolean) => void }) {
  const navigation = useNavigation();
  const showPreview = useMediaQuery("(min-width: 64rem)");
  const updateAlias = useMutation(api.projects.core.updateAlias);
  const updateProject = useMutation(api.projects.core.update);
  const updateOrganization = useMutation(api.organizations.core.update);
  const finishSetup = useMutation(api.users.core.finishSetup);
  const linkSetupThread = useMutation(api.users.core.linkSetupThread);

  const [step, setStep] = useState<Step>("project");
  const [organization, setOrganization] = useState(setup.organization.name);
  const [project, setProject] = useState(setup.project.name);
  const [customPrefix, setCustomPrefix] = useState<string | null>(() =>
    setup.project.alias === generateAliasFromName(setup.project.name) ? null : setup.project.alias
  );
  // The names as last saved by this tab: Continue writes only fields edited since, so another tab's save survives.
  const [saved, setSaved] = useState({ organization: setup.organization.name, project: setup.project.name, alias: setup.project.alias });
  const [tui, setTui] = useState(false);
  const [targetKey, setTargetKey] = useState<string | null>(null);
  const [goal, setGoal] = useState("");
  // The preview composer's edit of the prompt; null (also once emptied) follows the goal (docs/specs/onboarding.md#what-are-you-building).
  const [edited, setEdited] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [settingsSection, setSettingsSection] = useState<UserSettingsSectionId | null>(null);

  const composer = useSetupComposer({
    projectId: setup.project._id,
    organizationId: setup.organization._id,
    onCreated: async (threadId) => {
      await linkSetupThread({ threadId });
    },
    // The composer reports its text, also right after a seed: only a real edit locks the goal.
    onInputChange: (text) => setEdited(sameText(text, prompt) || !text.trim() ? null : text),
  });
  const profiles = useQuery(api.cli.profiles.listByProject, step === "project" ? "skip" : { projectId: setup.project._id });
  const targets = useMemo(() => (profiles ? listSetupTargets(profiles) : []), [profiles]);
  // On the goal step the composer's working directory is the target (docs/specs/onboarding.md#what-are-you-building).
  const { profileId, pathId, cliType } = composer.state;
  const target =
    step === "goal"
      ? (targets.find((option) => option.profileId === profileId && option.pathId === pathId) ??
        targets.find((option) => option.profileId === profileId))
      : pickOption(targets, (option) => option.key === targetKey);
  const agents = useMemo(() => (target ? listSetupAgents(target) : []), [target]);
  const agent = agents.find((option) => option.type === cliType && !option.signedOut);
  const usableAgents = agents.filter((option) => !option.signedOut);
  const { setCliType } = composer;
  // A sole usable agent is preselected; the composer's own default may not run on this machine.
  const soleAgent = usableAgents.length === 1 ? usableAgents[0].type : undefined;
  useEffect(() => {
    if (step === "goal" && !agent && soleAgent) setCliType(soleAgent);
  }, [agent, setCliType, soleAgent, step]);
  const { thread } = useCliThread(setup.threadId);

  const prefix = customPrefix ?? generateAliasFromName(project);
  // After the first step the preview shows the stored names, which the thread prompt uses.
  const name = (step === "project" ? project.trim() : setup.project.name) || "Your project";
  const organizationName = (step === "project" ? organization.trim() : setup.organization.name) || "Your organization";
  const deploymentUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
  const prompt = buildSetupThreadPrompt({ projectId: setup.project._id, projectName: name, goal: goal.trim() || SETUP_GOAL_EXAMPLE });
  const message = edited ?? prompt;
  const projectRoute = appRoute.project(setup.organization.slug, setup.project.alias);
  const { seed, text: composerText } = composer;

  // The goal writes the prompt into the composer until the composer is edited.
  useEffect(() => {
    if (step === "goal" && edited === null && !sameText(composerText ?? "", prompt)) seed(prompt);
  }, [composerText, edited, prompt, seed, step]);

  async function run(task: () => Promise<void>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (caught) {
      onLeaving(false);
      setError(getErrorMessage(caught, fallback));
    } finally {
      setBusy(false);
    }
  }

  const saveProject = () =>
    run(async () => {
      const next = { organization: organization.trim(), project: project.trim(), alias: prefix };
      // Alias first: it is the change most likely to be refused.
      if (next.alias !== saved.alias) await updateAlias({ id: setup.project._id, alias: next.alias });
      if (next.project !== saved.project) await updateProject({ id: setup.project._id, name: next.project });
      if (next.organization !== saved.organization) await updateOrganization({ id: setup.organization._id, name: next.organization });
      setSaved(next);
      setStep("connect");
    }, "Couldn't save your project");

  const skip = () =>
    run(async () => {
      onLeaving(true);
      await finishSetup({});
      navigation.replace(projectRoute);
    }, "Couldn't finish setup");

  const startThread = () => run(() => composer.send(message), "Couldn't start the thread");

  // A run that settles (not failed) ends setup (docs/specs/onboarding.md#finish-and-recovery).
  const finished = thread?.status === "waiting_input";
  const finishing = useRef(false);
  useEffect(() => {
    if (!finished || finishing.current) return;
    finishing.current = true;
    void run(async () => {
      onLeaving(true);
      await finishSetup({});
      toast.success("Your starter tasks are in the Inbox");
      navigation.replace(projectRoute);
    }, "Couldn't finish setup");
    // `run` and `onLeaving` are stable enough here: this fires once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  const confirmTarget = async () => {
    if (!target) return;
    setTargetKey(target.key);
    composer.setWorkingDirectory(target.profileId, target.pathId);
    setStep("goal");
  };
  const running = setup.threadId !== undefined;
  const submit = running ? skip : { project: saveProject, connect: confirmTarget, goal: startThread }[step];
  const canSubmit = running || { project: true, connect: Boolean(target), goal: Boolean(target && agent && (edited || goal.trim()) && !composer.isSubmitting) }[step];
  const label = running ? "Open project now" : { project: "Continue", connect: "Continue", goal: agent ? `Create tasks with ${CLI_TYPE_MAP[agent.type]}` : "Create tasks" }[step];
  const back = { project: null, connect: "project", goal: "connect" } as const;
  const welcome = step === "project" && !running;

  return (
    <main className="flex h-dvh flex-col overflow-y-auto bg-background text-foreground lg:p-5">
      <div className="m-auto grid w-full max-w-[1240px] shrink-0 lg:min-h-[min(calc(100dvh-2.5rem),840px)] lg:grid-cols-[42%_58%] lg:overflow-hidden lg:rounded-2xl lg:border lg:bg-thread-composer-input lg:edge-quiet xl:grid-cols-[39%_61%]">
        <div className="flex min-h-dvh flex-col items-center px-7 lg:min-h-0 lg:px-12">
          <div className={`relative -mx-7 flex-1 self-stretch lg:-mx-12 ${welcome ? "pb-4 dark:min-h-28 dark:pb-0" : "min-h-[72px]"}`}>
            <HeaderArt scene={scene} compact={!welcome} />
          </div>
          <form
            className="flex w-full max-w-[350px] flex-col gap-6 [&_input:not([type=radio])]:h-10 [&_input:not([type=radio])]:px-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (canSubmit && !busy) void submit();
            }}
          >
            <div className="mb-3 text-center">
              <LogoText className="mx-auto mb-9 h-6 w-auto" />
              <h1 aria-live="polite" className="text-xl font-semibold tracking-tight">
                {running ? "Your agent is planning" : headings[step][0]}
              </h1>
              {!running && headings[step][1] && <p className="mt-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{headings[step][1]}</p>}
            </div>
            {running && (
              <div role="status" className="grid gap-3 text-sm text-muted-foreground">
                {thread?.status === "failed" ? (
                  <p className="text-destructive">The run failed. Reply in the thread to try again, or open your project.</p>
                ) : (
                  <p>Follow along and approve commands in the thread. Your project opens when the agent finishes.</p>
                )}
                {!showPreview && setup.threadId && (
                  <Suspense fallback={null}>
                    <div className="flex h-[60vh] min-h-0 flex-col overflow-hidden rounded-xl border">
                      <ThreadMiniPreview threadId={setup.threadId} organizationSlug={setup.organization.slug} projectAlias={setup.project.alias} />
                    </div>
                  </Suspense>
                )}
              </div>
            )}
            {!running && step === "project" && (
              <fieldset disabled={busy} className="contents">
                <div className="grid gap-2">
                  <Label htmlFor="organization">Organization name</Label>
                  <Input
                    id="organization"
                    required
                    minLength={2}
                    pattern=".*\S.*\S.*"
                    maxLength={60}
                    value={organization}
                    onChange={(event) => setOrganization(event.target.value)}
                    title="Use at least two characters."
                  />
                </div>
                <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-x-3 gap-y-2">
                  <Label htmlFor="project">Project name</Label>
                  <Label htmlFor="prefix">Prefix</Label>
                  <Input
                    id="project"
                    required
                    minLength={2}
                    pattern=".*\S.*\S.*"
                    maxLength={60}
                    value={project}
                    onChange={(event) => setProject(event.target.value)}
                    title="Use at least two characters."
                  />
                  <Input
                    id="prefix"
                    required
                    pattern="[A-Z][A-Z0-9]{1,4}"
                    maxLength={5}
                    value={prefix}
                    onChange={(event) => setCustomPrefix(event.target.value.toUpperCase())}
                    title="Start with a letter. Use two to five letters or digits."
                  />
                  <div className="col-span-2 flex h-5 items-center justify-between text-xs text-muted-foreground">
                    <span>
                      Task IDs will look like <code className="text-foreground">{prefix || "…"}-1</code>
                    </span>
                    {customPrefix !== null && (
                      <Button type="button" variant="ghost" size="2xs" onClick={() => setCustomPrefix(null)}>
                        <RotateCcw /> Auto
                      </Button>
                    )}
                  </div>
                </div>
              </fieldset>
            )}
            {!running && step === "connect" && (
              <>
                <div className="grid gap-2 text-sm">
                  <p className="font-medium">1. Open your project folder in a terminal</p>
                  <CopyValue value={'cd "/path/to/your/project"'} label="folder command" />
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
                  {deploymentUrl && <CopyValue value={deploymentUrl} label="deployment URL" />}
                  {!deploymentUrl && (
                    <p role="alert" className="text-destructive">
                      This deployment has no Convex URL to connect to. Skip for now.
                    </p>
                  )}
                  {tui && deploymentUrl && !deploymentUrl.startsWith("https://") && (
                    <p role="alert" className="text-destructive">
                      The TUI only accepts an HTTPS URL. Use Terminal, or serve the backend over HTTPS.
                    </p>
                  )}
                  <p className="leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                    {tui ? (
                      <>
                        Choose Local → + Add project. Paste the URL and an API key from{" "}
                        <Button type="button" variant="link" className="h-auto p-0 text-foreground" onClick={() => setSettingsSection("api-keys")}>
                          API keys
                        </Button>
                        . Link <strong className="font-medium text-foreground">{name}</strong>, enter the full path of the folder from
                        step&nbsp;1, choose Reuse existing directory and register.
                      </>
                    ) : (
                      <>
                        {setupCommand(false).includes("--url") ? "Approve" : "Paste the URL when prompted and approve"} access in your
                        browser. Choose{" "}
                        <strong className="font-medium text-foreground">{name}</strong>, confirm your profile and press Enter to keep the
                        folder from step&nbsp;1.
                      </>
                    )}
                  </p>
                </div>
                <ConnectionStatus profiles={profiles} targets={targets} selected={target} onSelect={setTargetKey} />
              </>
            )}
            {!running && step === "goal" && (
              <>
                <AgentPicker target={target} loading={profiles === undefined} agents={agents} selected={agent} onSelect={composer.setCliType} />
                <div className="grid gap-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="goal">Project goal</Label>
                    <Button type="button" size="xs" variant="ghost" disabled={edited !== null} onClick={() => setGoal(SETUP_GOAL_EXAMPLE)}>
                      Use example
                    </Button>
                  </div>
                  <Textarea
                    id="goal"
                    className="max-h-44 min-h-28 resize-none"
                    placeholder={SETUP_GOAL_EXAMPLE}
                    required={edited === null}
                    disabled={edited !== null}
                    maxLength={SETUP_GOAL_MAX_LENGTH}
                    value={goal}
                    onChange={(event) => setGoal(event.target.value)}
                  />
                </div>
              </>
            )}
            {error && (
              <p role="alert" className="-mb-3 text-sm text-destructive [overflow-wrap:anywhere]">
                {error}
              </p>
            )}
            <ActionButton busy={busy} disabled={busy || !canSubmit} className="mt-2 h-10 w-full">
              {label}
            </ActionButton>
            {!running && step !== "project" && (
              <div className="-mt-3 flex justify-between text-muted-foreground">
                <Button type="button" variant="ghost" disabled={busy} onClick={() => setStep(back[step])}>
                  Back
                </Button>
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void skip()}>
                  Skip for now
                </Button>
              </div>
            )}
          </form>
          <div className="min-h-14 flex-1" />
        </div>
        {showPreview && (
          <Suspense fallback={null}>
            {welcome ? (
              <ProjectPreview organization={organizationName} project={name} prefix={prefix || "…"} />
            ) : (
              <SetupPreview
                organization={organizationName}
                tui={tui}
                step={step === "connect" && !running ? "connect" : "goal"}
                project={name}
                prefix={prefix}
                composer={composer.composerProps}
                thread={setup.threadId && { threadId: setup.threadId, organizationSlug: setup.organization.slug, projectAlias: setup.project.alias }}
              />
            )}
          </Suspense>
        )}
      </div>
      <UserSettingsDialog
        open={settingsSection !== null}
        onOpenChange={(open) => !open && setSettingsSection(null)}
        section={settingsSection ?? "api-keys"}
        onSectionChange={setSettingsSection}
      />
    </main>
  );
}
