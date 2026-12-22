import { createSandboxUnsupportedRunner, type CliRuntimeDefinition } from "../contracts.js";
import { prepareAcpRunExecution } from "../message-format.js";
import { createAcpRunner, type AcpAgent } from "../acp/runner.js";
import { acpChunkStreamPolicy } from "../acp/streaming.js";
import { buildCopilotSubprocessEnv, COPILOT_PACKAGE, detectCopilot, resolveCopilotExecutablePath } from "./detect.js";
import { copilotModelSelection, isCopilotModel } from "./models.js";

export const COPILOT_SIGN_IN_MESSAGE =
  "GitHub Copilot is not signed in on this machine. Run `convoy acp login github-copilot` in a terminal, then send the message again.";

export const ALLOW_ALL_STUCK_MESSAGE =
  "Copilot did not confirm that it will ask before running tools, so Ask to approve can't start. Turn Allow All off in Copilot, or switch the thread to Act.";

/** The types Copilot 1.0.129 shows its model; it drops BMP and SVG unread (spec: #images). */
const INLINE_IMAGE_TYPES = new Set(["image/gif", "image/jpeg", "image/png", "image/webp"]);

const copilotAgent: AcpAgent = {
  label: "Copilot",
  resolveExecutable: resolveCopilotExecutablePath,
  // Convoy's server instructions (default project, link formats) reach the model only with this flag (spec: #project-mcp).
  args: [COPILOT_PACKAGE.acpFlag, "--allow-all-mcp-server-instructions"],
  // Last in Copilot's order (user, workspace, plugins, this), so it wins over a `convoy` entry in their files.
  mcpConfigFile: {
    content: ({ url, headers }) => JSON.stringify({ mcpServers: { convoy: { type: "http", url, headers, tools: ["*"] } } }),
    args: (file) => ["--additional-mcp-config", `@${file}`],
  },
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
    options.sandbox ? createSandboxUnsupportedRunner("github-copilot") : createAcpRunner(copilotAgent, { partialStreaming: options.partialStreaming, convoyMcp: options.convoyMcp }),
  normalizeCliModel: (model) => (isCopilotModel(model) ? model : undefined),
  isInlineImageAttachment: (contentType) => INLINE_IMAGE_TYPES.has(contentType.toLowerCase()),
  // Raw commands go as-is, so Copilot runs them ("/review").
  prepareRunExecution: prepareAcpRunExecution,
  getChunkStreamPolicy: () => acpChunkStreamPolicy,
};
