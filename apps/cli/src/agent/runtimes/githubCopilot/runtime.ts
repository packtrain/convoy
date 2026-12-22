import { createSandboxUnsupportedRunner, type CliRuntimeDefinition } from "../contracts.js";
import { prepareAcpRunExecution } from "../message-format.js";
import { createAcpRunner, type AcpAgent } from "../acp/runner.js";
import { acpChunkStreamPolicy } from "../acp/streaming.js";
import { buildCopilotSubprocessEnv, detectCopilot, resolveCopilotExecutablePath } from "./detect.js";
import { copilotModelSelection, isCopilotModel } from "./models.js";

export const COPILOT_SIGN_IN_MESSAGE =
  "GitHub Copilot is not signed in on this machine. Run `copilot login` in a terminal, then send the message again.";

export const ALLOW_ALL_STUCK_MESSAGE =
  "Copilot did not confirm that it will ask before running tools, so Ask to approve can't start. Turn Allow All off in Copilot, or switch the thread to Act.";

/** The types Copilot 1.0.129 shows its model; it drops BMP and SVG unread (spec: #images). */
const INLINE_IMAGE_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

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
  isInlineImageAttachment: (contentType) => INLINE_IMAGE_TYPES.has(contentType.toLowerCase()),
  // Raw commands go as-is, so Copilot runs them ("/review").
  prepareRunExecution: prepareAcpRunExecution,
  getChunkStreamPolicy: () => acpChunkStreamPolicy,
};
