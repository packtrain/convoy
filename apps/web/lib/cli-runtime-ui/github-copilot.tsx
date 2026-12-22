import { MessageCircleQuestion, MousePointerClick } from "lucide-react";
import GithubCopilotIcon from "@/components/icons/github-copilot";
import type { CliRuntimeUiDefinition } from "./contracts";

/** `default` reuses the "Ask to approve" mode value. Spec: docs/specs/cli-acp-runtime.md#modes. */
export const githubCopilotRuntimeUi: CliRuntimeUiDefinition = {
  type: "github-copilot",
  icon: GithubCopilotIcon,
  availableInSelector: true,
  // Until the Copilot batch's acceptance run (OS-3211).
  devSettingId: "githubCopilot",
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
      description: "Asks you before commands and edits",
      icon: MessageCircleQuestion,
    },
  ],
};
