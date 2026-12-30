import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/dialog";
import { useSettled } from "../approvals/use-settled";
import { OutsideTextWarning } from "../automations/tool-names";

type AlwaysAllowDialogProps = {
  /** The connection's name. */
  connection: string;
  /** The one tool. Without it, all of them. */
  tool?: { name: string; destructive: boolean };
  /** The automation it is for, instead of the project. Only with `tool`. */
  automation?: { name: string; outsideAuthors: boolean };
  /** How many of all tools can delete. They keep asking unless the admin includes them. */
  deleting?: number;
  /** What else the choice does. */
  note?: string;
  confirm: (destructive: boolean) => void;
  cancel: () => void;
};

/** Asks an admin before changes run without anyone's approval (docs/specs/connectors.md#ask-run-or-refuse). */
export function AlwaysAllowDialog({ connection, tool, automation, deleting = 0, note, confirm, cancel }: AlwaysAllowDialogProps) {
  const [included, include] = useState(false);
  // It can open under the pointer, so the second click of a double click must not confirm it.
  const settled = useSettled("open");
  return (
    <ConfirmDialog
      open
      size="md"
      dialogContentClassName="[overflow-wrap:anywhere]"
      title={tool && automation ? `Allow “${tool.name}” for this automation?` : tool ? `Always allow “${tool.name}”?` : "Always allow all tools?"}
      description={`${automation ? `Every thread that “${automation.name}” starts` : "Agents in this project"} will make ${tool ? "these changes" : "changes"} in ${connection} without asking anyone.${automation ? "" : " In threads that an automation starts, they still ask."}${note ? ` ${note}` : ""}`}
      onClose={cancel}
      confirm={{ label: automation ? "Allow" : "Always allow", disabled: !settled, onClick: () => confirm(tool ? tool.destructive : included) }}
    >
      {tool?.destructive && <p className="pt-2 text-sm font-medium">This tool can delete or overwrite data.</p>}
      {automation?.outsideAuthors && <div className="pt-2"><OutsideTextWarning>This automation also runs on GitHub issues from people outside your team. The text of an issue can steer the agent.</OutsideTextWarning></div>}
      {deleting > 0 && (
        <label className="flex cursor-pointer items-start gap-2 pt-2 text-sm">
          <Checkbox className="mt-0.5" checked={included} onCheckedChange={(checked) => include(checked === true)} />
          {deleting === 1 ? "Include the tool that can delete or overwrite data. Otherwise it asks first." : `Include the ${deleting} tools that can delete or overwrite data. Otherwise they ask first.`}
        </label>
      )}
    </ConfirmDialog>
  );
}
