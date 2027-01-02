import { ListChecks, MessageCircleQuestion, MousePointerClick, PenLine, Sparkles } from "lucide-react";
import AwsColorIcon from "@/components/icons/aws-color";
import ClaudeColorIcon from "@/components/icons/claude-color";
import { getClaudeAvailableCli } from "@/convex/cli/lib/runtimes/claudeCode/models";
import type { CliKeyType, CliRuntimeUiDefinition } from "./contracts";

export const DEFAULT_CLAUDE_CODE_MODEL = "default" as const;

export const claudeCodeRuntimeUi: CliRuntimeUiDefinition = {
  type: "claude-code",
  loginCommand: "claude auth login",
  updateCommand: "claude update",
  icon: ClaudeColorIcon,
  availableInSelector: true,
  modes: [
    {
      value: "agent",
      label: "Act",
      description: "Full access, never asks for approval",
      icon: MousePointerClick,
    },
    {
      value: "default",
      label: "Ask to approve",
      description: "Asks you before running tools",
      icon: MessageCircleQuestion,
    },
    {
      value: "acceptEdits",
      label: "Accept edits",
      description: "Accepts edits; asks for other actions",
      icon: PenLine,
    },
    {
      value: "auto",
      label: "Auto",
      description: "Claude decides; asks only for risky actions",
      icon: Sparkles,
    },
    {
      value: "plan",
      label: "Plan",
      description: "Plans before acting; you approve the plan",
      icon: ListChecks,
    },
  ],
  getModelTooltip: (model) =>
    model === DEFAULT_CLAUDE_CODE_MODEL
      ? "This is the default that the user has set up in the Claude Code CLI."
      : undefined,
  // `slot@key` runs the slot on another key of the connection (OS-2802).
  splitModelKey: (model) => {
    const [slot, key] = model.split("@");
    return key ? { model: slot, key } : { model };
  },
  joinModelKey: (model, key) => (key ? `${model}@${key}` : model),
  getKeyType: (availableClis, key) => {
    const cli = getClaudeAvailableCli(availableClis);
    const entry = key === undefined ? cli : cli?.keys?.find((candidate) => candidate.name === key);
    if (!entry?.provider) return undefined;
    if (entry.auth === "api-key") return { icon: ClaudeColorIcon, title: "Anthropic API key" };
    const types: Record<typeof entry.provider, CliKeyType | undefined> = {
      bedrock: { icon: AwsColorIcon, title: "AWS Bedrock" },
      mantle: { icon: AwsColorIcon, title: "AWS Bedrock (Mantle)" },
      anthropic: { icon: ClaudeColorIcon, title: "This machine's Claude sign-in" },
      unknown: undefined,
    };
    return types[entry.provider];
  },
};
