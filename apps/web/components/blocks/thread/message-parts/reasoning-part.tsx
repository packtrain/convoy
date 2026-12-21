import type { ReasoningUIPart } from "ai";
import { MessageResponse } from "@/components/ai-elements/message";
import { CollapsibleToolPart } from "./components/collapsible-tool-part";

interface ReasoningPartProps {
  part: ReasoningUIPart;
  isStreaming?: boolean;
}

export function ReasoningPart({ part, isStreaming }: ReasoningPartProps) {
  // Redacted thinking: show the label, but nothing to expand.
  const hasText = part.text.trim().length > 0;

  return (
    <CollapsibleToolPart
      title="Reasoning"
      hasBody={hasText}
      renderChildren={() => (
        <MessageResponse className="text-muted-foreground" isAnimating={isStreaming}>
          {part.text}
        </MessageResponse>
      )}
    />
  );
}
