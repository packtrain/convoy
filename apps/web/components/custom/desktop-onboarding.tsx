"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleCheck, Loader2, Monitor } from "lucide-react";
import { MiddleTruncate } from "../ui/middle-truncate";
import { Input } from "../ui/input";
import { LogoText } from "./logo/logo-text";
import AntigravityColorIcon from "../icons/antigravity-color";
import CursorIcon from "../icons/cursor";
import GithubCopilotIcon from "../icons/github-copilot";
import OpenCodeIcon from "../icons/opencode";
import ClaudeColorIcon from "../icons/claude-color";
import OpenAIIcon from "../icons/openai";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { deploymentUrl } from "../../lib/onboarding/url";
import { cn } from "@/lib/utils";

export const agents = [
  {
    kind: "claude-code",
    name: "Claude Code",
    provider: "Anthropic",
    icon: ClaudeColorIcon,
    guide: "https://code.claude.com/docs/en/setup",
  },
  {
    kind: "codex",
    name: "Codex CLI",
    provider: "OpenAI",
    icon: OpenAIIcon,
    guide: "https://developers.openai.com/codex/cli/",
  },
  {
    kind: "antigravity",
    name: "Antigravity",
    provider: "Google",
    icon: AntigravityColorIcon,
    guide: "https://antigravity.google/cli",
  },
  {
    kind: "opencode",
    name: "OpenCode",
    provider: "Anomaly",
    icon: OpenCodeIcon,
    guide: "https://opencode.ai/docs/",
  },
  { kind: "cursor", name: "Cursor CLI", provider: "Cursor", icon: CursorIcon, guide: "https://cursor.com/cli" },
  {
    kind: "copilot",
    name: "GitHub Copilot",
    provider: "GitHub",
    icon: GithubCopilotIcon,
    guide: "https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli",
  },
];
type Agent = (typeof agents)[number];
export const steps = ["Sign in", "Agent", "Workspace", "Folder", "Ready"];

const folderCard = "flex w-full items-center gap-3 rounded-xl border border-black/10 bg-[#f7f6f0] p-3 text-left dark:border-white/15 dark:bg-white/5";

function FolderDetails({ name, path, alias }: { name: string; path: string; alias?: string }) {
  return (
    <>
      <WorkingFolderIcon />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate" title={name}>{name}</span>
          {alias && <span className="shrink-0 text-xs opacity-60">{alias}</span>}
        </span>
        <span title={path} className="mt-0.5 flex text-xs opacity-70">
          <MiddleTruncate text={path} tailLength={17} />
        </span>
      </span>
    </>
  );
}

function WorkingFolderIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 32 28" className="w-9 shrink-0" shapeRendering="crispEdges">
      <path fill="#a86320" d="M1 4h2V2h10v2h3v2h13v2h2v16h-2v2H3v-2H1z" />
      <path fill="#e39a37" d="M2 5h2V3h8v2h3v2h13v2h2v13H2z" />
      <path fill="#fff9df" d="M4 8h10v2h13v9H4z" />
      <path fill="#ffdc82" d="M2 13h14v-2h14v12h-2v2H4v-2H2z" />
      <path fill="#f6ba50" d="M2 15h15v-2h13v10h-2v2H4v-2H2z" />
      <path fill="#e9a03b" d="M4 23h24v2H4z" />
    </svg>
  );
}

type Option = { id: string; label: string };

