import { createSandboxUnsupportedRunner, type CliRuntimeDefinition, type PreparedRuntimeExecution, type RuntimeExecutionInput } from "../contracts.js";
import { formatUserMessageBlock, rawRuntimeCommandExecution } from "../message-format.js";
import { createAcpRunner, type AcpAgent } from "../acp/runner.js";
import { acpChunkStreamPolicy } from "../acp/streaming.js";
import { buildCopilotSubprocessEnv, detectCopilot, resolveCopilotExecutablePath } from "./detect.js";
import { copilotModelSelection, isCopilotModel } from "./models.js";

export const COPILOT_SIGN_IN_MESSAGE =
  "GitHub Copilot is not signed in on this machine. Run `copilot login` in a terminal, then send the message again.";

export const ALLOW_ALL_STUCK_MESSAGE =
  "Copilot did not confirm that it will ask before running tools, so Ask to approve can't start. Turn Allow All off in Copilot, or switch the thread to Act.";

const copilotAgent: AcpAgent = {
  label: "Copilot",
  resolveExecutable: resolveCopilotExecutablePath,
  args: ["--acp"],
  env: buildCopilotSubprocessEnv,
  signInMessage: COPILOT_SIGN_IN_MESSAGE,
  approvalOption: { id: "allow_all", value: "off", unconfirmedMessage: ALLOW_ALL_STUCK_MESSAGE },
  modelSelection: copilotModelSelection,
};

/** GitHub Copilot CLI (`copilot --acp`). Spec: docs/specs/cli-acp-runtime.md. */
export const githubCopilotRuntime: CliRuntimeDefinition = {
  type: "github-copilot",
  agentPromptDelivery: "first-message",
  detectAvailableCli: detectCopilot,
  // ACP approval is not an OS sandbox, so isolation fails fast.
  createRunner: (options) =>
    options.sandbox ? createSandboxUnsupportedRunner("github-copilot") : createAcpRunner(copilotAgent, { partialStreaming: options.partialStreaming }),
  normalizeCliModel: (model) => (isCopilotModel(model) ? model : undefined),
  isInlineImageAttachment: () => false,
  async prepareRunExecution(input: RuntimeExecutionInput): Promise<PreparedRuntimeExecution> {
    // Raw, so Copilot runs it ("/review").
    const command = rawRuntimeCommandExecution(input.messages);
    if (command) return command;
    const formatted = input.messages.map((message, index) => formatUserMessageBlock({ index, message, attachments: message.attachments }));
    return { prompt: ["Convoy user messages for this run:", formatted.join("\n\n")].join("\n\n"), inputFormat: "prompt" };
  },
  getChunkStreamPolicy: () => acpChunkStreamPolicy,
};
