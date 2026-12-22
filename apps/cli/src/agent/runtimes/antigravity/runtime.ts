import { createSandboxUnsupportedRunner, type CliRuntimeDefinition } from "../contracts.js";
import { prepareAcpRunExecution } from "../message-format.js";
import { detectAntigravity } from "./detect.js";
import { isAntigravityModel } from "./models.js";
import { createAntigravityRunner } from "./runner.js";
import { acpChunkStreamPolicy } from "../acp/streaming.js";

/** agy's `promptCapabilities.image` types. */
const INLINE_IMAGE_TYPES = new Set(["image/bmp", "image/jpeg", "image/png", "image/webp"]);

/** Antigravity CLI (`agy acp`). Spec: docs/specs/cli-antigravity-runtime.md. */
export const antigravityRuntime: CliRuntimeDefinition = {
  type: "antigravity",
  // `_meta.antigravity.systemPrompt.append` on every session/new and session/resume.
  agentPromptDelivery: "system-append",
  detectAvailableCli: detectAntigravity,
  createRunner: (options) =>
    // Unverified whether `agy acp --sandbox` honors writable roots, so isolation fails fast.
    options.sandbox
      ? createSandboxUnsupportedRunner("antigravity")
      : createAntigravityRunner({ partialStreaming: options.partialStreaming, antigravityAuth: options.antigravityAuth, convoyMcp: options.convoyMcp }),
  normalizeCliModel: (model) => (isAntigravityModel(model) ? model : undefined),
  isInlineImageAttachment: (contentType) => INLINE_IMAGE_TYPES.has(contentType.toLowerCase()),
  // Raw commands go as-is, so agy runs them ("/compact").
  prepareRunExecution: prepareAcpRunExecution,
  getChunkStreamPolicy: () => acpChunkStreamPolicy,
};