export function Picker({ id, label, options, value, placeholder, onChange }: {
  id: string;
  label: string;
  options: Option[];
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="font-medium">{label}</label>
      {options.length ? (
        <Select value={value} onValueChange={onChange}>
          <SelectTrigger id={id} className="mt-2 w-full cursor-pointer rounded-xl border-current/20 px-4 data-[size=default]:h-12">
            <SelectValue placeholder={placeholder} />
          </SelectTrigger>
          <SelectContent
            position="popper"
            scrollButtons={false}
            collisionPadding={12}
            className="w-(--radix-select-trigger-width) max-h-[min(248px,var(--radix-select-content-available-height))] [&_[data-radix-select-viewport]]:min-w-0 rounded-xl bg-[#fffefa] p-1 shadow-lg dark:bg-[#292d30]"
          >
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id} className="rounded-lg py-2.5 pl-3 [&_span]:min-w-0 focus:bg-black/5 dark:focus:bg-white/10">
                <span className="block truncate">{option.label}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <p className="mt-2">No active workspaces yet.</p>
      )}
    </div>
  );
}

interface Props {
  step: number;
  waiting: boolean;
  newAccount: boolean;
  skipped: boolean;
  installed: Agent[];
  selection: Agent | null;
  choices?: Agent[];
  setAgent: (agent: Agent) => void;
  openGuide?: (url: string) => void;
  organization: string;
  setOrganization: (name: string) => void;
  name: string;
  setName: (name: string) => void;
  projectKey: string;
  setEditedKey: (key: string) => void;
  organizations?: Option[];
  organizationSlug?: string;
  setOrganizationSlug?: (slug: string) => void;
  projects: Option[];
  projectId: string;
  setExistingProject: (id: string) => void;
  project: string;
  incomplete: boolean;
  folder: string;
  chooseFolder: () => void;
  startup: boolean;
  setStartup: (enabled: boolean) => void;
  back: () => void;
  next: () => void;
  skip: () => void;
  busy?: string;
  error?: string;
  /** Connections the CLI made on this Mac. Welcome offers them in place of the URL. */
  connections?: {
    options: (Option & { host: string })[];
    selected: string;
    select: (id: string) => void;
    another: () => void;
    /** Shows "Not now", when this Mac works without the offer. */
    decline?: () => void;
  };
  /** Welcome's URL form was opened from those connections. */
  canGoBack?: boolean;
  deployment: string;
  setDeployment: (value: string) => void;
  reviewing?: boolean;
}

