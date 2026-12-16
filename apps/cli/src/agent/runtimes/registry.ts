import type {
  AgentPromptDelivery,
  ChunkStreamPolicy,
  CliRuntimeDefinition,
  CliRuntimeDetectOptions,
  CliRuntimeRunner,
  CliRuntimeRunnerFactoryOptions,
  ContentChunk,
  DetectedCli,
  PreparedRuntimeExecution,
  RuntimeExecutionInput,
} from "./contracts.js";
import { claudeCodeRuntime } from "./claudeCode/runtime.js";
import { codexRuntime } from "./codex/runtime.js";
import { cursorRuntime } from "./cursor/runtime.js";
import { opencodeRuntime } from "./opencode/runtime.js";
import { antigravityRuntime } from "./antigravity/runtime.js";
import { RunnerExecutionError } from "./contracts.js";
import { loginRuntimeLabels } from "../../commands/project/validators.js";

const runtimeDefinitions: Record<string, CliRuntimeDefinition> = {
  "claude-code": claudeCodeRuntime,
  opencode: opencodeRuntime,
  cursor: cursorRuntime,
  codex: codexRuntime,
  antigravity: antigravityRuntime,
};

/** The project launcher lists the tested runtimes it found root-owned at launch. */
function allowedInProject(cliType: string): boolean {
  return !process.env.CONVOY_PROJECT_IDENTITY ||
    (process.env.CONVOY_PROJECT_RUNTIMES ?? "").split(",").includes(cliType);
}

function getRuntimeDefinition(
  cliType: string,
): CliRuntimeDefinition | undefined {
  return runtimeDefinitions[cliType];
}

export async function detectAvailableClis(options?: CliRuntimeDetectOptions): Promise<DetectedCli[]> {
  const available = await Promise.all(
    Object.values(runtimeDefinitions).filter((runtime) => allowedInProject(runtime.type)).map((runtime) =>
      runtime.detectAvailableCli(options),
    ),
  );
  return available.filter(
    (runtime): runtime is DetectedCli => runtime !== null,
  );
}

export const TEAM_KEY_REQUIRED = "Team environments run on an organization key. Assign one with convoy keys use.";

/** Per runtime: whether the launcher delivered a managed key, so the run never falls back to a sign-in (OS-2685). */
const ORGANIZATION_KEY: Record<string, (options: CliRuntimeRunnerFactoryOptions) => boolean> = {
  "claude-code": (options) => options.claudeAuth !== undefined && options.claudeAuth.mode !== "disabled",
  codex: (options) => options.codexProvider !== undefined || (options.codexAuth !== undefined && options.codexAuth.mode !== "native" && options.codexAuth.mode !== "disabled"),
  cursor: (options) => options.cursorAuth?.mode === "managed",
  antigravity: (options) => options.antigravityAuth?.mode === "managed",
  opencode: (options) => options.opencodeAuth?.mode === "managed",
};

/** Whether a team workspace's run of `cliType` has an organization key. */
export function hasOrganizationKey(cliType: string, options: CliRuntimeRunnerFactoryOptions): boolean {
  return ORGANIZATION_KEY[cliType]?.(options) ?? false;
}

/** Fails through the normal per-run lifecycle so claims and the queue recover. */
function refusingRunner(message: string): CliRuntimeRunner {
  return {
    // eslint-disable-next-line require-yield
    async *execute() { throw new RunnerExecutionError(message); },
    abort() {},
    async shutdown() {},
  };
}

export function createRunnerForCliType(
  cliType: string,
  options: CliRuntimeRunnerFactoryOptions,
): CliRuntimeRunner | null {
  if (!allowedInProject(cliType)) {
    return refusingRunner(`${cliType} is not available in this project. Isolated projects run ${Object.values(loginRuntimeLabels).join(", ")} installed root-owned, for example under /usr/local/bin.`);
  }
  if (options.team && !hasOrganizationKey(cliType, options)) return refusingRunner(TEAM_KEY_REQUIRED);
  const runtime = getRuntimeDefinition(cliType);
  if (!runtime) {
    return null;
  }
  return runtime.createRunner(options);
}

export function getAgentPromptDelivery(
  cliType: string,
): AgentPromptDelivery | undefined {
  return getRuntimeDefinition(cliType)?.agentPromptDelivery;
}

export function normalizeCliRuntimeModel(
  cliType: string,
  model: unknown,
): string | undefined {
  return getRuntimeDefinition(cliType)?.normalizeCliModel(model);
}

export function isInlineImageAttachment(
  cliType: string,
  contentType: string,
): boolean {
  return (
    getRuntimeDefinition(cliType)?.isInlineImageAttachment(contentType) ?? false
  );
}

export function getChunkStreamPolicy(
  cliType: string,
): ChunkStreamPolicy | null {
  return getRuntimeDefinition(cliType)?.getChunkStreamPolicy?.() ?? null;
}

/** Chunk signals repo state changed mid-run (commit, branch switch, PR publish). */
export function signalsVcsStateChange(
  cliType: string,
  chunk: ContentChunk,
): boolean {
  return (
    getRuntimeDefinition(cliType)?.signalsVcsStateChange?.(chunk) ?? false
  );
}

export async function prepareRunExecution(
  cliType: string,
  input: RuntimeExecutionInput,
): Promise<PreparedRuntimeExecution> {
  const runtime = getRuntimeDefinition(cliType);
  if (!runtime) {
    throw new Error(`Unsupported cliType "${cliType}" in this CLI build.`);
  }
  return runtime.prepareRunExecution(input);
}
