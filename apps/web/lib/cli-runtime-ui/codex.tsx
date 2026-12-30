import { ListChecks, MessageCircleQuestion, MousePointerClick, Shield } from "lucide-react";
import AwsColorIcon from "@/components/icons/aws-color";
import OpenAIIcon from "@/components/icons/openai";
import {
  DEFAULT_AWS_CODEX_MODEL_SLOT, getCodexAvailableCli, isAwsCodexModelSlot, parseCodexModelValue,
} from "@/convex/cli/lib/runtimes/codex/models";
import type { CliKeyType, CliRuntimeUiDefinition } from "./contracts";

const AWS_LABELS = { mantle: "AWS Bedrock (Mantle)", bedrock: "AWS Bedrock" } as const;

/** The connection's own Codex entry, or one of its other keys (OS-2845). */
function codexKeyEntry(availableClis: Parameters<typeof getCodexAvailableCli>[0], key: string | undefined) {
  const cli = getCodexAvailableCli(availableClis);
  return key === undefined ? cli : cli?.keys?.find((entry) => entry.name === key);
}

export const DEFAULT_CODEX_MODEL = "default" as const;

/**
 * "Ask to approve" and "Plan" need the CLI connection to run the codex
 * app-server transport (interactive, OS-1109) — the default since OS-1659.
 * On a `--codex-exec` connection they degrade to the sandboxed
 * never-asks behavior (see docs/specs/cli-codex-runtime.md).
 */
export const codexRuntimeUi: CliRuntimeUiDefinition = {
  type: "codex",
  loginCommand: "codex login --device-auth",
  icon: OpenAIIcon,
  availableInSelector: true,
  modes: [
    {
      value: "agent",
      label: "Act",
      description: "Full access, no sandbox, never asks",
      icon: MousePointerClick,
    },
    {
      value: "default",
      label: "Ask to approve",
      description: "Sandboxed; asks you before untrusted commands and edits",
      icon: MessageCircleQuestion,
    },
    {
      value: "auto",
      label: "Sandboxed",
      description: "Writes only inside the working directory, never asks",
      icon: Shield,
    },
    {
      value: "plan",
      label: "Plan",
      description: "Read-only; researches and proposes a plan",
      icon: ListChecks,
    },
  ],
  // AWS-hosted Codex (OS-2105), per selected key (OS-2845). Limits per docs/specs/cli-provider-keys.md → Codex.
  getProviderNotice: (availableClis, key) => {
    const cli = codexKeyEntry(availableClis, key);
    if (cli?.provider !== "mantle" && cli?.provider !== "bedrock") return undefined;
    const label = AWS_LABELS[cli.provider];
    return {
      label: cli.region ? `${label} · ${cli.region}` : label,
      limits: cli.provider === "mantle"
        ? "No Fast mode or image generation."
        : "No Fast mode, image generation or hosted web search.",
    };
  },
  getModelTooltip: (model) =>
    model === DEFAULT_CODEX_MODEL
      ? "This is the default model configured in the Codex CLI on the connected machine."
      : undefined,
  // `slot@key` runs the slot on another AWS key of the connection (OS-2845).
  splitModelKey: (model) => {
    const parsed = parseCodexModelValue(model);
    return parsed?.key ? { model: parsed.slot, key: parsed.key } : { model };
  },
  // Keys are AWS, which lacks Default and some slots: those continue on the AWS default, as the picker does (OS-2846).
  joinModelKey: (model, key) =>
    key === undefined ? model : `${isAwsCodexModelSlot(model) ? model : DEFAULT_AWS_CODEX_MODEL_SLOT}@${key}`,
  getKeyType: (availableClis, key) => {
    const entry = codexKeyEntry(availableClis, key);
    if (!entry) return undefined;
    const types: Record<NonNullable<typeof entry.provider> | "native", CliKeyType | undefined> = {
      mantle: { icon: AwsColorIcon, title: AWS_LABELS.mantle },
      bedrock: { icon: AwsColorIcon, title: AWS_LABELS.bedrock },
      native: { icon: OpenAIIcon, title: "This machine's Codex sign-in" },
      unknown: undefined,
    };
    return types[entry.provider ?? "native"];
  },
};