export function SetupPanel({
  step,
  waiting,
  newAccount,
  skipped,
  installed,
  selection,
  choices = agents,
  setAgent,
  openGuide,
  organization,
  setOrganization,
  name,
  setName,
  projectKey,
  setEditedKey,
  organizations,
  organizationSlug,
  setOrganizationSlug,
  projects,
  projectId,
  setExistingProject,
  project,
  incomplete,
  folder,
  chooseFolder,
  startup,
  setStartup,
  back,
  next,
  skip,
  busy,
  error,
  connections,
  canGoBack,
  deployment,
  setDeployment,
  reviewing,
}: Props) {
  const validKey = /^[A-Z][A-Z0-9]{1,4}$/.test(projectKey);
  const suggestedFolder = `~/Documents/Convoy/${project}`;
  const ranked = [
    ...choices.filter((item) => installed.includes(item)),
    ...choices.filter((item) => !installed.includes(item)),
  ];
  const [first, second] = installed.length >= 2 ? ranked : choices;
  const agent = selection ?? first;
  const cards = [first, agent === first ? second : agent];
  const offer = step === 0 && !waiting ? connections : undefined;
  const screens = [
    offer ? {
      title: "Convoy already runs on this Mac",
      description: `${offer.options.length === 1 ? "Manage it from this app?" : "Which one do you want to manage from this app?"} You’ll see its workspaces here and can pause it.`,
      action: "Add to this app",
    } : {
      title: waiting ? "Check your browser" : "Welcome to Convoy Connect",
      description: waiting
        ? "Sign in or create an account, then approve this computer. Come back here to finish setup."
        : "Connect this computer so your AI agent can work with local files when you start a task in Convoy.",
      action: waiting ? "I’ve approved this computer" : "Continue in browser",
    },
    {
      title: "Choose your agent",
      description: "Pick the one you have an account for. You only need one to get started.",
      action: `I’ve set up ${agent.name}`,
    },
    {
      title: newAccount ? "Create your first workspace" : "Choose a workspace",
      description: newAccount
        ? "Your organization brings your team’s workspaces together. Start with one workspace for your work."
        : "Choose where to use this computer first. You can connect more workspaces later in Convoy.",
      action: "Continue",
    },
    {
      title: "Choose a working folder",
      description: `${agent.name} can read and edit files in this folder when you start a task in ${project}.`,
      action: newAccount ? "Create and connect workspace" : "Connect workspace",
    },
    {
      title: skipped ? "Computer connected" : "Your workspace is ready",
      description: skipped
        ? "Choose this computer when you start a thread in Convoy to connect your first workspace."
        : `Open Convoy to start your first thread with ${agent.name} on this computer.`,
      action: "Open Convoy",
    },
  ];
  const screen = screens[step];
  const welcome = step === 0 && !waiting && !offer;
  const target = deploymentUrl(deployment);
  const missingDeployment = welcome && !target;
  const invalid = missingDeployment && Boolean(deployment.trim());
  const hint = invalid
    ? /\.convex\.site\/*$/i.test(deployment.trim())
      ? "Use the deployment URL ending in .convex.cloud."
      : "Enter a deployment domain or URL without a path."
    : target
      ? "Convoy will ask this deployment where to sign in."
      : "Copy the CLI / Convex URL from Settings → API keys in Convoy.";
  return (
    <div className="flex min-w-0 flex-col px-7 py-8 sm:px-12 md:min-h-[600px] min-[56.25rem]:px-16 min-[56.25rem]:py-12">
      <header className="flex items-center justify-between">
        <LogoText className="w-[100px]" />
        <div aria-label={`Step ${step + 1} of ${steps.length}`} className="flex gap-1.5">
          {steps.map((label, index) => (
            <span
              key={label}
              className={cn(
                "h-1 w-5 rounded-full transition-colors",
                index <= step ? "bg-current" : "bg-current/15"
              )}
            />
          ))}
        </div>
      </header>
      <div
        key={`${step}-${waiting}`}
        aria-live="polite"
        inert={Boolean(busy)}
        className="my-auto py-9 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-300"
      >
        {step === 4 && <CircleCheck className="mb-5 size-10 text-emerald-600 dark:text-emerald-400" />}
        <h1
          className={cn(
            "font-semibold tracking-[-0.045em] text-balance",
            step === 0 && !waiting
              ? "text-[clamp(34px,4vw,46px)] min-[56.25rem]:text-[46px] leading-[1.08]"
              : "text-[32px] leading-[1.13]"
          )}
        >
          {screen.title}
        </h1>
        <p className="mt-4 text-[15px] leading-6 [overflow-wrap:anywhere] text-[#646963] dark:text-[#b6bbb9]">
          {screen.description}
        </p>
        {welcome && (
          <div className="mt-6 text-sm">
            <label className="block font-medium">
              Convex deployment URL
              <Input
                type="text"
                inputMode="url"
                className="mt-2 h-11 rounded-xl border-current/20 px-3"
                placeholder="https://your-project.convex.cloud"
                value={deployment}
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                aria-invalid={invalid}
                aria-describedby="deployment-hint"
                onChange={(event) => setDeployment(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !missingDeployment) next();
                }}
              />
            </label>
            <p id="deployment-hint" className={cn("mt-2 text-[13px]", invalid ? "text-destructive" : "opacity-75")}>
              {hint}
            </p>
          </div>
        )}
        {offer && (
          <div className="mt-6 text-sm">
            <div className="grid gap-2">
              {offer.options.map(({ id, label, host }) => {
                const single = offer.options.length === 1, selected = id === offer.selected;
                return (
                  <button
                    key={id}
                    disabled={single}
                    aria-pressed={single ? undefined : selected}
                    onClick={() => offer.select(id)}
                    className={cn(folderCard, !single && "cursor-pointer", !single && selected && "border-current ring-1 ring-current dark:border-current")}
                  >
                    <Monitor className="size-6 shrink-0 opacity-75" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium" title={label}>{label}</span>
                      {!single && <span className="mt-0.5 block truncate text-xs opacity-70" title={host}>{host}</span>}
                    </span>
                    {!single && selected && <Check className="size-4 shrink-0" />}
                  </button>
                );
              })}
            </div>
            <Button variant="link" className="mt-3 h-auto px-0 text-left text-sm whitespace-normal" onClick={offer.another}>
              Use a different Convoy server
            </Button>
          </div>
        )}
        {step === 1 && (
          <div className="mt-6">
            <div className="grid grid-cols-2 gap-3">
              {cards.map((choice) => (
                <button
                  key={choice.name}
                  aria-pressed={choice === agent}
                  onClick={() => setAgent(choice)}
                  className={cn(
                    "relative cursor-pointer rounded-xl border p-4 text-left transition-colors hover:bg-current/5",
                    choice === agent
                      ? "border-current bg-current/[0.035] ring-1 ring-current"
                      : "border-current/15"
                  )}
                >
                  <choice.icon width={28} height={28} />
                  <span className="mt-3 block text-[15px] font-semibold">{choice.name}</span>
                  <span className="block text-xs opacity-65">{choice.provider}</span>
                  {choice === agent && <Check className="absolute top-4 right-4 size-4" />}
                </button>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
              <a
                className="inline-flex items-center gap-1 underline decoration-current/35 underline-offset-4 hover:decoration-current"
                href={agent.guide}
                onClick={
                  openGuide &&
                  ((event) => {
                    event.preventDefault();
                    openGuide(agent.guide);
                  })
                }
                target="_blank"
                rel="noreferrer"
              >
                {agent.name} setup guide <ArrowUpRight className="size-4" />
              </a>
              <DropdownMenu>
                <DropdownMenuTrigger className="flex cursor-pointer items-center gap-1 py-1 opacity-75 hover:opacity-100">
                  More agents <ChevronDown className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-52 rounded-xl p-1.5">
                  {ranked
                    .filter((choice) => !cards.includes(choice))
                    .map((choice) => (
                      <DropdownMenuItem
                        key={choice.name}
                        className="cursor-pointer gap-3 rounded-lg py-2.5"
                        onSelect={() => setAgent(choice)}
                      >
                        <choice.icon width={18} height={18} />
                        {choice.name}
                        {installed.includes(choice) && (
                          <span className="ml-auto text-xs opacity-65">Installed</span>
                        )}
                      </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}
        {step === 2 && newAccount && (
          <div className="mt-6 space-y-4 text-sm">
            <label className="block font-medium">
              Organization name
              <Input
                className="mt-2 h-11 rounded-xl border-current/20 px-3"
                placeholder="Acme"
                maxLength={60}
                value={organization}
                onChange={(event) => setOrganization(event.target.value)}
              />
            </label>
            <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
              <label className="font-medium">
                Workspace name
                <Input
                  className="mt-2 h-11 rounded-xl border-current/20 px-3"
                  placeholder="Marketing"
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              <label className="font-medium">
                Workspace key
                <Input
                  className="mt-2 h-11 rounded-xl border-current/20 px-3 font-mono"
                  placeholder="MAR"
                  value={projectKey}
                  maxLength={5}
                  aria-describedby="key-hint"
                  autoComplete="off"
                  onChange={(event) => setEditedKey(event.target.value.toUpperCase())}
                />
              </label>
            </div>
            <p id="key-hint" className="text-[13px] opacity-75">
              {validKey
                ? `Tasks will have IDs like ${projectKey}-1 and ${projectKey}-2.`
                : "Use 2 to 5 letters or numbers for the key, starting with a letter."}
            </p>
          </div>
        )}
        {step === 2 && !newAccount && (
          <div className="mt-6 text-sm">
            {organizations && organizations.length > 1 && organizationSlug && setOrganizationSlug && (
              <div className="mb-4">
                <Picker id="organization" label="Organization" options={organizations} value={organizationSlug} onChange={setOrganizationSlug} />
              </div>
            )}
            <Picker id="project" label="Workspace" options={projects} value={projectId} onChange={setExistingProject} />
            <Button variant="link" className="mt-3 h-auto px-0 text-left text-sm whitespace-normal" onClick={skip}>
              Skip and connect only this computer
            </Button>
          </div>
        )}
        {step === 3 && (
          <div className="mt-6 text-sm">
            <p className="font-medium">Working folder</p>
            <div className="mt-2">
              <button
                disabled={reviewing}
                onClick={chooseFolder}
                className={cn(folderCard, "group cursor-pointer focus-visible:ring-2 focus-visible:ring-current/40 focus-visible:ring-offset-2 focus-visible:outline-none")}
              >
                <FolderDetails name={folder.split("/").pop() ?? folder} path={folder} />
                <span className="shrink-0 rounded-lg border border-black/15 bg-white px-3 py-1.5 text-[13px] font-medium shadow-xs transition group-hover:shadow-sm group-active:translate-y-px dark:border-white/15 dark:bg-white/10 dark:group-hover:bg-white/15">
                  {reviewing ? "Connected" : "Change"}
                </span>
              </button>
            </div>
            <p className="mt-2 text-[13px] opacity-70">
              {reviewing
                ? "Convoy is connected to this folder."
                : folder === suggestedFolder
                  ? "Convoy will create this folder for you."
                  : "Convoy will use the folder you chose."}
            </p>
          </div>
        )}
        {step === 4 && (
          <div className="mt-6 text-sm">
            {!skipped && (
              <div className={folderCard}>
                <FolderDetails name={project} path={folder} alias={newAccount ? projectKey : undefined} />
                <span
                  role="img"
                  aria-label={agent.name}
                  title={agent.name}
                  className="flex h-9 shrink-0 items-center border-l border-current/10 pr-1 pl-4"
                >
                  <agent.icon width={36} height={36} />
                </span>
              </div>
            )}
            <label className="mt-4 flex cursor-pointer items-center justify-between gap-3">
              Start Convoy Connect when I log in
              <Switch
                checked={startup}
                onCheckedChange={setStartup}
                className="cursor-pointer data-checked:bg-success [&_[data-slot=switch-thumb]]:bg-white"
              />
            </label>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm break-words text-destructive">
            {error}
          </p>
        )}
      </div>
      <footer className="flex items-center gap-3">
        {!reviewing && (step > 0 || waiting || canGoBack || (busy && !offer)) && (
          <Button
            variant="outline"
            aria-label="Back"
            disabled={Boolean(busy) && step !== 0}
            className="size-12 rounded-xl bg-transparent"
            onClick={back}
          >
            <ArrowLeft />
          </Button>
        )}
        {offer?.decline && (
          <Button variant="outline" disabled={Boolean(busy)} className="h-12 rounded-xl bg-transparent px-5 text-[15px]" onClick={offer.decline}>
            Not now
          </Button>
        )}
        <Button
          disabled={Boolean(busy) || missingDeployment || (step === 2 && incomplete)}
          className="h-auto min-h-12 flex-1 whitespace-normal rounded-xl bg-[#222623] text-[15px] font-medium text-white hover:bg-[#373c38] dark:bg-[#f2f3eb] dark:text-[#202421] dark:hover:bg-white"
          onClick={next}
        >
          {busy || (reviewing ? "Continue" : screen.action)}
          {busy ? <Loader2 className="animate-spin" /> : welcome || step === 4 ? <ArrowUpRight /> : <ArrowRight />}
        </Button>
      </footer>
    </div>
  );
}
