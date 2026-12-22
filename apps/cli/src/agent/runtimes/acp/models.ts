import { spawn } from "node:child_process";
import { signalProcessTree } from "../../sdk/runtime/process-group.js";
import type { ResolvedExecutable } from "../../sdk/types.js";
import type { DetectedCliModel } from "../contracts.js";
import { JsonRpcError } from "../json-rpc.js";
import { ACP_PERMISSION_CANCELLED, createAcpClient, parseAcpConfigOptions, type AcpClient, type AcpConfigOption } from "./client.js";

/** Model inventory and selection over ACP's `model` and `thought_level` config options. */

/** Same budget as OpenCode's; the backend parser holds the hard ceiling. */
export const MAX_ADVERTISED_MODELS = 150;
/** How long a session whose reply lacks the model option waits for a snapshot that has it. */
const MODEL_OPTION_WAIT_MS = 5_000;
/** Registration must not stall on a slow or hung inventory session. */
const INVENTORY_TIMEOUT_MS = 20_000;
/** After the agent exits, how long a process that inherited its pipes may hold them. */
const STDIO_DRAIN_MS = 2_000;

/** The agent answered and refused; anything else (exit, closed pipe) is not a refusal. */
export const isAcpRefusal = (error: unknown): error is JsonRpcError => error instanceof JsonRpcError && error.code !== undefined;

/** The agent's own reason, without the client's `<method>: ` prefix. */
export const acpErrorReason = (error: JsonRpcError) =>
  error.method && error.message.startsWith(`${error.method}: `) ? error.message.slice(error.method.length + 2) : error.message;

export interface AcpModelInventory {
  models: DetectedCliModel[];
  /** A fresh session's model, and each model's level right after selecting it. */
  defaults: { model?: string; efforts: Record<string, string> };
}

const modelOption = (options: AcpConfigOption[]) => options.find((option) => option.category === "model");
const levelOption = (options: AcpConfigOption[]) => options.find((option) => option.category === "thought_level");

/** Selects each model once, the current one too, to read its levels. A model the agent refuses is left out; any other failure rejects. */
export async function collectAcpModels(
  acp: Pick<AcpClient, "setConfigOption">,
  sessionId: string,
  configOptions: AcpConfigOption[]
): Promise<AcpModelInventory> {
  const option = modelOption(configOptions);
  if (!option) throw new Error("the agent advertised no model option");
  const inventory: AcpModelInventory = { models: [], defaults: { model: option.currentValue, efforts: {} } };
  // Bounded by attempts, so refusals can't spend the whole budget.
  const choices = [...new Map(option.options.map((choice) => [choice.value, choice])).values()].slice(0, MAX_ADVERTISED_MODELS);
  for (const choice of choices) {
    let current: AcpConfigOption[];
    try {
      current = await acp.setConfigOption(sessionId, option.id, choice.value);
    } catch (error) {
      if (isAcpRefusal(error)) continue;
      throw error;
    }
    // Levels read off another model would be wrong, and a run on this one would fail the same check.
    if ((modelOption(current)?.currentValue ?? choice.value) !== choice.value) continue;
    const level = levelOption(current);
    const variants = level?.options.map((entry) => entry.value) ?? [];
    if (level?.currentValue) inventory.defaults.efforts[choice.value] = level.currentValue;
    inventory.models.push({ slug: choice.value, name: choice.name, ...(variants.length > 0 ? { variants } : {}) });
  }
  return inventory;
}

/**
 * One throwaway ACP session in `cwd`: initialize, optional `authenticate`, `session/new`, then
 * {@link collectAcpModels}. The agent is killed afterwards; `onSession` gets the id for cleanup.
 */
