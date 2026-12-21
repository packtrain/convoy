import { MessageCircleQuestion, MousePointerClick } from "lucide-react";
import GithubCopilotIcon from "@/components/icons/github-copilot";
import type { CliRuntimeUiDefinition } from "./contracts";

/** `default` reuses the "Ask to approve" mode value. Spec: docs/specs/cli-acp-runtime.md#modes. */
export const githubCopilotRuntimeUi: CliRuntimeUiDefinition = {
  type: "github-copilot",
  icon: GithubCopilotIcon,
  availableInSelector: true,
  // Until a Copilot thread can take a follow-up (OS-3214).
  devSettingId: "githubCopilot",
  modes: [
    {
      value: "agent",
      label: "Act",
      description: "Approves Copilot's requests itself, one time when Copilot offers that",
      icon: MousePointerClick,
    },
    {
      value: "default",
      label: "Ask to approve",
      description: "Asks you when Copilot requests permission, such as for commands and edits",
      icon: MessageCircleQuestion,
    },
  ],
};
