import { Fragment, type ReactNode } from "react";
import { splitVariables, variableLabel } from "@/convex/lib/contracts/eventVariables";
import type { MessageEvent } from "@/convex/lib/contracts/validators";
import { VariableLabel } from "./variable-label";

/** Text of an automation's message with the values in place. A value is someone else's text, so only the rest goes through `children`. */
export function SentVariables({ text, values, children }: { text: string; values: MessageEvent["values"]; children: (text: string) => ReactNode }) {
  if (!values) return children(text);
  return splitVariables(text).map((part, index) => {
    if (typeof part === "string") return <Fragment key={index}>{children(part)}</Fragment>;
    const value = values.find(({ name }) => name === part.name)?.value;
    if (value === undefined) return <VariableLabel key={index} name={part.name} />;
    return (
      <bdi key={index} title={variableLabel(part.name)} className="underline decoration-muted-foreground decoration-dotted underline-offset-4">
        {value}
      </bdi>
    );
  });
}