export async function runAcpInventory(
  spec: { executable: ResolvedExecutable; args: string[]; env: NodeJS.ProcessEnv; cwd: string; label: string; timeoutMs?: number; authMethod?: string },
  onSession: (sessionId: string) => void
): Promise<AcpModelInventory> {
  const { executable, label } = spec;
  const child = spawn(executable.command, [...executable.args, ...spec.args], {
    cwd: spec.cwd,
    env: spec.env,
    stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
  });
  child.stdin?.on("error", () => {});
  // Copilot can answer session/new before its model list is ready, then send it as a snapshot.
  let snapshot: AcpConfigOption[] | null = null;
  let onSnapshot: (() => void) | null = null;
  let closed = false;
  const acp = createAcpClient(
    { stdin: child.stdin!, stdout: child.stdout! },
    {
      onSessionUpdate(params) {
        const update = params.update as { sessionUpdate?: unknown; configOptions?: unknown } | undefined;
        if (update?.sessionUpdate !== "config_option_update") return;
        snapshot = parseAcpConfigOptions(update.configOptions);
        onSnapshot?.();
      },
      onRequestPermission: async () => ACP_PERMISSION_CANCELLED,
    },
    label
  );
  const close = (reason: string) => {
    closed = true;
    acp.close(reason);
    onSnapshot?.();
  };
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => (close(`${label} exited`), resolve()));
    child.once("error", (error) => (close(error.message), resolve()));
    // A process that inherited the pipes can hold `close` open; the agent's exit is enough.
    child.once("exit", () =>
      setTimeout(() => {
        close(`${label} exited`);
        resolve();
      }, STDIO_DRAIN_MS).unref()
    );
  });
  const withModelOption = async (reply: AcpConfigOption[]): Promise<AcpConfigOption[]> => {
    if (modelOption(reply)) return reply;
    const deadline = Date.now() + MODEL_OPTION_WAIT_MS;
    while (!closed && !(snapshot && modelOption(snapshot)) && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, deadline - Date.now());
        onSnapshot = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      onSnapshot = null;
    }
    return snapshot ?? reply;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      (async () => {
        await acp.initialize({ fs: { readTextFile: false, writeTextFile: false }, terminal: false });
        if (spec.authMethod) await acp.authenticate(spec.authMethod);
        const { sessionId, configOptions } = await acp.newSession({ cwd: spec.cwd });
        onSession(sessionId);
        return collectAcpModels(acp, sessionId, await withModelOption(configOptions));
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} inventory timed out`)), spec.timeoutMs ?? INVENTORY_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
    acp.close("inventory finished");
    // The group too, so a descendant holding the pipes goes with the agent.
    void signalProcessTree(child, "SIGKILL");
    await exited;
    child.stdin?.destroy();
    child.stdout?.destroy();
  }
}

/** Sets the model on the option of category `model`; returns the updated options. A refusal rejects. */
export async function setAcpModel(acp: Pick<AcpClient, "setConfigOption">, sessionId: string, configOptions: AcpConfigOption[], model: string) {
  return acp.setConfigOption(sessionId, modelOption(configOptions)?.id ?? "model", model);
}

/** The model's name as the picker shows it, else its id. */
export const acpModelName = (options: AcpConfigOption[], model: string) => modelOption(options)?.options.find((choice) => choice.value === model)?.name || model;

export const acpEffortLevels = (options: AcpConfigOption[]) => levelOption(options)?.options.map((choice) => choice.value) ?? [];
export const currentAcpEffort = (options: AcpConfigOption[]) => levelOption(options)?.currentValue;

/** Sets the level when the options offer it and it isn't current; returns the latest options. */
export async function setAcpEffort(acp: Pick<AcpClient, "setConfigOption">, sessionId: string, configOptions: AcpConfigOption[], effort: string) {
  const level = levelOption(configOptions);
  if (!level?.options.some((choice) => choice.value === effort) || level.currentValue === effort) return configOptions;
  return acp.setConfigOption(sessionId, level.id, effort);
}

/** Antigravity: the model when given, then the effort. */
export async function applyModelSelection(
  acp: Pick<AcpClient, "setConfigOption">,
  sessionId: string,
  configOptions: AcpConfigOption[],
  selection: { model?: string; effort?: string }
): Promise<AcpConfigOption[]> {
  const current = selection.model ? await setAcpModel(acp, sessionId, configOptions, selection.model) : configOptions;
  return selection.effort ? setAcpEffort(acp, sessionId, current, selection.effort) : current;
}

export const currentAcpModel = (options: AcpConfigOption[]) => modelOption(options)?.currentValue;
